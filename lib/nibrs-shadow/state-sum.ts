/**
 * A NIBRS-only crime or detail for a state or the nation (P53): the sum of what the agencies reported, as the FBI sums
 * it (P61, Jeff 2026-10-30), with the disclaimer and the consistent-reporters button.
 *
 *   universe     every agency with a batch header in the data year's file whose header state is the state asked; the
 *                nation is the 50 states and DC (Nebraska's header code is NB), territories and federal agencies left out
 *   sum          the measure over every reported agency-month (REPORTED_CRIMES or REPORTED_ZERO); an unknown month adds
 *                nothing and is not a zero
 *   counted      agencies with at least one month reported; partial reporters: counted, not every month of the period
 *   coverage     (P61's note, coordinator decision following Jeff's CDE-like rule) the agencies' FBI populations over
 *                the Crime Index population of the state or nation for the year: one figure for the agencies counted,
 *                one for those that reported every month
 *   rate         (P62) the sum per 100,000 residents of exactly the agencies counted (their summed FBI populations, no
 *                month weighting); the button's view: per 100,000 residents of the agencies that reported every month
 *   button       one fixed set of agencies that reported every month of the whole period (P03, P61)
 */
import fs from "node:fs";
import { explainTag } from "./explain";
import { NOT_YET } from "./wording";
import type { NibrsPlan } from "../nibrs-plan/plan";
import { compilePlan, NO_CATEGORY } from "../nibrs-plan/compile";
import { oriIn, oriRows } from "../nibrs-plan/ori-rows";
import { rate } from "../nibrs-plan/transforms";
import type { AnswerStatement } from "../nibrs-plan/result";
import { deliver as deliverRows, deliverTable, fmt, fmtRate, measureWords, monthName, periodWords } from "./deliver";
import { stateName, STATE_NAMES } from "./places";
import { nationSubject, rateNoun, rateSentence, seriesTitle } from "./headline";
import { srsPopulation } from "./srs";
import { headerStates } from "../nibrs-plan/state-codes";
import type { ShadowDeps, ShadowOption, ShadowOutcome } from "./answer";

type Decline = (explanation: string, detail?: string, site?: string) => ShadowOutcome;
/** The nation's header states: the 50 states and DC, each under every header code it is filed under (Nebraska: NE, NB). */
const NATION = Object.keys(STATE_NAMES).flatMap(headerStates);
const headerCodes = headerStates;
const list = (xs: string[]) => xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(", ");
const pct = (part: number, whole: number) => Math.round((1000 * part) / whole) / 10;

/** Header agencies of the states asked, by data year: ori, year, FBI population, header state. */
export function agencyHeaderSql(root: string, states: string[], years: number[], federalByOri = false): string {
  // federalByOri (Jeff 12-04, via the Coordinator; gun arrests only): a federal agency (header state FS) counts in the state its ORI prefix names, as the answer key counts it.
  const fed = federalByOri ? ` OR (u.state_abbr = 'FS' AND substr(ori, 1, 2) IN (${list(states)}))` : "";
  return `SELECT ori, u.data_year, u.population, u.state_abbr
    FROM read_parquet('${root.replace(/'/g, "''")}/agency/data.parquet'), unnest(by_year) AS t(u)
    WHERE (u.state_abbr IN (${list(states)})${fed}) AND u.data_year IN (${years.map(Number).join(", ")}) ORDER BY ori, u.data_year`;
}
/**
 * The population covered as shown (Jeff 2026-11-01): a percent, "≥" when some agencies have no FBI population, and
 * never above 100%. The agencies' FBI populations are their own estimates and can sum a little above the Crime Index
 * estimate for the place (Tennessee 2021: 6,995,842 against 6,968,351, city and county agencies only): that is all the
 * residents, shown as 100.0%. The share computed stays in the answer's metadata for checking.
 */
export const coveredText = (share: number, lower: boolean) => `${lower ? "≥" : ""}${Math.min(share, 100).toFixed(1)}%`;
export const universeStates = (p: NibrsPlan["geography"]["places"][number]) => (p.kind === "national" ? NATION : p.kind === "state" ? headerCodes(p.code) : []);

/** `noPopulation`: agencies counted with no FBI population (coverage is then a lower bound). P303: a rate is computed over the agencies WITH a population
 *  (above 0) only: `rateSum` is their crimes, `rateAgencies` their number, `left` the counted agencies with no population (missing or 0), left out of the rate. */
export type StateSumYear = { year: number; sum: number; agencies: number; partial: number; population: number; share: number; noPopulation: number; conflicts: number;
  rateSum: number; rateAgencies: number; left: number;
  every: { agencies: number; sum: number; population: number; share: number; noPopulation: number; rateSum: number; rateAgencies: number; left: number } };
/**
 * `everyCurrentPopulation` (P90, Jeff 2026-11-02: "population should be sum of current population of consistent
 * agencies"): the Consistent Reporting Agencies' current populations summed, each agency's most recent FBI population
 * in the build whatever the answer's span; `missing` agencies have none.
 */
export type StateSumMeta = { years: StateSumYear[]; everyAgencies: number; crimeIndexPopulation: Record<number, number>; everyCurrentPopulation: { sum: number; missing: number } };
/**
 * The (year, category, sum of every agency, sum of the Consistent Reporting Agencies) rows the category-sum statement gives, from the grid's
 * (agency, year, category) sums (rows: part, agency, year, n, , , , , category). `headers` (arrests): an arrest counts only in a year in which
 * the agency has a header in the place (the statement's semi join). The order is the statement's: year, then category, a missing category last.
 */
export function categorySumsFromGrid(rows: unknown[][], everySet: string[], headers: Map<number, Set<string>> | null): unknown[][] {
  const every = new Set(everySet);
  const sums = new Map<string, { y: number; k: string | null; k2: string | null; all: number; ev: number; iAll: number; iEv: number }>();
  for (const r of rows) {
    const ori = String(r[1]), y = Number(r[2]), k = r[8] === null ? null : String(r[8]), n = Number(r[3] ?? 0), ni = Number(r[9] ?? 0);
    const k2 = r[10] === null || r[10] === undefined ? null : String(r[10]);
    if (headers && !headers.get(y)?.has(ori)) continue;
    const key = `${y}|${k}|${k2}`;
    const s = sums.get(key) ?? { y, k, k2, all: 0, ev: 0, iAll: 0, iEv: 0 };
    s.all += n;
    s.iAll += ni;
    if (every.has(ori)) { s.ev += n; s.iEv += ni; }
    sums.set(key, s);
  }
  // [year, category, sum of every agency, sum of the Consistent Reporting Agencies, incidents of every agency, incidents of the Consistent Reporting Agencies]
  const cmp = (a: string | null, b: string | null) => (a === b ? 0 : a === null ? 1 : b === null ? -1 : a < b ? -1 : 1);
  return [...sums.values()].sort((a, b) => a.y - b.y || cmp(a.k, b.k) || cmp(a.k2, b.k2)).map((s) => (s.k2 === null ? [s.y, s.k, s.all, s.ev, s.iAll, s.iEv] : [s.y, s.k, s.all, s.ev, s.iAll, s.iEv, s.k2]));
}
/** Agency-years (agencies x years) up to which a category sum is read from one grid evaluation instead of two (answerStateSum). */
const ONCE_LIMIT = 40_000;

/** The statement without its closing top-level ORDER BY (one with no parenthesis or quote after it); else unchanged. */
export function unordered(sql: string): string {
  return sql.replace(/\s+ORDER BY [^()']*$/i, "");
}
/** Each agency's most recent FBI population in the build (P90). */
export function currentPopulationSql(root: string, oris: string[]): string {
  return `SELECT ori, arg_max(u.population, u.data_year) AS current_population
    FROM read_parquet('${root.replace(/'/g, "''")}/agency/data.parquet'), unnest(by_year) AS t(u)
    WHERE ${oriIn("ori", oris)} AND u.population IS NOT NULL GROUP BY ori`;
}

export function answerStateSum(plan: NibrsPlan, period: { from: string; to: string }, yearSet: number[] | null, deps: ShadowDeps, statements: AnswerStatement[],
  readings: string[], consistent: boolean, decline: Decline): ShadowOutcome {
  const place = plan.geography.places[0];
  // P72: the agencies reporting, or the population a rate divides by, may stand beside the value.
  const supportStat = plan.statistics.find((s) => s.kind === "agencies" || s.kind === "population");
  const st = plan.statistics.filter((s) => s !== supportStat)[0];
  const isRate = st.kind === "rate";
  const yearG = plan.groupings.some((g) => g.dimension === "time.year");
  // One category (coordinator 2026-11-04), by year or not; a month or two categories are not built yet.
  const catDims = plan.groupings.filter((g) => !g.dimension.startsWith("time."));
  // Victim default (Jeff via Coordinator 12-05): two of the counted person's attributes are one table of counts.
  const twoDims = catDims.length === 2 && catDims.every((g) => /^(?:victim|offender|arrestee)\.(?:sex|race|ethnicity|age)$/.test(g.dimension))
    && plan.statistics.length === 1 && plan.statistics[0].kind === "count";
  if (plan.groupings.some((g) => g.dimension.startsWith("time.") && g.dimension !== "time.year") || (catDims.length > 1 && !twoDims))
    return decline("This isn't available: a state or national sum by month or by two categories.", undefined, "state-sum.S1");
  if (catDims.length && isRate) return decline("Rates by category aren't given for a state or the nation: there is no population for each group.", undefined, "state-sum.S2");
  const years = yearSet ?? Array.from({ length: Number(period.to.slice(0, 4)) - Number(period.from.slice(0, 4)) + 1 }, (_, i) => Number(period.from.slice(0, 4)) + i);
  // Coordinator 2026-11-24 (ruling A): one category over several years, not by year, is that category's table summed over the years.
  if (years.length > 1 && !yearG && !catDims.length) return decline("This isn't available: a state or national total over several years without \"by year\" (each year has its own reporting agencies).", undefined, "state-sum.S3");
  if (isRate && yearG) return decline("This isn't available: a state or national rate by year.", undefined, "state-sum.S4");
  const where = place.kind === "national" ? "the United States" : stateName((place as { code: string }).code);
  const Where = place.kind === "national" ? "United States" : where;
  // A share always with its one decimal ("89.0%").
  const pc = (n: number) => `${n.toFixed(1)}%`;
  const root = deps.target.root;

  // The universe and populations, per data year.
  const headerSql = agencyHeaderSql(root, universeStates(place), years, plan.measures.every((m) => m.id === "arrests.armed_firearm"));
  const header = deps.execute(headerSql);
  // Arrests' category sums (byCategory) join this universe too: an agency counts in a year only with that year's header
  // in the place, as the yearly totals (inYear) count it (Codex arrests review 04.2: a late arrest dated in a year
  // without one is a counted month for arrests). Crimes need no join: a unit in a year without a header has no
  // REPORTED_CRIMES status there, so its month is a conflict and never summed; their SQL stays as it was (FA5: the
  // join on every crime breakdown made each one a fresh, slower query).
  const arrests = plan.measures.every((m) => /^(?:arrests|group_b_arrests)\./.test(m.id));
  // A missing FBI population stays missing (null), never 0: it withholds the rate and makes coverage a lower bound
  // (Codex increment-5 review 2.5). A population of 0 is the FBI's own figure (a state police, a university).
  const pop = new Map<string, number | null>();
  const inYear = new Map<number, Set<string>>(years.map((y) => [y, new Set<string>()]));
  for (const r of header) { inYear.get(Number(r[1]))?.add(String(r[0])); pop.set(`${r[0]}|${r[1]}`, r[2] === null ? null : Number(r[2])); }
  const oris = [...new Set(header.map((r) => String(r[0])))];
  // P184 (Jeff 2026-11-21, second decision): each agency's own NIBRS population only. A zero adds 0 people and its crimes stay; the FBI gives zero
  // to agencies whose people another agency already counts (a Crime Index fill counted them twice: Pennsylvania's 2024 sum reached 127% of the state).
  if (!oris.length) return decline(`No agency in ${where} has a header in the data for ${periodWords(period.from, period.to)}.`, undefined, "state-sum.S5");
  const ciPop: Record<number, number> = {};
  for (const y of years) { const p = srsPopulation(place.kind === "national" ? { kind: "national" } : { kind: "state", code: (place as { code: string }).code }, y); if (!p) return decline(`The Crime Index has no ${y} population for ${where}, so coverage cannot be stated.`, undefined, "state-sum.S6"); ciPop[y] = p; }

  // The monthly grid of every agency (compile.ts), as for several agencies.
  const m = plan.measures[0];
  // P171: the incidents beside a clearance count (P66), summed with it.
  const incStat = plan.statistics.find((x) => x.kind === "incidents");
  const sub: NibrsPlan = { ...plan, measures: [{ ...m, filters: undefined }], filters: [...plan.filters, ...(m.filters ?? [])], transforms: [],
    groupings: [{ dimension: "time.month", unknown: "visible", absent: "show" }, ...catDims],
    statistics: [{ kind: "count", as: "n", measure: m.as }, ...(incStat && catDims.length ? [{ kind: "incidents" as const, as: "ni", measure: m.as }] : [])] };
  const c = compilePlan(sub, { kind: "absolute", ...period }, { ...deps.target, agencies: oris });
  if (c.kind === "unsupported") return decline(NOT_YET, c.reason, "state-sum.S7");
  for (const s of c.query.statements) if (!statements.includes(s)) statements.push(s);
  // Speed (Jeff 2026-11-01, "it's very slow to load"): the grid is summed by agency and year in DuckDB, not read back
  // month by month (the nation's grid is 1.4 million rows; its sums are 90,000). The same figures: per agency and year,
  // the months in the period, the months reported (VALUE or REPORTED_ZERO; a conflict or unknown month is not), the sum
  // of the reported months, and the conflict months.
  const agg = new Map<string, { months: number; rep: number; sum: number; conflicts: number; val: number }>();
  const monthsIn = new Map<number, number>();
  // By category (coordinator 2026-11-04), a month is one row per category: its status and its own total (den) are the
  // agency-month's, read once per month, so the year's total is the sum of the months' totals, never of the categories
  // (which can overlap). Two passes over the grid: this one for coverage, one below for both views' category sums.
  // The grid is only ever read here inside a GROUP BY, so its own closing ORDER BY is dropped: sorting it cost the nation by
  // location for five years more than 5.5 GiB (agencies x months x locations, about 58 million rows) and changes no sum.
  const grid = unordered(c.query.sql);
  const monthly = catDims.length
    ? `SELECT ori, period, any_value(n_status) AS n_status, any_value(den) AS n FROM (${grid}) GROUP BY ori, period`
    : c.query.sql;
  const covSelect = (from: string) => `SELECT ori, CAST(substr(period, 1, 4) AS INTEGER) AS y, count(*) AS months,
      count(*) FILTER (WHERE n_status IN ('VALUE', 'REPORTED_ZERO')) AS rep,
      coalesce(sum(n) FILTER (WHERE n_status IN ('VALUE', 'REPORTED_ZERO')), 0) AS repsum,
      count(*) FILTER (WHERE n_status = 'EVIDENCE_CONFLICT') AS conflicts,
      count(*) FILTER (WHERE n_status = 'VALUE') AS val
    FROM ${from} GROUP BY ALL`;
  // Grid once: by category, the grid (the heavy part: every agency-month of the place) is evaluated ONE time, for both the coverage (the
  // agency-years above) and each agency-year's category sums, which the byCategory view adds up here instead of asking DuckDB to
  // evaluate the same grid a second time. The sums rows are (agency, year, category): agencies x years x categories, so a very long
  // national span keeps the two statements (ONCE_LIMIT agency-years, about 40,000: the nation for two years).
  const once = catDims.length > 0 && oris.length * years.length <= ONCE_LIMIT;
  let catRows: unknown[][] | null = null;
  let covRows: unknown[][];
  if (once) {
    const both = deps.execute(`WITH g AS MATERIALIZED (${grid}),
      m AS (SELECT ori, period, any_value(n_status) AS n_status, any_value(den) AS n FROM g GROUP BY ori, period),
      cov AS (${covSelect("m")}),
      cat AS (SELECT ori, CAST(substr(period, 1, 4) AS INTEGER) AS y, g0${twoDims ? ", g1" : ""}, sum(n) AS n${incStat ? ", sum(ni) AS ni" : ""} FROM g
        WHERE n_status IN ('VALUE', 'REPORTED_ZERO') AND g0 IS DISTINCT FROM '${NO_CATEGORY}'${twoDims ? ` AND g1 IS DISTINCT FROM '${NO_CATEGORY}'` : ""} GROUP BY ALL)
      SELECT 'c' AS part, ori, y, CAST(months AS BIGINT) AS a, CAST(rep AS BIGINT) AS b, CAST(repsum AS BIGINT) AS c, CAST(conflicts AS BIGINT) AS d, CAST(val AS BIGINT) AS e, CAST(NULL AS VARCHAR) AS g0, CAST(NULL AS BIGINT) AS ni, CAST(NULL AS VARCHAR) AS g1 FROM cov
      UNION ALL SELECT 's', ori, y, CAST(n AS BIGINT), NULL, NULL, NULL, NULL, g0, ${incStat ? "CAST(ni AS BIGINT)" : "CAST(NULL AS BIGINT)"}, ${twoDims ? "g1" : "CAST(NULL AS VARCHAR)"} FROM cat`);
    covRows = both.filter((r) => r[0] === "c").map((r) => r.slice(1, 8));
    // (the 's' rows keep their ninth column, the incidents)
    catRows = both.filter((r) => r[0] === "s");
  } else covRows = deps.execute(covSelect(`(${monthly})`));
  for (const r of covRows) {
    const y = Number(r[1]);
    if (yearSet && !yearSet.includes(y)) continue;
    agg.set(`${r[0]}|${y}`, { months: Number(r[2]), rep: Number(r[3]), sum: Number(r[4]), conflicts: Number(r[5]), val: Number(r[6]) });
    monthsIn.set(y, Math.max(monthsIn.get(y) ?? 0, Number(r[2])));
  }
  const keptYears = years.filter((y) => monthsIn.has(y));
  const of = (o: string, y: number) => agg.get(`${o}|${y}`);
  // The button's set: reported crimes (VALUE) in every month of the whole period, with a header in every year (one fixed set).
  // Jeff (2026-11-16): a month reported as zero crimes is NOT reported (it is not a month with crimes), so an agency with one is out
  // of the set for a span holding it; zero of one crime while other crimes were reported is a VALUE month, not missing.
  // Coordinator 2026-11-26 (Jeff's rule, run against the Runner's recount): the set is read from the agency-month status itself, not
  // from the grid's cell statuses (which also call a month with rows, or an arrest, a VALUE whatever its flag): an agency with
  // REPORTED_CRIMES (only; REPORTED_ZERO is not) in every month of the span, every year in it.
  const spanMonths = years.flatMap((y) => Array.from({ length: 12 }, (_, i) => y * 100 + i + 1))
    .filter((ym) => ym >= Number(period.from.replace("-", "")) && ym <= Number(period.to.replace("-", "")));
  const crimeMonths = new Set(deps.execute(`SELECT ori FROM read_parquet('${root.replace(/'/g, "''")}/agency_month_status/data_year=*/data.parquet', hive_partitioning = true)
    WHERE status = 'REPORTED_CRIMES' AND data_year * 100 + month IN (${spanMonths.join(", ")}) AND ${oriIn("ori", oris)}
    GROUP BY ori HAVING count(DISTINCT data_year * 100 + month) = ${spanMonths.length}`).map((r) => String(r[0])));
  const everySet = oris.filter((o) => crimeMonths.has(o));
  if (process.env.NIBRS_EVERYSET_LOG) fs.appendFileSync(process.env.NIBRS_EVERYSET_LOG, `${JSON.stringify({ period, years, n: everySet.length, oris: everySet })}
`);
  const sumsFromGrid = (rows: unknown[][]) => categorySumsFromGrid(rows, everySet, arrests ? inYear : null);
  const byYear: StateSumYear[] = years.map((y) => {
    let sum = 0, agencies = 0, partial = 0, population = 0, noPopulation = 0, conflicts = 0, rateSum = 0, rateAgencies = 0, left = 0;
    for (const o of inYear.get(y)!) {
      const a = of(o, y);
      if (!a) continue;
      // A month whose records conflict with its reporting status is neither reported nor zero: not summed, and said
      // (review 2.4), never folded silently into "reported only some months".
      conflicts += a.conflicts;
      if (!a.rep) continue;
      agencies++;
      const p = pop.get(`${o}|${y}`);
      if (p === null || p === undefined) noPopulation++; else population += p;
      if (p) { rateSum += a.sum; rateAgencies++; } else left++;
      if (a.rep < (monthsIn.get(y) ?? 0)) partial++;
      sum += a.sum;
    }
    const ev = { agencies: everySet.length, sum: 0, population: 0, share: 0, noPopulation: 0, rateSum: 0, rateAgencies: 0, left: 0 };
    for (const o of everySet) {
      const n = of(o, y)?.sum ?? 0;
      ev.sum += n;
      const p = pop.get(`${o}|${y}`);
      if (p === null || p === undefined) ev.noPopulation++; else ev.population += p;
      if (p) { ev.rateSum += n; ev.rateAgencies++; } else ev.left++;
    }
    ev.share = pct(ev.population, ciPop[y]);
    return { year: y, sum, agencies, partial, population, share: pct(population, ciPop[y]), noPopulation, conflicts, rateSum, rateAgencies, left, every: ev };
  });
  const current = new Map(everySet.length ? deps.execute(currentPopulationSql(deps.target.root, everySet)).map((r) => [String(r[0]), Number(r[1])]) : []);
  const everyCurrentPopulation = { sum: everySet.reduce((a, o) => a + (current.get(o) ?? 0), 0), missing: everySet.filter((o) => !current.has(o)).length };
  const meta: StateSumMeta = { years: byYear, everyAgencies: everySet.length, crimeIndexPopulation: ciPop, everyCurrentPopulation };

  const gridSql = c.query.sql;
  if (catDims.length) return byCategory();

  // Jeff (2026-11-01, "WAAAAY too much disclaimer"): no "counts reported to NIBRS" line; the lead says where they come from.
  const what = measureWords(plan);
  const Header = `${what[0].toUpperCase()}${what.slice(1)}${isRate ? " per 100,000" : ""}`;
  const when = yearSet && yearSet.length > 1 ? `${yearSet.slice(0, -1).join(", ")} and ${yearSet[yearSet.length - 1]}` : periodWords(period.from, period.to);
  // Jeff (2026-11-01): the Consistent Reporting Agencies are one fixed set, complete for every month of the whole span
  // asked (never per year), and the span is always named.
  const span = yearSet && yearSet.length > 1 ? `in ${when}` : `from ${monthName(period.from)} through ${monthName(period.to)}`;

  type Row = { key: string | null; value: number | null; status: string };
  type Cell = { value: number | string | null; status: string };
  // Jeff (2026-11-01): the agencies and the population they cover are table columns, not prose; a lower bound (some
  // agencies have no FBI population) is marked "≥" in its cell. P80: the fixed set is "Consistent Reporting Agencies".
  const covered = (share: number, lower: number): Cell => ({ value: coveredText(share, lower > 0), status: "VALUE" });
  const CRA = "Consistent Reporting Agencies";
  // Jeff (2026-11-01): one note, his words, then the source; a rate adds its basis. Nothing else.
  const note = (every: boolean) => (every ? "Includes only agencies that reported complete data." : "Includes all agencies.");
  // P185 (Jeff 2026-11-21, Savant's sentence): under a NIBRS sum over several agencies (a state or the nation), never under one agency's answer.
  const FBI_MASTER_FILES = "The FBI's master files, which Crime Index uses, don't always match the aggregated totals the FBI publishes on its Crime Data Explorer, so counts here may differ from the FBI's published figures.";
  const view = (every: boolean): { lines: string[]; rows: Row[]; agencies: Cell[]; coverage: Cell[]; population: Cell[] } => {
    const lines: string[] = [];
    if (years.length === 1) {
      const y = byYear[0];
      const noPop = every ? y.every.noPopulation : y.noPopulation;
      // P303 (Jeff's ruling, 2026-11-24 coordinator relay): a rate is the crimes of the agencies WITH a population over their combined population;
      // the agencies without one are left out of both and said. Counts keep every agency.
      const left = every ? y.every.left : y.left, rateN = every ? y.every.rateSum : y.rateSum, rateM = every ? y.every.rateAgencies : y.rateAgencies;
      const n = isRate ? rateN : every ? y.every.sum : y.sum, P = every ? y.every.population : y.population;
      const v = isRate ? (rateM === 0 ? null : rate({ value: n, status: "VALUE" }, P).value) : n;
      const counted = every ? `the ${CRA}` : "the agencies counted";
      const subject = Where === "United States" ? "The United States" : Where;
      lines.push(isRate && v === null
        ? `No rate is given for ${Where} in ${when}, because none of ${counted} has an FBI population.`
        : every
        ? `${isRate ? rateSentence(Where === "United States" ? nationSubject : { text: Where }, rateNoun(what), when, fmtRate(v!)).replace(/\.$/, "") : `${subject} had ${fmt(n)} ${what} in ${when}`}, counting only the ${fmt(y.every.agencies)} ${CRA} that reported every month ${span}.`
        : `${isRate ? rateSentence(Where === "United States" ? nationSubject : { text: Where }, rateNoun(what), when, fmtRate(v!)).replace(/\.$/, "") : `${subject} had ${fmt(n)} ${what} in ${when}`}, summed over the agencies that reported.`);
      lines.push(note(every), FBI_MASTER_FILES);
      if (isRate && v !== null) lines.push(left
        ? `The rate leaves out ${fmt(left)} ${left === 1 ? "agency" : "agencies"} with no FBI population. It uses the combined population of the ${fmt(rateM)} ${rateM === 1 ? "agency" : "agencies"} counted: ${fmt(P)} (the FBI's ${y.year} populations).`
        : `The rate uses the combined population of ${counted}: ${fmt(P)} (the FBI's ${y.year} populations).`);
      // By year for one year keeps its Year cell (review 2.8).
      return { lines, rows: [{ key: yearG ? String(y.year) : null, value: v, status: v === null ? "UNAVAILABLE" : "VALUE" }],
        agencies: [{ value: every ? y.every.agencies : y.agencies, status: "VALUE" }],
        coverage: [covered(every ? y.every.share : y.share, noPop)],
        population: [isRate && v === null ? { value: null, status: "UNAVAILABLE" } : { value: P, status: "VALUE" }] };
    }
    lines.push(seriesTitle(when, what, "Year", Where));
    lines.push(every
      ? `Counts only the ${fmt(meta.everyAgencies)} ${CRA} that reported every month ${span}.`
      : "Summed over the agencies that reported each year.");
    lines.push(note(every), FBI_MASTER_FILES);
    return { lines, rows: byYear.map((y) => ({ key: String(y.year), value: every ? y.every.sum : y.sum, status: "VALUE" })),
      agencies: byYear.map((y) => ({ value: every ? meta.everyAgencies : y.agencies, status: "VALUE" })),
      coverage: byYear.map((y) => covered(every ? y.every.share : y.share, every ? y.every.noPopulation : y.noPopulation)),
      population: byYear.map(() => ({ value: null, status: "UNAVAILABLE" })) };
  };
  // The plan names every column it shows (the answer contract): the agencies and the population covered only when the
  // question asks for the agencies reporting (P87, Jeff 2026-11-01: coverage columns on request; the figures are still
  // carried in stateSum); the population a rate divides by when asked (P72).
  const measureOf = "measure" in st ? st.measure : "";
  const askedCoverage = plan.statistics.some((x) => x.kind === "agencies");
  const withColumns = (p: NibrsPlan): NibrsPlan => ({ ...p, statistics: [...p.statistics.filter((x) => x.kind !== "agencies"),
    { kind: "agencies", as: "agencies", measure: measureOf }, { kind: "coverage", as: "coverage", measure: measureOf }] });
  const deliver = (p: NibrsPlan, every: boolean) => {
    const v = view(every);
    return deliverTable(p, yearG ? { dimension: "time.year", header: "Year" } : null, { as: st.as, header: Header }, v.rows, v.lines, statements, deps.release.id, readings,
      [...(askedCoverage ? [{ as: "agencies", header: every ? CRA : "Agencies reporting", cells: v.agencies }, { as: "coverage", header: "Population covered", cells: v.coverage }] : []),
        ...(supportStat?.kind === "population" ? [{ as: supportStat.as, header: "Population", cells: v.population }] : [])]);
  };
  if (askedCoverage) plan = withColumns(plan);
  const everyPlan: NibrsPlan = { ...plan, coverage: { ...plan.coverage, cohort: "same_agencies" } };
  const everyDelivered = deliver(everyPlan, true);
  const everyOutcome: ShadowOutcome = explainTag("state-sum:answerStateSum.ANSWER", { kind: "answer", plan: everyPlan, period, sql: c.query.sql, delivered: everyDelivered, stateSum: meta });
  if (consistent) return !everySet.length ? decline(`No agency reported crimes in every month ${span}, so there are no ${CRA} for ${Where}.`, undefined, "state-sum.S8")
    : everyDelivered.contractProblems.length ? decline(NOT_YET, `answer contract: ${everyDelivered.contractProblems.join("; ")}`, "state-sum.S9") : everyOutcome;
  const delivered = deliver(plan, false);
  if (delivered.contractProblems.length) return decline(NOT_YET, `answer contract: ${delivered.contractProblems.join("; ")}`, "state-sum.S10");
  const button: ShadowOption = { label: "Consistent Reporting Agencies", continuation: everyOutcome, role: "consistent_agencies", targetSource: "nibrs" };
  // No button for an empty set: "counting only the 0 Consistent Reporting Agencies" is no view (no agency reported every month of the span).
  return explainTag("state-sum:answerStateSum.ANSWER_2", { kind: "answer", plan, period, sql: c.query.sql, delivered, ...(everySet.length ? { buttons: [button] } : {}), stateSum: meta });

  /**
   * A state or national sum by one category (coordinator 2026-11-04): each category summed over the agencies counted
   * (each year's reporting agencies), or over the Consistent Reporting Agencies for the button, reported months only;
   * a category's share is of the year's total units (a multi-valued category's shares can add up to more than 100%).
   * The table and words are the shared delivery's (deliver.ts: labels, order, Unknown last); the coverage line is the
   * state sum's.
   */
  function byCategory(): ShadowOutcome {
    const g = catDims[0].dimension, count = plan.statistics.find((x) => x.kind === "count")!, share = plan.statistics.find((x) => x.kind === "share");
    // Both views' sums in one pass: every reported agency-month, and those of the Consistent Reporting Agencies.
    const sums2 = catRows ? sumsFromGrid(catRows) : deps.execute(`SELECT CAST(substr(period, 1, 4) AS INTEGER) AS y, g0, sum(n) AS n_all,
        coalesce(sum(n) FILTER (WHERE ori IN (SELECT ${oriRows(everySet.length ? everySet : [""])})), 0) AS n_every,
        ${incStat ? "sum(ni)" : "CAST(0 AS BIGINT)"} AS i_all,
        ${incStat ? `coalesce(sum(ni) FILTER (WHERE ori IN (SELECT ${oriRows(everySet.length ? everySet : [""])})), 0)` : "CAST(0 AS BIGINT)"} AS i_every${twoDims ? ", g1" : ""}
      FROM (${grid})${arrests ? ` gr SEMI JOIN (${headerSql}) h ON h.ori = gr.ori AND h.data_year = CAST(substr(gr.period, 1, 4) AS INTEGER)
     ` : ""} WHERE n_status IN ('VALUE', 'REPORTED_ZERO') AND g0 IS DISTINCT FROM '${NO_CATEGORY}'${twoDims ? ` AND g1 IS DISTINCT FROM '${NO_CATEGORY}'` : ""} GROUP BY ALL ORDER BY 1, 2${twoDims ? ", 7" : ""}`);
    // The query's rows are (year, category, all, every, incidents all, incidents every); the grid's, the same (categorySumsFromGrid).
    const sumsFor = (every: boolean) => sums2.map((r) => [r[0], r[1], every ? r[3] : r[2], every ? r[5] : r[4], r[6] ?? null]);
    const incOut = plan.statistics.find((x) => x.kind === "incidents");
    const deliverView = (every: boolean, p: NibrsPlan) => {
      const sums = sumsFor(every).filter((r) => keptYears.includes(Number(r[0])));
      const cats = [...new Set(sums.map((r) => r[1] as string | null))];
      const total = (y: number) => { const b = byYear.find((x) => x.year === y)!; return every ? b.every.sum : b.sum; };
      const rows: unknown[][] = [];
      if (twoDims) {
        // Two attributes: a row for each pair that occurred (by year too), counts only.
        for (const r of sums) rows.push([...(yearG ? [String(r[0])] : []), r[1], r[4], r[2], "VALUE"]);
      } else if (!yearG && keptYears.length > 1) {
        // Several years in one table: each category summed over the years, its share of the years' total.
        const den = keptYears.reduce((a, y) => a + total(y), 0);
        for (const k of cats) {
          const hits = sums.filter((r) => r[1] === k);
          const n = hits.reduce((a, r) => a + Number(r[2] ?? 0), 0);
          rows.push([k, n, "VALUE", ...(incOut ? [hits.reduce((a, r) => a + Number(r[3] ?? 0), 0), "VALUE"] : []), ...(share ? [den > 0 ? n / den : null, den > 0 ? "VALUE" : "UNAVAILABLE"] : [])]);
        }
      } else for (const y of keptYears) for (const k of cats) {
        const hit = sums.find((r) => Number(r[0]) === y && r[1] === k);
        const n = Number(hit?.[2] ?? 0), den = total(y);
        rows.push([...(yearG ? [String(y)] : []), k, n, "VALUE", ...(incOut ? [Number(hit?.[3] ?? 0), "VALUE"] : []), ...(share ? [den > 0 ? n / den : null, den > 0 ? "VALUE" : "UNAVAILABLE"] : [])]);
      }
      // P192: a clearance-type table lists every type even when none occurred: a placeholder row for a year with agencies counted and no type
      // gives the table its zero rows (the delivery drops the placeholder itself).
      if (g === "offense.clearance_type") for (const y of keptYears) {
        const b = byYear.find((x) => x.year === y)!;
        if ((every ? b.every.agencies : b.agencies) > 0 && !rows.some((r) => !yearG || r[0] === String(y)))
          rows.push([...(yearG ? [String(y)] : []), NO_CATEGORY, 0, "VALUE", ...(incOut ? [0, "VALUE"] : []), ...(share ? [null, "UNAVAILABLE"] : [])]);
      }
      const columns = [...(yearG ? ["period"] : []), g, ...(twoDims ? [catDims[1].dimension] : []), count.as, `${count.as}_status`, ...(incOut ? [incOut.as, `${incOut.as}_status`] : []), ...(share ? [share.as, `${share.as}_status`] : [])];
      const d = deliverRows(p, period, period.to, columns, rows, statements, deps.release.id, readings);
      // The state sum's coverage, in its words (Jeff 2026-11-01), after the headline.
      const span = yearSet && yearSet.length > 1 ? `in ${yearSet.join(", ")}` : `from ${monthName(period.from)} through ${monthName(period.to)}`;
      const covered = every ? `Counting only the ${fmt(meta.everyAgencies)} Consistent Reporting Agencies that reported every month ${span}.`
        : keptYears.length === 1 ? `Summed over the ${fmt(byYear.find((x) => x.year === keptYears[0])!.agencies)} agencies that reported.` : "Summed over the agencies that reported each year.";
      // No units at all in the agencies counted: a verified zero, said (Codex state-categories review 01.1).
      const none = !rows.length && (every ? meta.everyAgencies : byYear.some((x) => x.agencies)) ? [`None were reported${every ? " by the Consistent Reporting Agencies" : ""} in ${periodWords(period.from, period.to)}.`] : [];
      return { ...d, text: [d.text[0], covered, ...none, every ? "Includes only agencies that reported complete data." : "Includes all agencies.", ...d.text.slice(1)] };
    };
    const everyPlan: NibrsPlan = { ...plan, coverage: { ...plan.coverage, cohort: "same_agencies" } };
    const everyDelivered = deliverView(true, everyPlan);
    const everyOutcome: ShadowOutcome = explainTag("state-sum:answerStateSum.ANSWER_3", { kind: "answer", plan: everyPlan, period, sql: gridSql, delivered: everyDelivered, stateSum: meta });
    // (Its own span: the outer `span` is declared after byCategory() has returned, so it cannot be read here: QL-nibrs-cc6769f8d6.)
    const emptySpan = yearSet && yearSet.length > 1 ? `in ${yearSet.slice(0, -1).join(", ")} and ${yearSet[yearSet.length - 1]}` : `from ${monthName(period.from)} through ${monthName(period.to)}`;
    if (consistent) return !everySet.length ? decline(`No agency reported crimes in every month ${emptySpan}, so there are no Consistent Reporting Agencies for ${Where}.`, undefined, "state-sum.S11")
    : everyDelivered.contractProblems.length ? decline(NOT_YET, `answer contract: ${everyDelivered.contractProblems.join("; ")}`, "state-sum.S12") : everyOutcome;
    const delivered = deliverView(false, plan);
    if (delivered.contractProblems.length) return decline(NOT_YET, `answer contract: ${delivered.contractProblems.join("; ")}`, "state-sum.S13");
    const button: ShadowOption = { label: "Consistent Reporting Agencies", continuation: everyOutcome, role: "consistent_agencies", targetSource: "nibrs" };
    return explainTag("state-sum:answerStateSum.ANSWER_4", { kind: "answer", plan, period, sql: gridSql, delivered, ...(everySet.length ? { buttons: [button] } : {}), stateSum: meta });
  }
}
