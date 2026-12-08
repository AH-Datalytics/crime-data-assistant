/**
 * The current year's clearance rate of a Part I offense, from NIBRS (P57; Jeff 2026-11-16, through the coordinator).
 *
 *   rate        the offenses cleared over the offenses reported, in the months of the year the data holds (January through the
 *               release's last month); the answer says the months. Jeff's answer, whole: "Houston, Texas: 41% of murders reported
 *               in January through September 2026 were cleared. Source: NIBRS." Rate only: no counts, no method sentence.
 *   agency      every month of the span must be reported (a month with no report is named and no rate is given)
 *   state, nation  "Current year calcs for state or nation require only consistent reporting agencies and should say so": the
 *               agencies that reported crimes in every month of the span (state-sum.ts's rule for the Consistent Reporting
 *               Agencies: a VALUE month each, a header in the year), the answer counting only them, with their number
 *   one set     the same agencies for the offenses and for the cleared offenses, so the figures are of one group
 *
 * The completed years' clearance rate is the FBI annual method from Crime Index (P57); this is only the current year.
 */
import type { NibrsPlan } from "../nibrs-plan/plan";
import { explainTag } from "./explain";
import { compilePlan } from "../nibrs-plan/compile";
import type { AnswerStatement } from "../nibrs-plan/result";
import { deliverTable, deliverTable2, fmt, monthName, periodWords, runs } from "./deliver";
import { HISTORICAL_MEASURE } from "./historical";
import { stateName } from "./places";
import { agencySubject, seriesTitle } from "./headline";
import { agencyHeaderSql, universeStates } from "./state-sum";
import { postalState } from "../nibrs-plan/state-codes";
import { NOT_YET } from "./wording";
import type { ShadowDeps, ShadowOutcome } from "./answer";

type Decline = (explanation: string, detail?: string, site?: string) => ShadowOutcome;
type Measure = NibrsPlan["measures"][number];
const list = (xs: string[]) => xs.map((x) => `'${x.replace(/'/g, "''")}'`).join(", ");

/** The months from `from` through `to`, as "YYYY-MM". */
function monthsOf(from: string, to: string): string[] {
  const out: string[] = [];
  for (let y = Number(from.slice(0, 4)), m = Number(from.slice(5, 7)); `${y}-${String(m).padStart(2, "0")}` <= to; m === 12 ? (y++, m = 1) : m++) out.push(`${y}-${String(m).padStart(2, "0")}`);
  return out;
}

/**
 * `reported` (P172, Jeff 2026-11-21: "the agencies that reported cleared X% of murders"): a completed year's clearance rate for a state or the
 * nation, over every agency that reported (the cleared offenses over the offenses of the months each reported), instead of the Consistent
 * Reporting Agencies of the current year's rate.
 */
/**
 * Every state ranked by its clearance rate for one completed year (P173, Jeff 2026-11-21): no minimum, the offenses and the agencies reporting beside each
 * rate. One national grid of the crime's offenses and one of its cleared offenses, grouped by each agency's header state, each state's rate the
 * single-state answer's own (the agencies that reported, the same months for both figures).
 */
export function answerStateClearanceRanking(plan: NibrsPlan, crime: string, deps: ShadowDeps, statements: AnswerStatement[],
  readings: string[], decline: Decline): ShadowOutcome {
  const all = plan.measures.find((m) => !m.as.endsWith("_cleared")), cleared = plan.measures.find((m) => m.as.endsWith("_cleared"));
  const stat = plan.statistics[0];
  // Several whole years are a block for each year, each ranked on its own (Jeff 2026-11-22); part of a year is declined.
  if (!all || !cleared || plan.measures.length !== 2 || plan.statistics.length !== 1 || stat.kind !== "ratio" || plan.filters.length || plan.period.kind !== "absolute"
    || !plan.period.from.endsWith("-01") || !plan.period.to.endsWith("-12"))
    return decline("This isn't available: a ranking of clearance rates for part of a year. Ask for whole years.", undefined, "clearance-current.S1");
  const fromYear = Number(plan.period.from.slice(0, 4)), toYear = Number(plan.period.to.slice(0, 4));
  const years = Array.from({ length: toYear - fromYear + 1 }, (_, i) => fromYear + i);
  const multi = years.length > 1;
  const year = fromYear, period = { from: plan.period.from, to: plan.period.to };
  const words = HISTORICAL_MEASURE[crime]?.words ?? crime.replace(/_/g, " ");
  const header = deps.execute(agencyHeaderSql(deps.target.root, universeStates({ kind: "national" }), years));
  const stateOf = new Map(header.map((r) => [String(r[0]), postalState(String(r[3]))]));
  const oris = [...stateOf.keys()];
  if (!oris.length) return decline(`No agency has a header in the data for ${year}.`, undefined, "clearance-current.S2");
  const clearedFilter: NibrsPlan["filters"][number] = { kind: "attribute", op: "in", dimension: "offense.clearance_status", values: ["cleared"] };
  const sub = (m: Measure, extra: NibrsPlan["filters"] = []): NibrsPlan => ({ ...plan, measures: [{ ...m, filters: undefined }], filters: [...(m.filters ?? []), ...extra], transforms: [],
    groupings: [{ dimension: "time.month", unknown: "visible", absent: "show" }], statistics: [{ kind: "count", as: "n", measure: m.as }], geography: { ...plan.geography } });
  const compile = (p: NibrsPlan) => compilePlan(p, { kind: "absolute", ...period }, { ...deps.target, agencies: oris });
  const cAll = compile(sub(all)), cCleared = compile(sub({ ...cleared, id: cleared.id.replace(/_cleared$/, "") }, [clearedFilter]));
  if (cAll.kind === "unsupported") return decline(NOT_YET, cAll.reason, "clearance-current.S3");
  if (cCleared.kind === "unsupported") return decline(NOT_YET, cCleared.reason, "clearance-current.S4");
  for (const s of cAll.query.statements) if (!statements.includes(s)) statements.push(s);
  // (The same query as the one-state rate's and state-sum.ts's coverage read: ori, year, months, months reported, their sum, conflicts, months with crimes.)
  const perAgency = (sql: string) => new Map(deps.execute(`SELECT ori, CAST(substr(period, 1, 4) AS INTEGER) AS y, count(*) AS months,
      count(*) FILTER (WHERE n_status IN ('VALUE', 'REPORTED_ZERO')) AS rep,
      coalesce(sum(n) FILTER (WHERE n_status IN ('VALUE', 'REPORTED_ZERO')), 0) AS repsum,
      count(*) FILTER (WHERE n_status = 'EVIDENCE_CONFLICT') AS conflicts,
      count(*) FILTER (WHERE n_status = 'VALUE') AS val
    FROM (${sql}) GROUP BY ALL`).map((r) => [`${r[0]}|${r[1]}`, { rep: Number(r[3]), sum: Number(r[4]) }]));
  const gAll = perAgency(cAll.query.sql), gCleared = perAgency(cCleared.query.sql);
  // A bucket for each state and year: an agency counts in a year it reported, with that year's sums.
  const by = new Map<string, { offenses: number; cleared: number; agencies: number }>();
  for (const o of oris) for (const y of years) {
    const a = gAll.get(`${o}|${y}`), c = gCleared.get(`${o}|${y}`);
    if (!a || a.rep <= 0 || c?.rep !== a.rep) continue;
    const k = `${stateOf.get(o)!}|${y}`, t = by.get(k) ?? by.set(k, { offenses: 0, cleared: 0, agencies: 0 }).get(k)!;
    t.offenses += a.sum; t.cleared += c.sum; t.agencies++;
  }
  const rate = (t: { offenses: number; cleared: number }) => (t.offenses ? Math.round((1000 * t.cleared) / t.offenses) / 10 : null);
  const ranked = [...by.entries()].map(([k, t]) => ({ s: k.split("|")[0], y: Number(k.split("|")[1]), t, v: rate(t) }))
    .sort((a, b) => a.y - b.y || (a.v === null ? 1 : b.v === null ? -1 : b.v - a.v) || b.t.offenses - a.t.offenses || stateName(a.s).localeCompare(stateName(b.s)));
  if (!ranked.length) return decline(`No agency reported ${words} in ${multi ? `${fromYear}-${toYear}` : year}.`, undefined, "clearance-current.S5");
  const statusOf = (v: number | null) => (v === null ? "UNAVAILABLE" : "VALUE");
  const W = `${words[0].toUpperCase()}${words.slice(1)}`;
  const lines = [`${multi ? `${fromYear}-${toYear}` : year} ${W} Cleared (%) by State`,
    `Every state, from the highest clearance rate to the lowest${multi ? " within each year; the years are not added together" : ""}. Each rate is the offenses cleared over the offenses reported, summed over the agencies that reported in ${multi ? "that year" : year}.`, "Includes all agencies."];
  const plan2: NibrsPlan = { ...plan, statistics: [stat, { kind: "count", as: "offenses", measure: all.as }, { kind: "agencies", as: "agencies", measure: all.as }], transforms: [],
    groupings: multi && !plan.groupings.some((g) => g.dimension === "time.year") ? [...plan.groupings, { dimension: "time.year", unknown: "visible", absent: "show" }] : plan.groupings };
  const supports = [{ as: "offenses", header: "Offenses", cells: ranked.map((r) => ({ value: r.t.offenses, status: "VALUE" })) },
    { as: "agencies", header: "Agencies reporting", cells: ranked.map((r) => ({ value: r.t.agencies, status: "VALUE" })) }];
  const delivered = multi
    ? deliverTable2(plan2, { dimension: "geo.state", header: "State" }, { dimension: "time.year", header: "Year" }, { as: stat.as, header: `${W} cleared (%)` },
      ranked.map((r) => ({ k1: stateName(r.s), k2: String(r.y), value: r.v, status: statusOf(r.v) })), lines, statements, deps.release.id, readings, supports)
    : deliverTable(plan2, { dimension: "geo.state", header: "State" }, { as: stat.as, header: `${W} cleared (%)` },
      ranked.map((r) => ({ key: stateName(r.s), value: r.v, status: statusOf(r.v) })), lines, statements, deps.release.id, readings, supports);
  if (delivered.contractProblems.length) return decline(NOT_YET, `answer contract: ${delivered.contractProblems.join("; ")}`, "clearance-current.S6");
  const text = [...lines, "Source: NIBRS."];
  return explainTag("clearance-current:answerStateClearanceRanking.ANSWER", { kind: "answer", plan: plan2, period, sql: cCleared.query.sql, delivered: { ...delivered, text, headline: text[0] } });
}

/**
 * A state's clearance rate for several completed years (P172): each year's rate over the agencies that reported that year, one row a year,
 * every figure the single-year answer's own. A year with no rate is a blank row, never a zero.
 */
export function answerStateClearanceSeries(plan: NibrsPlan, years: number[], crime: string, deps: ShadowDeps, statements: AnswerStatement[],
  readings: string[], decline: Decline, note: string | null): ShadowOutcome {
  const stat = plan.statistics[0];
  const words = HISTORICAL_MEASURE[crime]?.words ?? crime.replace(/_/g, " ");
  const place = plan.geography.places[0];
  const Where = place.kind === "state" ? stateName(place.code) : "United States";
  const rows: { key: string; value: number | null; status: string }[] = [];
  let first: ShadowOutcome | null = null, lastSql = "";
  for (const y of years) {
    const o = answerCurrentClearance({ ...plan, groupings: [] }, { from: `${y}-01`, to: `${y}-12` }, crime, deps, statements, readings, decline, true);
    const m = o.kind === "answer" ? /cleared ([\d.]+)% of/.exec(o.delivered.text[0]) : null;
    if (!m) { first ??= o; rows.push({ key: String(y), value: null, status: "UNAVAILABLE" }); continue; }
    rows.push({ key: String(y), value: Number(m[1]), status: "VALUE" });
    if (o.kind === "answer") lastSql = o.sql;
  }
  if (!rows.some((r) => r.value !== null)) return first ?? decline(`No clearance rate is given: no ${words} were reported.`, undefined, "clearance-current.S7");
  // P159: place, what is counted, the series, then the timeframe ("Florida Rapes Cleared (%) Per Year, 2017-2025").
  const span = years.length > 1 ? `${years[0]}-${years[years.length - 1]}` : String(years[0]);
  const title = seriesTitle(span, `${words} Cleared (%)`, "year", Where);
  const lines = [title, "Each year's rate is the offenses cleared over the offenses reported, summed over the agencies that reported that year.", "Includes all agencies.", ...(note ? [note] : [])];
  const plan2: NibrsPlan = { ...plan, groupings: [{ dimension: "time.year", unknown: "visible", absent: "show" }] };
  const delivered = deliverTable(plan2, { dimension: "time.year", header: "Year" }, { as: stat.as, header: `${words[0].toUpperCase()}${words.slice(1)} cleared (%)` }, rows, lines, statements, deps.release.id, readings);
  if (delivered.contractProblems.length) return decline(NOT_YET, `answer contract: ${delivered.contractProblems.join("; ")}`, "clearance-current.S8");
  const text = [...lines, "Source: NIBRS."];
  return explainTag("clearance-current:answerStateClearanceSeries.ANSWER", { kind: "answer", plan: plan2, period: { from: `${years[0]}-01`, to: `${years[years.length - 1]}-12` }, sql: lastSql, delivered: { ...delivered, text, headline: text[0] } });
}

export function answerCurrentClearance(plan: NibrsPlan, period: { from: string; to: string }, crime: string, deps: ShadowDeps, statements: AnswerStatement[],
  readings: string[], decline: Decline, reported = false): ShadowOutcome {
  const place = plan.geography.places[0];
  const all = plan.measures.find((m) => !m.as.endsWith("_cleared")), cleared = plan.measures.find((m) => m.as.endsWith("_cleared"));
  const stat = plan.statistics[0];
  if (!all || !cleared || plan.measures.length !== 2 || plan.statistics.length !== 1 || stat.kind !== "ratio" || plan.groupings.length || plan.transforms.length
    || (place.kind !== "agency" && place.kind !== "state" && place.kind !== "national"))
    return decline("This isn't available: this form of a clearance rate.", undefined, "clearance-current.S9");
  const words = HISTORICAL_MEASURE[crime]?.words ?? crime.replace(/_/g, " ");
  const when = periodWords(period.from, period.to);
  const span = `from ${monthName(period.from)} through ${monthName(period.to)}`;
  const target = deps.target;
  // The cleared offenses are the crime with a clearance filter (a cleared status, as the file has it): the `_cleared` measure is a catalog
  // name the compiler has no definition for.
  const clearedFilter: NibrsPlan["filters"][number] = { kind: "attribute", op: "in", dimension: "offense.clearance_status", values: ["cleared"] };
  const sub = (m: Measure, extra: NibrsPlan["filters"] = []): NibrsPlan => ({ ...plan, measures: [{ ...m, filters: undefined }], filters: [...plan.filters, ...(m.filters ?? []), ...extra], transforms: [],
    groupings: [{ dimension: "time.month", unknown: "visible", absent: "show" }], statistics: [{ kind: "count", as: "n", measure: m.as }] });

  // The agencies counted: the one agency, or a state's or the nation's header agencies (state-sum.ts).
  const where = place.kind === "national" ? "the United States" : place.kind === "state" ? stateName(place.code) : place.label;
  const Where = place.kind === "national" ? "United States" : where;
  const year = Number(period.from.slice(0, 4));
  const header = place.kind === "agency" ? [] : deps.execute(agencyHeaderSql(target.root, universeStates(place), [year]));
  const oris = place.kind === "agency" ? [place.ori] : [...new Set(header.map((r) => String(r[0])))];
  if (!oris.length) return decline(`No agency in ${where} has a header in the data for ${when}.`, undefined, "clearance-current.S10");
  const withHeader = new Set(oris);

  // The monthly grid of the agencies (one agency, or a state's or the nation's), as state-sum.ts reads it: a month reported as zero is a
  // reported month, and an agency's every month is known or named.
  const compile = (p: NibrsPlan) => compilePlan(p, { kind: "absolute", ...period }, { ...target, agencies: oris });
  const cAll = compile(sub(all)), cCleared = compile(sub({ ...cleared, id: cleared.id.replace(/_cleared$/, "") }, [clearedFilter]));
  if (cAll.kind === "unsupported") return decline(NOT_YET, cAll.reason, "clearance-current.S11");
  if (cCleared.kind === "unsupported") return decline(NOT_YET, cCleared.reason, "clearance-current.S12");
  // The plan's own statements: the cleared grid's clearance statement belongs to a plan that filters by clearance, and this plan (the ratio of
  // two named measures) does not; the answer says nothing of the file's clearance rule (Jeff: "That's it").
  for (const s of cAll.query.statements) if (!statements.includes(s)) statements.push(s);
  const clearedSql = cCleared.query.sql;

  // Per agency: the months in the span, the months with crimes reported (VALUE), the months reported at all (VALUE or REPORTED_ZERO),
  // and the sum of the reported months.
  // (The same query as state-sum.ts's coverage read: ori, year, months, months reported, their sum, conflicts, months with crimes.)
  const perAgency = (sql: string) => new Map(deps.execute(`SELECT ori, CAST(substr(period, 1, 4) AS INTEGER) AS y, count(*) AS months,
      count(*) FILTER (WHERE n_status IN ('VALUE', 'REPORTED_ZERO')) AS rep,
      coalesce(sum(n) FILTER (WHERE n_status IN ('VALUE', 'REPORTED_ZERO')), 0) AS repsum,
      count(*) FILTER (WHERE n_status = 'EVIDENCE_CONFLICT') AS conflicts,
      count(*) FILTER (WHERE n_status = 'VALUE') AS val
    FROM (${sql}) GROUP BY ALL`).map((r) => [String(r[0]), { months: Number(r[2]), rep: Number(r[3]), sum: Number(r[4]), val: Number(r[6]) }]));
  const gAll = perAgency(cAll.query.sql), gCleared = perAgency(cCleared.query.sql);
  const span0 = monthsOf(period.from, period.to).length;

  if (place.kind === "agency") {
    // Every month reported: a month with no report is named, and no rate is given (P58).
    const a = gAll.get(place.ori), c = gCleared.get(place.ori);
    if (!a || a.rep < span0) {
      const missing = deps.execute(`SELECT ori, period, n, n_status FROM (${cAll.query.sql}) ORDER BY period`)
        .filter((r) => !["VALUE", "REPORTED_ZERO"].includes(String(r[3]))).map((r) => String(r[1]).slice(0, 7));
      const named = missing.length ? runs(missing) : when;
      return decline(`No clearance rate is given: no data is available for ${named}.`, undefined, "clearance-current.S13");
    }
    if (!c || c.rep < span0) return decline(`No clearance rate is given: no data is available for ${when}.`, undefined, "clearance-current.S14");
    if (!a.sum) return decline(`No clearance rate is given: no ${words} were reported in ${when}.`, undefined, "clearance-current.S15");
    return deliver(c.sum, a.sum, [`${agencySubject(place.label, place.ori).text} cleared ${rateOf(c.sum, a.sum)}% of the ${words} reported in ${when}.`]);
  }

  // A completed year for a state or the nation (P172): every agency that reported at least one month, the same months for both figures.
  if (reported) {
    const every = oris.filter((o) => withHeader.has(o) && (gAll.get(o)?.rep ?? 0) > 0 && gCleared.get(o)?.rep === gAll.get(o)?.rep);
    if (!every.length) return decline(`No agency in ${where} reported crimes in ${when}.`, undefined, "clearance-current.S16");
    const d = every.reduce((n, o) => n + gAll.get(o)!.sum, 0), c = every.reduce((n, o) => n + gCleared.get(o)!.sum, 0);
    if (!d) return decline(`No clearance rate is given: no ${words} were reported in ${when}.`, undefined, "clearance-current.S17");
    return deliver(c, d, [`${place.kind === "national" ? "The United States" : Where} cleared ${rateOf(c, d)}% of the ${words} reported in ${when}, summed over the ${fmt(every.length)} agencies that reported.`, "Includes all agencies."]);
  }
  // A state or the nation: the Consistent Reporting Agencies, one set for both figures.
  const set =oris.filter((o) => withHeader.has(o) && gAll.get(o)?.val === gAll.get(o)?.months && gAll.get(o)!.months === span0 && gCleared.get(o)?.rep === span0);
  if (!set.length) return decline(`No agency reported crimes in every month ${span}, so there are no Consistent Reporting Agencies for ${Where}.`, undefined, "clearance-current.S18");
  const den = set.reduce((n, o) => n + gAll.get(o)!.sum, 0), num = set.reduce((n, o) => n + gCleared.get(o)!.sum, 0);
  if (!den) return decline(`No clearance rate is given: no ${words} were reported in ${when}.`, undefined, "clearance-current.S19");
  return deliver(num, den, [`${place.kind === "national" ? "The United States" : Where} cleared ${rateOf(num, den)}% of the ${words} reported in ${when}, counting only the ${fmt(set.length)} Consistent Reporting Agencies that reported every month ${span}.`]);

  function rateOf(n: number, d: number): string { return String(Math.round((1000 * n) / d) / 10); }
  function deliver(n: number, d: number, lines: string[]): ShadowOutcome {
    const value = Math.round((1000 * n) / d) / 10;
    const header0 = `${words[0].toUpperCase()}${words.slice(1)} cleared (%)`;
    const delivered = deliverTable(plan, null, { as: stat.as, header: header0 }, [{ key: null, value, status: "VALUE" }], lines, statements, deps.release.id, readings);
    if (delivered.contractProblems.length) return decline(NOT_YET, `answer contract: ${delivered.contractProblems.join("; ")}`, "clearance-current.S20");
    // Jeff's answer, whole: the sentence (with the Consistent Reporting Agencies line for a state or the nation) and the source.
    const text = [...lines, "Source: NIBRS."];
    return explainTag("clearance-current:answerCurrentClearance.ANSWER", { kind: "answer", plan, period, sql: clearedSql, delivered: { ...delivered, text, headline: text[0] } });
  }
}
