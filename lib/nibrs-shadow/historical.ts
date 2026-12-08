/**
 * Historical for agencies (design note 2026-11-01-historical-engine-design.md; P75-P79): a Part I offense for one or
 * several named agencies in completed years, read from the Crime Index build (scripts/build-crimeindex.py), never
 * from the app's live tables, never summed from NIBRS and never spliced with another source (P14).
 *
 *   values     exactly as Crime Index publishes them: counts (*_total) and populations; rates per 100,000 (P75,
 *              amended by Jeff 2026-11-01): the published *_capita first; where the file has none but publishes the
 *              count and the population, the count per 100,000 of that population to one decimal, as crimeindex.org's
 *              page shows it (TX0200000 1960: 10 / 41,843 -> 23.9); blank only when either is missing
 *   blanks     a missing row or a blank cell is "not available in this data", never zero and never "not reported"
 *   years      from the earliest year Crime Index publishes for the agency (P76) through the build's last; a year
 *              outside the build is named
 *   clearance  the published clearance percentage (*_cleared_rate), with the counts where the file has them
 *   change     two years' counts; no change from a missing or zero base
 *   source     "Source: Crime Index." (P77)
 */
import fs from "node:fs";
import path from "node:path";
import type { Meaning } from "../answer-eval/case";
import type { ResultTable } from "../nibrs-plan/result";
import { pct1, rankAgencies, truncatedTieSentence } from "../nibrs-plan/transforms";
import { fmt, fmtRate, periodWords, SRS_SOURCE } from "./deliver";
import { stateName } from "./places";
import { headerStates } from "../nibrs-plan/state-codes";
import { answerSrs, answerSrsSeveral, type SrsPlace } from "./srs";
import { titleCase } from "./titles";
import { agencySubject, changeSentence, countSentence, rateChangeSentence, rateSentence, seriesTitle, titleTimeframe } from "./headline";
import { explainTag } from "./explain";

/** Where the Crime Index build is, and the years it holds. */
export type HistoricalBuild = { root: string; release: string; firstYear: number; lastYear: number; clearanceFirstYear: number };
/** The build at `root`, from its own manifest (release and years); undefined when there is none. */
export function historicalBuildAt(root: string | undefined): HistoricalBuild | undefined {
  if (!root) return undefined;
  const file = path.join(root, "manifest.json");
  if (!fs.existsSync(file)) return undefined;
  const m = JSON.parse(fs.readFileSync(file, "utf8")) as { release: string; inputs: Record<string, { years: [number, number] }> };
  const crime = m.inputs.historical_crime.years, clearances = m.inputs.historical_clearances.years;
  return { root: root.replace(/\\/g, "/"), release: m.release, firstYear: crime[0], lastYear: crime[1], clearanceFirstYear: clearances[0] };
}
/** P75: the published rate; otherwise the count per 100,000 of the population, one decimal, as crimeindex.org's page; null when either is missing. */
export function historicalRate(published: number | null, total: number | null, population: number | null): { rate: number | null; computed: boolean } {
  if (published !== null) return { rate: published, computed: false };
  if (total === null || population === null || population <= 0) return { rate: null, computed: false };
  return { rate: Math.round((total * 1e6) / population) / 10, computed: true };
}

/** The reader's Part I measures -> the build's column stem, the words for a count, and the label schema's name and unit. */
export const HISTORICAL_MEASURE: Record<string, { col: string; words: string; name: string; unit: string }> = {
  murder: { col: "murder", words: "murders", name: "murder", unit: "victim" },
  homicide: { col: "murder", words: "murders", name: "murder", unit: "victim" },
  homicide_all: { col: "murder", words: "murders", name: "murder", unit: "victim" },
  rape: { col: "rape", words: "rapes", name: "rape", unit: "victim" },
  robbery: { col: "robbery", words: "robberies", name: "robbery", unit: "offense" },
  aggravated_assault: { col: "assault", words: "aggravated assaults", name: "aggravated assault", unit: "victim" },
  burglary: { col: "burglary", words: "burglaries", name: "burglary", unit: "offense" },
  theft: { col: "theft", words: "larceny-thefts", name: "theft", unit: "offense" },
  motor_vehicle_theft: { col: "motor", words: "motor vehicle thefts", name: "motor vehicle theft", unit: "offense" },
  violent_crime: { col: "violent", words: "violent crimes", name: "violent crime", unit: "victim (robbery by offense)" },
  property_crime: { col: "property", words: "property crimes", name: "property crime", unit: "offense" },
};
export const isHistoricalMeasure = (m: string) => m in HISTORICAL_MEASURE;
/**
 * The unit asked fits the file's count (Codex review 01.1): none named, or the offense's own unit (victims for murder,
 * rape and aggravated assault; offenses for robbery and the property offenses). Violent crime mixes the two, so only
 * the crime itself. "Robbery victims" is not the file's robbery count.
 */
/** How the file counts a crime, in words ("robberies as offenses"), for a decline that names it. */
export function historicalCounts(measure: string): string {
  const m = HISTORICAL_MEASURE[measure];
  return m.unit === "victim" ? `${m.words} by victim` : m.unit === "offense" ? `${m.words} as offenses` : `${m.words} as one total (murder, rape and aggravated assault by victim, robbery by offense)`;
}
export function historicalUnitFits(measure: string, unit: string | null): boolean {
  const m = HISTORICAL_MEASURE[measure];
  if (!m || unit === null) return !!m;
  return (unit === "victims" && m.unit === "victim") || (unit === "offenses" && m.unit === "offense");
}

/** `name`: the agency's name, for the meaning ("Denver"); `label`: what the answer shows ("Denver, Colorado"). */
export type HistoricalAgency = { ori: string; label: string; name: string; state: string };
export type HistoricalQuestion = {
  measure: string; agencies: HistoricalAgency[]; from: number; to: number; byYear: boolean;
  statistic: "count" | "rate" | "clearance_rate"; comparison: { earlier: number; later: number; change?: true } | null;
  /** Lines after the title (a span reaching this year names it as Current Trends'). */
  notes?: string[];
  /** The agencies by their FBI names ("Figures for the Denver Police Department."): named, not "reported by" (design note, section 3). */
  agencyLine?: string;
  /** A line after the agency's (a county answered from its sheriff's office): shown as a note, never as restated. */
  agencyNote?: string;
  /**
   * States or the nation shown beside the agencies (answerBeside, population.ts), and every place's name in the order
   * asked (each statistic column's, `x.<i>`), for the title and the chart's series.
   */
  beside?: SrsPlace[];
  shown?: string[];
  /** A clearance question that also asked a state or region (answerBeside): the note that they are not available. */
  unavailableParts?: boolean;
  /** A state's agencies listed by population (population.ts, item 11b): the state, how many, the largest few. */
  list?: { state: string; count: number; top: { label: string; population: number }[] };
  /** A ranking of a state's city agencies (answerHistoricalRanking): the state, the direction and how many. */
  ranking?: { state: string; direction: "top" | "bottom"; limit: number; minPopulation: number | null };
  /** A county-wide sum (answerCountywide): each member agency and the years it is in the county, so a checker sums the same agencies (job SB1). */
  countywide?: { members: { ori: string; label: string; state: string; years: number[] }[] };
};
export type HistoricalAnswer = {
  kind: "historical"; meaning: Meaning; period: { from: string; to: string };
  /** The question answered, for its presentation (lib/answer-contract). */
  question: HistoricalQuestion;
  delivered: { table: ResultTable; text: string[] };
  /** Provenance: the table and column read and the release, so every figure is shown to be the file's. */
  read: { table: string; column: string; release: string };
};
export type HistoricalDecline = { kind: "historical-decline"; explanation: string };

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const yearsWords = (a: number, b: number) => (a === b ? String(a) : `${a} through ${b}`);
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
/**
 * Cities whose figures sit under another agency (Jeff 2026-11-10), until nibrs-model's crosswalk carries them: the
 * Jacksonville Sheriff's Office (consolidated with the city, typed "county") is the city of Jacksonville; the empty
 * duplicate city rows (Jacksonville's own, St. Louis's MO0956800, Louisville's KY0560200) are dropped, the reporting
 * departments (MOSPD0000, KY0568000) being those cities. Used by every city ranking and "largest cities" set.
 */
export const CITY_AS = { asCity: { FL0160000: "Jacksonville" } as Record<string, string>, drop: ["FL0160200", "MO0956800", "KY0560200"] };
/**
 * The agency series read for named agencies. Jacksonville (FL0160000, counted as the city by CITY_AS) takes the city
 * police's figures (FL0160200) for 1960-2020, where the FBI published them for the city; the sheriff's office's own rows
 * are used outside those years (1930-1959 and 2021 on), and its small 1960-1971 county figures are not (P196, 2026-12-04).
 */
export function agencyCrimeSeries(build: HistoricalBuild): string {
  const f = `${build.root}/agency_crime.parquet`.replace(/'/g, "''");
  return `(SELECT * REPLACE (CASE WHEN ori = 'FL0160200' THEN 'FL0160000' ELSE ori END AS ori) FROM read_parquet('${f}') `
    + `WHERE NOT (ori = 'FL0160000' AND year BETWEEN 1960 AND 2020) AND NOT (ori = 'FL0160200' AND year NOT BETWEEN 1960 AND 2020))`;
}
/** SQL: a row is a city (Crime Index's type, or one of CITY_AS's), and not a dropped duplicate. */
export function citySql(col = ""): string {
  const c = col ? `${col}.` : "";
  return `(${c}type = 'city' OR ${c}ori IN (${Object.keys(CITY_AS.asCity).map((o) => `'${o}'`).join(", ")})) AND ${c}ori NOT IN (${CITY_AS.drop.map((o) => `'${o}'`).join(", ")})`;
}
/** SQL: an agency's name, with CITY_AS's city names. */
export function cityNameSql(col = ""): string {
  const c = col ? `${col}.` : "";
  return `CASE ${Object.entries(CITY_AS.asCity).map(([o, n]) => `WHEN ${c}ori = '${o}' THEN '${n.replace(/'/g, "''")}'`).join(" ")} ELSE ${c}name END`;
}

const ucFirst = (s: string) => `${s[0].toUpperCase()}${s.slice(1)}`;
/** The answer's lines: the title, the agencies named, then the rest. */
/** Which agency Jacksonville's figures come from, by years (agencyCrimeSeries); said when the span reaches 1960-2020. */
const jacksonvilleLine = (hq: HistoricalQuestion): string[] =>
  hq.agencies.some((a) => a.ori === "FL0160000") && hq.from <= 2020 && hq.to >= 1960
    ? ["Jacksonville's figures are the Jacksonville Sheriff's Office's for 1930 to 1959 and 2021 on, and the Jacksonville Police Department's for 1960 to 2020."] : [];
const lines = (hq: HistoricalQuestion, title: string, ...rest: string[]) => [title, ...(hq.agencyLine ? [hq.agencyLine] : []), ...(hq.agencyNote ? [hq.agencyNote] : []), ...jacksonvilleLine(hq), ...rest];
const placeOf = (a: HistoricalAgency): Meaning["places"][number] => ({ kind: "agency", name: a.name, ...(a.state ? { state: a.state } : {}) });

export function answerHistorical(hq: HistoricalQuestion, build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[hq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  const clearance = hq.statistic === "clearance_rate";
  const first = clearance ? build.clearanceFirstYear : build.firstYear;
  // P76, D04: the part of the span the build holds; the rest named; nothing held: declined, the range named.
  const wanted = range(hq.from, hq.to);
  const covered = wanted.filter((y) => y >= first && y <= build.lastYear);
  const outside = wanted.filter((y) => !covered.includes(y));
  const span = `Historical ${clearance ? "clearance " : ""}figures in the data cover ${first} through ${build.lastYear}`;
  if (!covered.length) return { kind: "historical-decline", explanation: `${span}, so ${yearsWords(hq.from, hq.to)} ${hq.from === hq.to ? "is" : "are"} outside them.` };
  // The years before and after the data named apart ("1959 and 2026 are outside them", never "1959 through 2026":
  // Codex clearance review 01.2).
  const before = outside.filter((y) => y < first), after = outside.filter((y) => y > build.lastYear);
  const outsideWords = [before, after].filter((ys) => ys.length).map((ys) => yearsWords(ys[0], ys[ys.length - 1])).join(" and ");
  const outsideLine = outside.length ? [`${span}; ${outsideWords} ${outside.length > 1 ? "are" : "is"} outside them.`] : [];
  const several = hq.agencies.length > 1;
  const where = several ? hq.agencies.map((a) => a.label).join(" and ") : hq.agencies[0].label;
  const meaningBase = { source: "historical" as const, places: hq.agencies.map(placeOf), filters: [] as string[] };
  const oris = hq.agencies.map((a) => q(a.ori)).join(", ");

  if (clearance) {
    // A change in a clearance rate is not computed here: said, never answered as the rates by year (Codex clearance
    // review 01.1).
    if (hq.comparison) return { kind: "historical-decline", explanation: "This isn't available: a change in a clearance rate. Ask for the clearance rate by year." };
    // The published clearance percentage, with its counts where the file has them; never averaged or recomputed.
    // Several agencies or several years (item 7, coordinator 2026-11-07: "murder clearance rate in Chicago since 2010",
    // "Compare murder clearance rates in Houston and Dallas since 2000"): each agency's published percentage for each
    // year, side by side, never combined; a year with none is blank and named; years outside the build are named.
    if (several || wanted.length !== 1 || hq.byYear) {
      const col = `${m.col}_cleared_rate`;
      const got = execute(`SELECT ori, year, ${col} FROM read_parquet(${q(`${build.root}/agency_clearances.parquet`)}) `
        + `WHERE ori IN (${oris}) AND year BETWEEN ${covered[0]} AND ${covered[covered.length - 1]} ORDER BY ori, year`);
      const at = new Map(got.map((r) => [`${r[0]}|${r[1]}`, num(r[2])]));
      const rateOf = (ori: string, y: number) => at.get(`${ori}|${y}`) ?? null;
      const header = `${ucFirst(m.words)} cleared (%)`;
      const meaningOf = (period: { from: string; to: string }, groupings: string[]) => ({ ...meaningBase, period, measures: [{ name: `${m.name} cleared`, unit: "offense" }], groupings, statistic: "rate" as const, denominator: `${m.words}, per 100` });
      const spansOf = (ys: number[]) => ys.reduce<[number, number][]>((out, y) => { const l = out[out.length - 1]; if (l && y === l[1] + 1) l[1] = y; else out.push([y, y]); return out; }, []);
      const yearsSaid = (sp: [number, number][]) => {
        const w = sp.map(([a, b]) => (a === b ? String(a) : `${a} to ${b}`));
        return sp.length === 1 && sp[0][0] !== sp[0][1] ? `from ${w[0]}` : `in ${w.length > 1 ? `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}` : w[0]}`;
      };
      const blanks = (ys: number[]) => hq.agencies.flatMap((a) => {
        const miss = ys.filter((y) => rateOf(a.ori, y) === null);
        return miss.length ? [`Crime Index has no ${m.name} clearance rate for ${a.label} ${yearsSaid(spansOf(miss))}, shown blank.`] : [];
      });
      const notes = [...outsideLine, ...(hq.notes ?? [])];
      // Several agencies in one year: a row each.
      if (several && !hq.byYear && covered.length === 1) {
        const y = covered[0], period = { from: `${y}-01`, to: `${y}-12` };
        return explainTag("historical:answerHistorical.DELIVER_HISTORICAL", {
          kind: "historical", question: hq, period, meaning: meaningOf(period, ["agency"]),
          delivered: { table: { columns: [{ binding: { kind: "grouping", dimension: "geo.agency" }, header: "Agency" }, { binding: { kind: "statistic", as: "clearance_rate" }, header }],
            rows: hq.agencies.map((a) => [a.label, rateOf(a.ori, y)]) },
            text: lines(hq, seriesTitle(String(y), `${ucFirst(m.words)} Cleared (%)`, "Agency", where), ...notes, ...blanks([y]), SRS_SOURCE) },
          read: { table: "agency_clearances", column: col, release: build.release },
        });
      }
      // By year: the series starts at its first year with a figure for any agency, as a crime series does.
      const firstFigure = covered.findIndex((y) => hq.agencies.some((a) => rateOf(a.ori, y) !== null));
      if (firstFigure < 0) return { kind: "historical-decline", explanation: `Crime Index has no ${m.name} clearance rate for ${where} ${yearsSaid(spansOf(covered))}: not available in this data.` };
      const kept = covered.slice(firstFigure);
      const startNote = firstFigure > 0 ? [`Crime Index has no ${m.name} clearance rate for ${where} ${yearsSaid(spansOf(covered.slice(0, firstFigure)))}, so the chart and table start in ${kept[0]}.`] : [];
      const period = { from: `${kept[0]}-01`, to: `${kept[kept.length - 1]}-12` };
      const columns: ResultTable["columns"] = [{ binding: { kind: "grouping", dimension: "time.year" }, header: "Year", ordered: true },
        ...hq.agencies.map((a, i) => ({ binding: { kind: "statistic" as const, as: several ? `clearance_rate.${i}` : "clearance_rate" }, header: several ? `${a.label}: ${m.words} cleared (%)` : header }))];
      return explainTag("historical:answerHistorical.DELIVER_HISTORICAL_2", {
        kind: "historical", question: hq, period, meaning: meaningOf(period, ["year", ...(several ? ["agency"] : [])]),
        delivered: { table: { columns, rows: kept.map((y) => [String(y), ...hq.agencies.map((a) => rateOf(a.ori, y))]) },
          text: lines(hq, seriesTitle(kept[0] === kept[kept.length - 1] ? String(kept[0]) : `${kept[0]} to ${kept[kept.length - 1]}`, `${ucFirst(m.words)} Cleared (%)`, "Year", where), ...startNote, ...notes, ...blanks(kept), SRS_SOURCE) },
        read: { table: "agency_clearances", column: col, release: build.release },
      });
    }
    const y = covered[0], col = `${m.col}_cleared_rate`;
    const r = execute(`SELECT ${m.col}_cleared_rate, ${m.col}_cleared_total, ${m.col}_all_total FROM read_parquet(${q(`${build.root}/agency_clearances.parquet`)}) WHERE ori IN (${oris}) AND year = ${y}`)[0];
    const [rate, cleared, all] = r ? r.map(num) : [null, null, null];
    if (rate === null) return { kind: "historical-decline", explanation: `Crime Index has no ${m.name} clearance rate for ${where} in ${y}: not available in this data.` };
    // The counts in a sentence of their own: the lead gives the percentage, the page shows these as a note.
    const counts = cleared !== null && all !== null ? ` That is ${fmt(cleared)} of ${fmt(all)} ${m.words}.` : "";
    return explainTag("historical:answerHistorical.DELIVER_HISTORICAL_3", {
      kind: "historical", question: hq, period: { from: `${y}-01`, to: `${y}-12` },
      meaning: { ...meaningBase, period: { from: `${y}-01`, to: `${y}-12` }, measures: [{ name: `${m.name} cleared`, unit: "offense" }], groupings: [], statistic: "rate", denominator: `${m.words}, per 100` },
      delivered: { table: { columns: [{ binding: { kind: "statistic", as: "clearance_rate" }, header: `${ucFirst(m.words)} cleared (%)` }], rows: [[rate]] },
        text: lines(hq, `${agencySubject(hq.agencies[0].label, hq.agencies[0].ori).text} cleared ${rate}% of its ${m.words} in ${y}${cleared !== null && all !== null ? `: ${fmt(cleared)} of ${fmt(all)}` : ""}.`, SRS_SOURCE) },
      read: { table: "agency_clearances", column: col, release: build.release },
    });
  }

  const col = `${m.col}_${hq.statistic === "rate" ? "capita" : "total"}`;
  const got = execute(`SELECT ori, year, ${m.col}_total, ${m.col}_capita, population FROM ${agencyCrimeSeries(build)} `
    + `WHERE ori IN (${oris}) AND year BETWEEN ${covered[0]} AND ${covered[covered.length - 1]} ORDER BY ori, year`);
  const cell = new Map(got.map((r) => [`${r[0]}|${r[1]}`, { total: num(r[2]), capita: num(r[3]), population: num(r[4]) }]));
  const value = (ori: string, y: number) => {
    const c = cell.get(`${ori}|${y}`);
    if (!c) return null;
    if (hq.statistic !== "rate") return c.total;
    const r = historicalRate(c.capita, c.total, c.population);
    return r.rate;
  };
  const read = { table: "agency_crime", column: col, release: build.release };
  const header = `${ucFirst(m.words)}${hq.statistic === "rate" ? " per 100,000" : ""}`;
  const shown = (v: number) => (hq.statistic === "rate" ? fmtRate(v) : fmt(v));
  // The years shown blank, by place and in spans, in the words of a series' start note (redesign test, coordinator
  // 2026-11-04: "Memphis, Tennessee 1930, Memphis, Tennessee 1931" read as a list of places): "Crime Index has no robbery
  // figures for Memphis, Tennessee from 1930 to 1931, shown blank."
  const what = hq.statistic === "rate" ? `${m.name} rate` : `${m.name} figure`;
  const spansOf = (ys: number[]) => ys.reduce<[number, number][]>((out, y) => { const l = out[out.length - 1]; if (l && y === l[1] + 1) l[1] = y; else out.push([y, y]); return out; }, []);
  const yearsWords2 = (sp: [number, number][]) => {
    const w = sp.map(([a, b]) => (a === b ? String(a) : `${a} to ${b}`));
    return sp.length === 1 && sp[0][0] !== sp[0][1] ? `from ${w[0]}` : `in ${w.length > 1 ? `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}` : w[0]}`;
  };
  // P75 "and the answer says so" (coordinator 2026-11-06): the years whose rate Crime Index leaves blank and the page
  // computes from the published count and population.
  const computedLine = (ys: number[]) => hq.statistic !== "rate" ? [] : hq.agencies.flatMap((a) => {
    const done = ys.filter((y) => { const c = cell.get(`${a.ori}|${y}`); return !!c && historicalRate(c.capita, c.total, c.population).computed; });
    return done.length ? [`Crime Index publishes no ${m.name} rate for ${a.label} ${yearsWords2(spansOf(done))}; ${done.length > 1 ? "those years' rates are" : "that year's rate is"} the count per 100,000 of the published population.`] : [];
  });
  const blankLine = (ys: number[]) => hq.agencies.flatMap((a) => {
    const miss = ys.filter((y) => value(a.ori, y) === null);
    return miss.length ? [`Crime Index has no ${what}${miss.length > 1 ? "s" : ""} for ${a.label} ${yearsWords2(spansOf(miss))}, shown blank.`] : [];
  });

  // A change (P54): two years' counts, the change and the percent change (P55: none from a zero base).
  if (hq.comparison && hq.statistic === "count") {
    if (several) return { kind: "historical-decline", explanation: "This isn't available: a change for more than one agency. Ask for one agency." };
    const [E, L] = [hq.comparison.earlier, hq.comparison.later];
    const ori = hq.agencies[0].ori;
    const two = execute(`SELECT year, ${m.col}_total FROM ${agencyCrimeSeries(build)} WHERE ori = ${q(ori)} AND year IN (${E}, ${L})`);
    const at = (y: number) => num(two.find((r) => Number(r[0]) === y)?.[1]);
    const e = at(E), l = at(L);
    if (e === null || l === null) return { kind: "historical-decline", explanation: `Crime Index has no ${m.words} for ${where} in ${e === null ? E : L}: not available in this data, so there is no change to give.` };
    const change = l - e, pct = e === 0 ? null : pct1(change, e);
    const signed = (n: number) => (n > 0 ? `+${fmt(n)}` : n < 0 ? `-${fmt(-n)}` : "0");
    return explainTag("historical:answerHistorical.DELIVER_HISTORICAL_4", {
      kind: "historical", question: hq, period: { from: `${E}-01`, to: `${L}-12` },
      meaning: { ...meaningBase, measures: [{ name: m.name, unit: m.unit }], period: { from: `${E}-01`, to: `${L}-12` }, groupings: [], statistic: "change" },
      delivered: { table: { columns: ["earlier", "later", "change", "pct_change"].map((k) => ({ binding: { kind: "statistic" as const, as: `x.${k}` }, header: k === "earlier" ? String(E) : k === "later" ? String(L) : k === "change" ? "Change" : "Percent change" })),
        rows: [[e, l, change, pct]] },
        text: lines(hq, changeSentence(agencySubject(hq.agencies[0].label, ori), m.words, fmt(e), fmt(l), String(E), String(L), signed(change), pct),
          ...(pct === null ? ["The percent change cannot be computed from a zero base."] : []), SRS_SOURCE) },
      read,
    });
  }

  // A change in a rate: the two years' published rates (a blank one computed from the count and population, as in a series),
  // the change in points per 100,000 and the percent change.
  // Only when the change is asked in words: "2022 vs 2025" of a rate stays the two years side by side, as before.
  if (hq.comparison?.change && hq.statistic === "rate") {
    if (several) return { kind: "historical-decline", explanation: "This isn't available: a change for more than one agency. Ask for one agency." };
    const [E, L] = [hq.comparison.earlier, hq.comparison.later];
    const ori = hq.agencies[0].ori;
    const two = execute(`SELECT year, ${m.col}_total, ${m.col}_capita, population FROM ${agencyCrimeSeries(build)} WHERE ori = ${q(ori)} AND year IN (${E}, ${L})`);
    const at = (y: number) => { const r = two.find((x) => Number(x[0]) === y); return r ? historicalRate(num(r[2]), num(r[1]), num(r[3])).rate : null; };
    const e = at(E), l = at(L);
    if (e === null || l === null) return { kind: "historical-decline", explanation: `Crime Index has no ${m.name} rate for ${where} in ${e === null ? E : L}: not available in this data, so there is no change to give.` };
    const change = Math.round((l - e) * 10) / 10, pct = e === 0 ? null : pct1(l - e, e);
    const signed = (n: number) => (n > 0 ? `+${fmtRate(n)}` : n < 0 ? `-${fmtRate(-n)}` : "0");
    return explainTag("historical:answerHistorical.DELIVER_HISTORICAL_5", {
      kind: "historical", question: hq, period: { from: `${E}-01`, to: `${L}-12` },
      meaning: { ...meaningBase, measures: [{ name: m.name, unit: m.unit }], period: { from: `${E}-01`, to: `${L}-12` }, groupings: [], statistic: "change", denominator: "the agency's population as published by Crime Index, per 100,000" },
      delivered: { table: { columns: ["earlier", "later", "change", "pct_change"].map((k) => ({ binding: { kind: "statistic" as const, as: `x.${k}` }, header: k === "earlier" ? `${E}, per 100,000` : k === "later" ? `${L}, per 100,000` : k === "change" ? "Change, per 100,000" : "Percent change" })),
        rows: [[e, l, change, pct]] },
        text: lines(hq, rateChangeSentence(agencySubject(hq.agencies[0].label, ori), m.name, fmtRate(e), fmtRate(l), String(E), String(L), signed(change), pct),
          ...(pct === null ? ["The percent change cannot be computed from a zero base."] : []), SRS_SOURCE) },
      read,
    });
  }

  const period = { from: `${covered[0]}-01`, to: `${covered[covered.length - 1]}-12` };
  const rateMeaning =hq.statistic === "rate" ? { denominator: "the agency's population as published by Crime Index, per 100,000" } : {};
  const notes = [...outsideLine, ...(hq.notes ?? [])];
  // Several agencies in one year: a row each, side by side (never combined: the file has no cohort to combine).
  if (several && !hq.byYear && covered.length === 1) {
    const y = covered[0];
    const columns: ResultTable["columns"] = [{ binding: { kind: "grouping", dimension: "geo.agency" }, header: "Agency" }, { binding: { kind: "statistic", as: "x" }, header }];
    const rows = hq.agencies.map((a) => [a.label, value(a.ori, y)]);
    const text = lines(hq, seriesTitle(String(y), hq.statistic === "rate" ? titleCase(`${m.name} rate`) : ucFirst(m.words), "Agency", where), ...notes, ...computedLine([y]), ...blankLine([y]), SRS_SOURCE);
    return explainTag("historical:answerHistorical.DELIVER_HISTORICAL_6", {
      kind: "historical", question: hq, period,
      meaning: { ...meaningBase, measures: [{ name: m.name, unit: m.unit }], period, groupings: ["agency"], statistic: hq.statistic === "rate" ? "rate" : "count", ...rateMeaning },
      delivered: { table: { columns, rows }, text },
      read,
    });
  }
  if (hq.byYear || covered.length > 1 || several) {
    // A series starts at its first year with a figure (coordinator 2026-11-02: "Memphis murders since 1930" has none for
    // 1930-31): the leading years with no figure for any agency are left out, and a note names the first year.
    const firstFigure = covered.findIndex((y) => hq.agencies.some((a) => value(a.ori, y) !== null));
    const kept = firstFigure > 0 ? covered.slice(firstFigure) : covered;
    // Only the years asked and left out are named, and the statistic asked (Codex period review 01.3).
    const what0 = hq.statistic === "rate" ? `${m.name} rate` : `${m.name} figure`;
    const startNote = firstFigure > 0 ? [`Crime Index has no ${what0}${firstFigure > 1 ? "s" : ""} for ${where} ${firstFigure > 1 ? `from ${covered[0]} to ${covered[firstFigure - 1]}` : `in ${covered[0]}`}, so the chart and table start in ${kept[0]}.`] : [];
    const period = { from: `${kept[0]}-01`, to: `${kept[kept.length - 1]}-12` };
    // Several agencies side by side, one column each (never combined: the file has no cohort to combine, design note 2).
    const columns: ResultTable["columns"] = [{ binding: { kind: "grouping", dimension: "time.year" }, header: "Year", ordered: true },
      ...hq.agencies.map((a, i) => ({ binding: { kind: "statistic" as const, as: several ? `x.${i}` : "x" }, header: several ? `${a.label}: ${header.toLowerCase()}` : header }))];
    const rows = kept.map((y) => [String(y), ...hq.agencies.map((a) => value(a.ori, y))]);
    const text = lines(hq, seriesTitle(kept[0] === kept[kept.length - 1] ? String(kept[0]) : `${kept[0]} to ${kept[kept.length - 1]}`, hq.statistic === "rate" ? titleCase(`${m.name} rate`) : ucFirst(m.words), "Year", where),
      ...startNote, ...notes, ...computedLine(kept), ...blankLine(kept), SRS_SOURCE);
    return explainTag("historical:answerHistorical.DELIVER_HISTORICAL_7", {
      kind: "historical", question: hq, period,
      meaning: { ...meaningBase, measures: [{ name: m.name, unit: m.unit }], period, groupings: ["year", ...(several ? ["agency"] : [])], statistic: hq.statistic === "rate" ? "rate" : "count", ...rateMeaning },
      delivered: { table: { columns, rows }, text },
      read,
    });
  }
  const y = covered[0], v = value(hq.agencies[0].ori, y);
  if (v === null) return { kind: "historical-decline", explanation: `Crime Index has no ${hq.statistic === "rate" ? `${m.name} rate` : m.words} for ${where} in ${y}: not available in this data.` };
  const who = agencySubject(hq.agencies[0].label, hq.agencies[0].ori);
  const text = lines(hq, hq.statistic === "rate" ? rateSentence(who, m.name, String(y), shown(v)) : countSentence(who, fmt(v), m.words, String(y)), ...notes, ...computedLine([y]), SRS_SOURCE);
  return explainTag("historical:answerHistorical.DELIVER_HISTORICAL_8", {
    kind: "historical", question: hq, period,
    meaning: { ...meaningBase, measures: [{ name: m.name, unit: m.unit }], period, groupings: [], statistic: hq.statistic === "rate" ? "rate" : "count", ...rateMeaning },
    delivered: { table: { columns: [{ binding: { kind: "statistic", as: "x" }, header }], rows: [[v]] }, text },
    read,
  });
}

/** One place of a mixed question, in the order asked: an agency (the Crime Index build) or a state or the nation (the historical file). */
export type BesidePlace = { agency: HistoricalAgency } | { geo: SrsPlace };
const besideName = (p: SrsPlace) => (p.kind === "national" ? "United States" : stateName(p.code));

/**
 * An agency beside its state or the nation (item 3, coordinator 2026-11-07: "a place beside its state or the nation"):
 * each place's own published figures side by side, one column each by year, or one row each for one year; never
 * combined, never one place's figures computed from another's. The agencies' are the build's (answerHistorical), the
 * states' and nation's the historical file's (answerSrsSeveral), both Crime Index. A count or a rate only, as for
 * several states; each rate is per 100,000 of that place's own population as Crime Index publishes it.
 */
export function answerBeside(hq: HistoricalQuestion, places: BesidePlace[], build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[hq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  const clearance = hq.statistic === "clearance_rate";
  const agencies = places.flatMap((p) => ("agency" in p ? [p.agency] : []));
  const geos = places.flatMap((p) => ("geo" in p ? [p.geo] : []));
  // Jeff 2026-12-06: an agency's clearance rate beside the national rate. The nation only: no state publishes a clearance
  // series here, and a change in a clearance rate is not computed.
  if (hq.comparison || (clearance && (!agencies.length || geos.length !== 1 || geos[0].kind !== "national")))
    return { kind: "historical-decline", explanation: `This isn't available: ${hq.comparison ? "a change" : "a clearance rate"} for an agency beside ${clearance && !hq.comparison ? "anything but the nation" : "a state or the nation"}. Ask for one place.` };
  // Each side by year, then joined: the series starts at the first year any place has a figure.
  const a = answerHistorical({ ...hq, agencies, byYear: true }, build, execute);
  if (a.kind !== "historical") return a;
  const g = clearance
    ? answerSrs({ measure: hq.measure, place: geos[0], from: hq.from, to: hq.to, byYear: true, statistic: "clearance_rate", comparison: null })
    : answerSrsSeveral({ measure: hq.measure, from: hq.from, to: hq.to, byYear: true, statistic: hq.statistic, comparison: null }, geos);
  if (g.kind !== "srs") return { kind: "historical-decline", explanation: g.explanation };
  const agencyYears = a.delivered.table.rows.map((r) => String(r[0]));
  const years = [...new Set([...agencyYears, ...g.delivered.table.rows.map((r) => String(r[0]))])].sort();
  const agencyAt = new Map(a.delivered.table.rows.map((r) => [String(r[0]), r.slice(1) as (number | null)[]]));
  const geoAt = new Map(g.delivered.table.rows.map((r) => [String(r[0]), r.slice(1) as (number | null)[]]));
  const value = (p: BesidePlace, y: string): number | null =>
    ("agency" in p ? agencyAt.get(y)?.[agencies.indexOf(p.agency)] : geoAt.get(y)?.[geos.indexOf(p.geo)]) ?? null;
  const names = places.map((p) => ("agency" in p ? p.agency.label : besideName(p.geo)));
  // In a sentence the nation is "the United States"; a column header and the chart say "United States".
  const said = places.map((p, i) => ("geo" in p && p.geo.kind === "national" ? "the United States" : names[i]));
  const joined = said.length > 2 ? `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}` : said.join(" and ");
  const where = `${joined[0].toUpperCase()}${joined.slice(1)}`;
  const rate = hq.statistic === "rate";
  const words = clearance ? `${m.words} cleared (%)` : `${m.words}${rate ? " per 100,000" : ""}`;
  const header = clearance ? `${ucFirst(m.words)} cleared (%)` : `${ucFirst(m.words)}${rate ? " per 100,000" : ""}`;
  // Years before an agency's first figure that a state or the nation has: the agency's own start and blank lines
  // (which describe its years only) give way to blank lines over the years shown.
  const earlier = years[0] !== agencyYears[0];
  const own = (t: string) => !earlier || !/^Crime Index has no .*(?:, shown blank\.|so the chart and table start in \d{4}\.)$/.test(t);
  const spans = (ys: number[]) => ys.reduce<[number, number][]>((out, y) => { const l = out[out.length - 1]; if (l && y === l[1] + 1) l[1] = y; else out.push([y, y]); return out; }, []);
  const spanWords = (sp: [number, number][]) => {
    const w = sp.map(([x, y]) => (x === y ? String(x) : `${x} to ${y}`));
    return sp.length === 1 && sp[0][0] !== sp[0][1] ? `from ${w[0]}` : `in ${w.length > 1 ? `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}` : w[0]}`;
  };
  const what = clearance ? `${m.name} clearance rate` : hq.statistic === "rate" ? `${m.name} rate` : `${m.name} figure`;
  const blanks = !earlier ? [] : agencies.flatMap((ag) => {
    const miss = years.filter((y) => value({ agency: ag }, y) === null).map(Number);
    return miss.length ? [`Crime Index has no ${what}${miss.length > 1 ? "s" : ""} for ${ag.label} ${spanWords(spans(miss))}, shown blank.`] : [];
  });
  // Every other line of both answers but their titles and sources, once each, in order: the agencies named, the years
  // outside either source, blanks and computed rates.
  const rest = [...a.delivered.text.slice(1).filter(own), ...blanks, ...g.delivered.text.slice(1)].filter((t, i, all) => t !== SRS_SOURCE && all.indexOf(t) === i);
  // The rates' common denominator; where Crime Index publishes no rate, its own line says the rate is computed
  // (Codex beside review 01.3: never "as published" over a computed rate).
  const rateNote = rate ? ["Each rate is per 100,000 of that place's own population."] : [];
  // Clearance: the percentage note, the parts not shown when the question also asked for them (Jeff 2026-12-06), and the
  // over-100% line only when a value shown exceeds 100 (a year's clearances can be for earlier years' offenses).
  const clearanceNotes = !clearance ? [] : [
    "Each figure is the percentage of that place's offenses cleared in the year.",
    ...(hq.unavailableParts ? ["State and regional clearance rates aren't available."] : []),
    ...(years.some((y) => places.some((p) => (value(p, y) ?? 0) > 100)) ? ["A clearance rate can exceed 100%, because the clearances counted in a year can be for offenses reported in earlier years."] : []),
  ];
  const period = { from: `${years[0]}-01`, to: `${years[years.length - 1]}-12` };
  const oneYear = !hq.byYear && years.length === 1;
  const columns: ResultTable["columns"] = oneYear
    ? [{ binding: { kind: "grouping", dimension: "geo.place" }, header: "Place" }, { binding: { kind: "statistic", as: "x" }, header }]
    : [{ binding: { kind: "grouping", dimension: "time.year" }, header: "Year", ordered: true },
      ...places.map((_, i) => ({ binding: { kind: "statistic" as const, as: `x.${i}` }, header: `${names[i]}: ${header.toLowerCase()}` }))];
  const rows = oneYear ? places.map((p, i) => [names[i], value(p, years[0])]) : years.map((y) => [y, ...places.map((p) => value(p, y))]);
  const titleWhere = where.replace(/^The United States/, "United States");
  const title = oneYear ? seriesTitle(String(years[0]), words, "Place", titleWhere) : seriesTitle(periodWords(period.from, period.to), words, "Year", titleWhere);
  const placeMeaning = (p: BesidePlace): Meaning["places"][number] => ("agency" in p ? placeOf(p.agency)
    : p.geo.kind === "national" ? { kind: "national", name: "United States" } : { kind: "state", name: stateName(p.geo.code), state: p.geo.code });
  return explainTag("historical:answerBeside.DELIVER_HISTORICAL", {
    kind: "historical", question: { ...hq, agencies, beside: geos, shown: names }, period,
    meaning: { source: "historical", places: places.map(placeMeaning), filters: [], measures: [{ name: clearance ? `${m.name} cleared` : m.name, unit: clearance ? "offense" : m.unit }], period,
      groupings: oneYear ? ["place"] : ["year", "place"], statistic: rate || clearance ? "rate" : "count",
      ...(clearance ? { denominator: `${m.words}, per 100` } : rate ? { denominator: "each place's population as published by Crime Index, per 100,000" } : {}) },
    delivered: { table: { columns, rows }, text: [title, ...rest, ...rateNote, ...clearanceNotes, SRS_SOURCE] },
    read: { ...a.read, table: "agency_crime + historical_crime_states_nation_1960-2025.csv" },
  });
}

/**
 * A state's city agencies ranked from Crime Index for one year (Jeff 2026-11-10, option A: "any year from 1930 to 2025,
 * counts and rates"): the build's agency rows of type city in the state, with a figure for the year, by count or by
 * rate per 100,000 (P75: the published rate, else the count per 100,000 of the published population), ties ordered by
 * name and every place tied at the cut shown (P17, as the NIBRS ranking, rankAgencies); cut at the limit (D05: 20). An
 * agency with no figure is left out and counted; before 1960 the reporting caveat is said (fewer agencies reported).
 */
export type HistoricalRankingQuestion = {
  measure: string; state: string; year: number; statistic: "count" | "rate"; direction: "top" | "bottom"; limit: number;
  /** P08: "large" cities, 250,000 residents or more by the year's published population. */
  minPopulation: number | null;
  /** The floor came from the question ("large", "all American cities", a number), so the title says it; a default floor is a note. */
  floorAsked?: boolean;
  /** The floor was a strict over N (minPopulation is N + 1): the title says Over N. */
  floorOver?: boolean;
  /** The limit is the 50-row cut that a floor in the question gives (not a number the reader asked for): the title and a note say Top 50 of N. */
  floorCapped?: boolean;
  /**
   * What is ranked (Jeff 2026-11-10, ranking decisions 1, 3 and 5): city agencies (Crime Index's geography type
   * "city", whatever the agency) in a state, or in the nation when `state` is "US"; every agency, city and county, when
   * "agencies" are asked; or the states, 1960 on, without DC.
   */
  entity?: "city" | "state" | "agency" | "county";
  /** A Census region (bad-declines plan item 8): its states, and its name for the answer; `state` is then "US". */
  region?: { name: string; states: string[] };
  /** More measures shown beside `measure` in one table, ranked by `measure` first (rankings group B, Jeff 2026-11-23). Cities, agencies and counties only. */
  more?: string[];
};
export function answerHistoricalRanking(rq: HistoricalRankingQuestion, build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[rq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  const states = rq.entity === "state", national = states || rq.state === "US", cities = !states && rq.entity !== "agency" && rq.entity !== "county";
  // Counties (Jeff 2026-11-10): the agencies Crime Index types county (sheriffs, county police) on their own coverage;
  // a consolidated sheriff counted as its city (CITY_AS) isn't a county too.
  const counties = rq.entity === "county";
  // States and the nation are published from 1960 (the archive's 1958-59 state rows are partial).
  const first = states ? Math.max(1960, build.firstYear) : build.firstYear;
  if (rq.year < first || rq.year > build.lastYear)
    return { kind: "historical-decline", explanation: `Historical ${states ? "state" : "city"} figures in the data cover ${first} through ${build.lastYear}, so ${rq.year} is outside them.` };
  if (!national && !/^[A-Z]{2}$/.test(rq.state)) return { kind: "historical-decline", explanation: "This isn't available: a ranking outside one state or the nation." };
  const rate = rq.statistic === "rate";
  const floorSql = rq.minPopulation && !states ? ` AND population >= ${Math.floor(rq.minPopulation)}` : "";
  const got = states
    ? execute(`SELECT state, name, population, ${m.col}_total, ${m.col}_capita, state FROM read_parquet(${q(`${build.root}/state_crime.parquet`)}) `
      + `WHERE year = ${rq.year} AND state <> 'DC' ORDER BY state`)
    : execute(`SELECT ori, ${cities ? cityNameSql() : "name"}, population, ${m.col}_total, ${m.col}_capita, state FROM ${agencyCrimeSeries(build)} `
      + `WHERE ${national ? (rq.region ? `state IN (${rq.region.states.map(q).join(", ")}) AND ` : "") : `state = ${q(rq.state)} AND `}${cities ? `${citySql()} AND ` : counties ? `type = 'county' AND ori NOT IN (${[...CITY_AS.drop, ...Object.keys(CITY_AS.asCity)].map(q).join(", ")}) AND ` : `ori NOT IN (${CITY_AS.drop.map(q).join(", ")}) AND `}year = ${rq.year}${floorSql} ORDER BY ori`);
  const entries = got.map((r) => {
    const total = num(r[3]), capita = num(r[4]), population = num(r[2]);
    const v = rate ? historicalRate(capita, total, population) : { rate: total, computed: false };
    // In the nation a city is named with its state ("Columbus, OH"), so places of one name stay apart.
    const name = national && !states ? `${String(r[1])}, ${String(r[5])}` : String(r[1]);
    return { ori: String(r[0]), name, state: national ? String(r[5]) : rq.state, population, value: v.rate, computed: v.computed, known: v.rate !== null };
  });
  const where = rq.region ? ucFirst(rq.region.name.replace(/^the /, "")) : national ? "United States" : stateName(rq.state);
  const floor = rq.minPopulation && !states ? (rq.floorOver ? ` with a population over ${fmt(rq.minPopulation - 1)}` : ` with a population of ${fmt(rq.minPopulation)} or more`) : "";
  const figure = rate ? `${m.name} rate` : `${m.name} figure`;
  const unit = states ? "states" : cities ? "city agencies" : counties ? "county agencies" : "agencies";
  if (!entries.length) return { kind: "historical-decline", explanation: `Crime Index has no ${unit}${floor} in ${where} for ${rq.year}.` };
  const { ranked, leftOut, tie } = rankAgencies(entries, rq.direction, rq.limit);
  if (!ranked.length) return { kind: "historical-decline", explanation: `Crime Index has no ${figure} for any ${states ? "state" : cities ? "city agency" : "agency"}${floor} in ${where} in ${rq.year}: not available in this data.` };
  const what = rate ? `${m.name} rates` : m.words;
  const most = rq.direction === "top" ? (rate ? "highest" : "most") : (rate ? "lowest" : "fewest");
  const andList = (xs: string[]) => (xs.length > 2 ? `${xs.slice(0, -1).join(", ")} and ${xs[xs.length - 1]}` : xs.join(" and "));
  // A title that reads back the question's datapoints (Jeff 2026-11-17: "2024 Murder Rate by State"), then plain notes, then the source line.
  const capped = !!rq.floorCapped && !states && entries.length > rq.limit;
  const unitPlural = states ? "states" : counties ? "county agencies" : cities || rq.region ? "cities" : "agencies";
  // Jeff 2026-11-24 (ranked table card): "Cities With the Most Murders, 2024", the place said only when it is a state or region.
  const inWhere = national && !rq.region ? "" : ` in ${titleCase(where)}`;
  const title = `${titleCase(`${unitPlural}${inWhere} with the ${most} ${what}`)}${rq.floorAsked && rq.minPopulation && !states ? `, Population ${rq.floorOver ? `Over ${fmt(rq.minPopulation - 1)}` : `${fmt(rq.minPopulation)} or More`}` : ""}${capped ? `, Top ${rq.limit} of ${fmt(entries.length)} Agencies` : ""}, ${titleTimeframe(String(rq.year))}`;
  const text = [title,
    `The ${ranked.length} ${unitPlural} with the ${most} ${rate ? "rates" : m.words} are shown.${capped ? " Asking for all of them shows every row." : ""}`,
    states ? "The 50 states are ranked; the District of Columbia is not a state, so it is left out."
      : cities ? "Cities are Crime Index's city agencies, whatever the agency."
        : counties ? "County agencies are sheriffs and county police (Crime Index's county type), each on its own coverage, mostly unincorporated areas; cities in the county are not included."
        : `Every agency, city and county, with a ${figure} is ranked.`];
  if (tie?.truncated) text.push(truncatedTieSentence(tie, rate));
  else if (tie) {
    const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : ["th", "st", "nd", "rd"][n % 10] ?? "th"}`;
    text.push(`${andList(tie.names)} tie for ${nth(tie.position)}, so ${tie.shown} agencies are shown.`);
  }
  // A count has no cut, so thousands of agencies with no figure is noise; only a few, named, are worth saying (Coordinator 2026-11-23).
  if (leftOut.length && (rate || leftOut.length <= 5)) {
    const names = leftOut.length <= 5 ? leftOut.map((a) => a.name).sort((x, y) => x.localeCompare(y)) : null;
    text.push(`${names ? andList(names) : `${fmt(leftOut.length)} ${unit}`} ${names && names.length === 1 ? "isn't" : "aren't"} ranked because Crime Index has no ${figure} for ${names && names.length === 1 ? "it" : "them"} in ${rq.year}.`);
  }
  // P17 orders ties by name; the sentence is said only when two ranked places actually tie.
  if (ranked.some((x, i) => i > 0 && x.value === ranked[i - 1].value)) text.push(states ? "Ties are ordered by name." : "Ties are ordered by agency name.");
  if (rate) {
    text.push(`Rates are per 100,000 of each ${states ? "state" : "agency"}'s population as published by Crime Index.`);
    const computed = ranked.filter((a) => a.computed).map((a) => a.name);
    if (computed.length) text.push(`Crime Index publishes no ${m.name} rate for ${andList(computed)} in ${rq.year}; ${computed.length > 1 ? "their rates are" : "its rate is"} the count per 100,000 of the published population.`);
  }
  if (rq.year < 1960) text.push("Data before 1960 may reflect incomplete or limited reporting: fewer agencies reported then, and only those that did are ranked.");
  text.push(SRS_SOURCE);
  const header = `${ucFirst(m.words)}${rate ? " per 100,000" : ""}`;
  const period = { from: `${rq.year}-01`, to: `${rq.year}-12` };
  // Rankings group B: a column for each further measure, for the same places, ranked by the first measure named.
  const extra = (rq.more ?? []).map((k) => ({ key: k, m: HISTORICAL_MEASURE[k] })).filter((e): e is { key: string; m: NonNullable<typeof e.m> } => Boolean(e.m));
  let tableColumns: ResultTable["columns"] = [{ binding: { kind: "grouping", dimension: states ? "geo.state" : "geo.agency" }, header: states ? "State" : "Agency" }, { binding: { kind: "statistic", as: "x" }, header }];
  let tableRows: (string | number | null)[][] = ranked.map((a) => [a.name, a.value]);
  if (extra.length && !states) {
    const more = execute(`SELECT ori, ${extra.map((e) => `${e.m.col}_total, ${e.m.col}_capita`).join(", ")}, population FROM read_parquet(${q(`${build.root}/agency_crime.parquet`)}) `
      + `WHERE year = ${rq.year} AND ori IN (${ranked.map((a) => q(a.ori)).join(", ")})`);
    const byOri = new Map(more.map((r) => [String(r[0]), r]));
    tableColumns = [...tableColumns, ...extra.map((e, i) => ({ binding: { kind: "statistic" as const, as: `x.${i + 1}` }, header: `${ucFirst(e.m.words)}${rate ? " per 100,000" : ""}` }))];
    tableRows = ranked.map((a) => {
      const r = byOri.get(a.ori);
      return [a.name, a.value, ...extra.map((_, i) => {
        if (!r) return null;
        const total = num(r[1 + 2 * i]), capita = num(r[2 + 2 * i]), population = num(r[1 + 2 * extra.length]);
        return rate ? historicalRate(capita, total, population).rate : total;
      })];
    });
    // A cell left empty is said: an agency with no row for the further crime, or a figure the rate can't be built from.
    const blanks = tableRows.filter((r) => r.slice(2).some((c) => c === null)).length;
    if (blanks) text.splice(2, 0, `${blanks === 1 ? "One agency has" : `${blanks} agencies have`} no figure for ${extra.length === 1 ? "that crime" : "one or more of the further crimes"} in ${rq.year}; ${blanks === 1 ? "its" : "their"} cell${blanks === 1 ? " is" : "s are"} left blank.`);
    const names = [m, ...extra.map((e) => e.m)].map((x) => x.name);
    text[0] = `${titleCase(`${unitPlural}${inWhere} with the ${most} ${andList(names.map((n) => `${n} ${rate ? "rate" : "count"}`))}`)}${rq.floorAsked && rq.minPopulation && !states ? `, Population ${rq.floorOver ? `Over ${fmt(rq.minPopulation - 1)}` : `${fmt(rq.minPopulation)} or More`}` : ""}${capped ? `, Top ${rq.limit} of ${fmt(entries.length)} Agencies` : ""}, ${titleTimeframe(String(rq.year))}`;
    text[1] = `The ${ranked.length} ${unitPlural} with the ${most} ${rate ? `${m.name} rates` : m.words} are shown, with ${andList(extra.map((e) => (rate ? `${e.m.name} rate` : e.m.words)))} beside it.`;
  }
  const agencies = ranked.map((a) => ({ ori: a.ori, label: a.name, name: a.name, state: a.state }));
  return explainTag("historical:answerHistoricalRanking.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: rq.measure, agencies, from: rq.year, to: rq.year, byYear: false, statistic: rq.statistic, comparison: null,
      ranking: { state: rq.state, direction: rq.direction, limit: rq.limit, minPopulation: rq.minPopulation } },
    meaning: { source: "historical", places: [national ? { kind: "national", name: "United States" } : { kind: "state", name: where, state: rq.state }],
      filters: [states ? "states (not the District of Columbia)" : unit, ...(floor ? [`population ${fmt(rq.minPopulation!)} or more`] : [])],
      measures: [m, ...(states ? [] : extra.map((e) => e.m))].map((x) => ({ name: x.name, unit: x.unit })), period, groupings: [states ? "state" : "agency"], statistic: "rank",
      rank: { by: rate ? `${m.name} rate` : m.words, direction: rq.direction, limit: rq.limit },
      ...(rate ? { denominator: `the ${states ? "state" : "agency"}'s population as published by Crime Index, per 100,000` } : {}) },
    delivered: { table: { columns: tableColumns, rows: tableRows }, text },
    read: { table: "agency_crime", column: `${m.col}_${rate ? "capita" : "total"}`, release: build.release },
  });
}

/**
 * Every state's figure for each year of a span (Jeff 2026-11-16, "by state" with the years named): one long table State |
 * Year | figure for the 50 states (not the District of Columbia) from 1960 (the archive's 1958-59 state rows are partial),
 * ordered by state and year. A table only: with this many rows a chart would say nothing (chartOptionsOf).
 */
export type HistoricalStatesByYearQuestion = { measure: string; statistic: "count" | "rate"; from: number; to: number };
export function answerHistoricalStatesByYear(rq: HistoricalStatesByYearQuestion, build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[rq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  const first = Math.max(1960, build.firstYear);
  const from = Math.max(rq.from, first), to = Math.min(rq.to, build.lastYear);
  if (from > to) return { kind: "historical-decline", explanation: `Historical state figures in the data cover ${first} through ${build.lastYear}, so ${rq.from === rq.to ? rq.from : `${rq.from} to ${rq.to}`} is outside them.` };
  const rate = rq.statistic === "rate";
  const got = execute(`SELECT name, year, population, ${m.col}_total, ${m.col}_capita FROM read_parquet(${q(`${build.root}/state_crime.parquet`)}) `
    + `WHERE year BETWEEN ${from} AND ${to} AND state <> 'DC' ORDER BY name, year`);
  const rows = got.map((r) => [String(r[0]), String(r[1]), rate ? historicalRate(num(r[4]), num(r[3]), num(r[2])).rate : num(r[3])] as [string, string, number | null]);
  if (!rows.length || rows.every((r) => r[2] === null)) return { kind: "historical-decline", explanation: `Crime Index has no ${rate ? `${m.name} rate` : `${m.name} figure`} for any state from ${from} to ${to}: not available in this data.` };
  const what = rate ? `${m.name} rates per 100,000` : m.words;
  const text = [`${from} to ${to} ${titleCase(rate ? `${m.name} rate` : m.words)} by State and Year`,
    "Every state with a figure in Crime Index for the year (the District of Columbia is not a state), ordered by state and year."];
  if (rq.from < first) text.push(`State figures in the data start in ${first}.`);
  if (rate) text.push("Rates are per 100,000 of each state's population as published by Crime Index.");
  text.push(SRS_SOURCE);
  const period = { from: `${from}-01`, to: `${to}-12` };
  const header = `${ucFirst(m.words)}${rate ? " per 100,000" : ""}`;
  return explainTag("historical:answerHistoricalStatesByYear.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: rq.measure, agencies: [], from, to, byYear: true, statistic: rq.statistic, comparison: null },
    meaning: { source: "historical", places: [{ kind: "national", name: "United States" }], filters: ["states (not the District of Columbia)"],
      measures: [{ name: m.name, unit: m.unit }], period, groupings: ["state", "year"], statistic: rate ? "rate" : "count",
      ...(rate ? { denominator: "the state's population as published by Crime Index, per 100,000" } : {}) },
    delivered: { table: { columns: [{ binding: { kind: "grouping", dimension: "geo.state" }, header: "State" }, { binding: { kind: "grouping", dimension: "time.year" }, header: "Year" },
      { binding: { kind: "statistic", as: "x" }, header }], rows }, text },
    read: { table: "state_crime", column: `${m.col}_${rate ? "capita" : "total"}`, release: build.release },
  });
}

/**
 * "The N largest cities" (Jeff 2026-11-10, ranking decisions 1 and 2): the N city agencies (Crime Index's geography type
 * "city") with the most residents as published for the last year asked, in a state or the nation, and their figure for
 * each year asked. Ties at the cut by population are ordered by name. A city with no figure for a year shows a blank.
 */
export type HistoricalSetQuestion = { measure: string; state: string; from: number; to: number; statistic: "count" | "rate"; n: number };
export function answerHistoricalSet(sq: HistoricalSetQuestion, build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[sq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  if (sq.from < build.firstYear || sq.to > build.lastYear)
    return { kind: "historical-decline", explanation: `Historical city figures in the data cover ${build.firstYear} through ${build.lastYear}, so ${sq.from === sq.to ? sq.from : `${sq.from} through ${sq.to}`} is outside them.` };
  const national = sq.state === "US";
  const file = q(`${build.root}/agency_crime.parquet`);
  const inState = national ? "" : `state = ${q(sq.state)} AND `;
  // Every city tied with the Nth by population is in the set too (P17; Codex rankings review 01.4).
  const base = `SELECT ori, ${cityNameSql()} AS name, state, population FROM read_parquet(${file}) WHERE ${inState}${citySql()} AND year = ${sq.to} AND population IS NOT NULL`;
  const set = execute(`WITH c AS (${base}), cut AS (SELECT population FROM c ORDER BY population DESC LIMIT 1 OFFSET ${Math.floor(sq.n) - 1}) `
    + `SELECT * FROM c WHERE population >= coalesce((SELECT population FROM cut), 0) ORDER BY population DESC, name`);
  const where = national ? "the United States" : stateName(sq.state);
  if (!set.length) return { kind: "historical-decline", explanation: `Crime Index has no city populations in ${where} for ${sq.to}.` };
  const oris = set.map((r) => String(r[0]));
  const got = execute(`SELECT ori, year, ${m.col}_total, ${m.col}_capita, population FROM read_parquet(${file}) WHERE ori IN (${oris.map(q).join(", ")}) `
    + `AND year BETWEEN ${sq.from} AND ${sq.to} ORDER BY ori, year`);
  const rate = sq.statistic === "rate";
  const byKey = new Map(got.map((r) => [`${String(r[0])}:${Number(r[1])}`, r]));
  const label = (r: unknown[]) => (national ? `${String(r[1])}, ${String(r[2])}` : String(r[1]));
  const years = Array.from({ length: sq.to - sq.from + 1 }, (_, i) => sq.from + i);
  let computed = 0;
  const rows: (string | number | null)[][] = [];
  for (const c of set) for (const y of years) {
    const r = byKey.get(`${String(c[0])}:${y}`);
    let v: number | null = null;
    if (r) {
      if (rate) { const x = historicalRate(num(r[3]), num(r[2]), num(r[4])); v = x.rate; if (x.computed) computed++; } else v = num(r[2]);
    }
    rows.push(years.length > 1 ? [label(c), String(y), v] : [label(c), v]);
  }
  const what = rate ? `${m.name} rate per 100,000` : m.words;
  const span = sq.from === sq.to ? `${sq.from}` : `${sq.from} through ${sq.to}`;
  const text = [`The ${set.length} largest cities in ${where} by population (${sq.to}): ${what}, ${span}.`,
    // Every city with the Nth city's population, wherever the tie starts (Codex rankings review 02.1).
    ...(set.length > sq.n ? [`${set.filter((r) => num(r[3]) === num(set[sq.n - 1][3])).length} cities tie at the ${ordinal(sq.n)} largest population, so ${set.length} are shown.`] : []),
    `The cities are Crime Index's city agencies with the largest populations as published for ${sq.to}, largest first; "city" is the geography, whatever the agency.`];
  const blanks = rows.filter((r) => r[r.length - 1] === null).length;
  if (blanks) text.splice(2, 0, `A blank means Crime Index has no ${m.name} ${rate ? "rate" : "figure"} for that city that year.`);
  if (rate) {
    text.push("Rates are per 100,000 of each agency's population as published by Crime Index.");
    if (computed) text.push(`Where Crime Index publishes no ${m.name} rate, the rate is the count per 100,000 of the published population.`);
  }
  if (sq.from < 1960) text.push("Data before 1960 may reflect incomplete or limited reporting.");
  text.push(SRS_SOURCE);
  const header = `${ucFirst(m.words)}${rate ? " per 100,000" : ""}`;
  const period = { from: `${sq.from}-01`, to: `${sq.to}-12` };
  const columns = [{ binding: { kind: "grouping" as const, dimension: "geo.agency" }, header: "City" },
    ...(years.length > 1 ? [{ binding: { kind: "grouping" as const, dimension: "time.year" }, header: "Year" }] : []),
    { binding: { kind: "statistic" as const, as: "x" }, header }];
  const agencies = set.map((c) => ({ ori: String(c[0]), label: label(c), name: String(c[1]), state: String(c[2]) }));
  return explainTag("historical:answerHistoricalSet.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: sq.measure, agencies, from: sq.from, to: sq.to, byYear: years.length > 1, statistic: sq.statistic, comparison: null },
    meaning: { source: "historical", places: [national ? { kind: "national", name: "United States" } : { kind: "state", name: where, state: sq.state }],
      filters: [`the ${set.length} largest city agencies by population (${sq.to})`], measures: [{ name: m.name, unit: m.unit }], period,
      groupings: ["agency", ...(years.length > 1 ? ["year"] : [])], statistic: rate ? "rate" : "count",
      ...(rate ? { denominator: "the agency's population as published by Crime Index, per 100,000" } : {}) },
    delivered: { table: { columns, rows }, text },
    read: { table: "agency_crime", column: `${m.col}_${rate ? "capita" : "total"}`, release: build.release },
  });
}

function ordinal(n: number): string {
  return `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
}

/**
 * A Census region's yearly total from Crime Index (bad-declines plan item 8): the sum of its states' published totals,
 * a year counted only when every one of its states has a figure (Jeff 2026-11-10: complete data only); a rate is the
 * sum per 100,000 of the states' summed population. The District of Columbia isn't in the state totals: said for the South.
 */
export type HistoricalRegionQuestion = { measure: string; region: { name: string; states: string[] }; from: number; to: number; statistic: "count" | "rate"; byYear: boolean };
export function answerHistoricalRegion(hq: HistoricalRegionQuestion, build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[hq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  const first = Math.max(1960, build.firstYear);
  if (hq.from < first || hq.to > build.lastYear)
    return { kind: "historical-decline", explanation: `Historical state figures in the data cover ${first} through ${build.lastYear}, so ${hq.from === hq.to ? hq.from : `${hq.from} through ${hq.to}`} is outside them.` };
  const states = hq.region.states.filter((s) => s !== "DC");
  const got = execute(`SELECT year, sum(${m.col}_total), sum(population), count(${m.col}_total), count(*), count(population) FROM read_parquet(${q(`${build.root}/state_crime.parquet`)}) `
    + `WHERE state IN (${states.map(q).join(", ")}) AND year BETWEEN ${hq.from} AND ${hq.to} GROUP BY year ORDER BY year`);
  const byYear = new Map(got.map((r) => [Number(r[0]), r]));
  const years = Array.from({ length: hq.to - hq.from + 1 }, (_, i) => hq.from + i);
  const rate = hq.statistic === "rate";
  const value = (y: number): number | null => {
    const r = byYear.get(y);
    // Every state of the region with a figure, or the year is blank.
    if (!r || Number(r[3]) !== states.length) return null;
    const total = num(r[1]), pop = num(r[2]);
    if (total === null) return null;
    // A rate needs every state's population (Codex rankings-B review 01.4).
    return rate ? (pop && pop > 0 && Number(r[5]) === states.length ? Math.round((total * 1e6) / pop) / 10 : null) : total;
  };
  const name = ucFirst(hq.region.name.replace(/^the /, ""));
  const what = rate ? `${m.words} per 100,000` : m.words;
  const span = hq.from === hq.to ? `${hq.from}` : `${hq.from} through ${hq.to}`;
  let rows: (string | number | null)[][];
  if (hq.byYear || hq.from !== hq.to) rows = years.map((y) => [String(y), value(y)]);
  else rows = [[value(hq.from)]];
  const text = [hq.byYear || hq.from !== hq.to ? `${titleCase(rate ? `${m.name} rate` : m.words)} by Year, ${name}` : `${name} had ${what} ${span}.`,
    `The region's states summed from Crime Index's state totals${rate ? "; the rate is per 100,000 of their summed population" : ""}.`];
  if (hq.region.states.includes("DC")) text.push("The District of Columbia isn't in the state totals, so it isn't included.");
  if (rows.some((r) => r[r.length - 1] === null)) text.push("A blank year is one in which a state of the region has no figure.");
  text.push(SRS_SOURCE);
  const period = { from: `${hq.from}-01`, to: `${hq.to}-12` };
  const header = `${ucFirst(m.words)}${rate ? " per 100,000" : ""}`;
  const columns = [...(rows[0].length > 1 ? [{ binding: { kind: "grouping" as const, dimension: "time.year" }, header: "Year" }] : []), { binding: { kind: "statistic" as const, as: "x" }, header }];
  return explainTag("historical:answerHistoricalRegion.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: hq.measure, agencies: [], from: hq.from, to: hq.to, byYear: rows[0].length > 1, statistic: hq.statistic, comparison: null },
    meaning: { source: "historical", places: [{ kind: "national", name }], filters: [`the states of ${hq.region.name}`], measures: [{ name: m.name, unit: m.unit }], period,
      groupings: rows[0].length > 1 ? ["year"] : [], statistic: rate ? "rate" : "count",
      ...(rate ? { denominator: "the states' summed populations as published by Crime Index, per 100,000" } : {}) },
    delivered: { table: { columns, rows }, text },
    read: { table: "state_crime", column: `${m.col}_total`, release: build.release },
  });
}

/**
 * P70 (decided 2026-10-30; Jeff 2026-11-10: membership from the FBI's agency records, 2017 on): a county-wide figure is
 * the sum of every agency whose primary county is the county, from Crime Index, labelled as a sum of reporting agencies,
 * listing them and giving the share of the members' residents they cover; agencies with no figure are never estimated.
 * Membership: the NIBRS batch header's primary county (FIPS, ordinal 1) of the year, in the county agency's state.
 */
export type CountywideQuestion = { measure: string; countyOri: string; countyName: string; state: string; from: number; to: number; statistic: "count" | "rate"; byYear: boolean; canonicalRoot: string };
export const COUNTYWIDE_FIRST_YEAR = 2017;
export function answerCountywide(cq: CountywideQuestion, build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[cq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  if (cq.from < COUNTYWIDE_FIRST_YEAR || cq.to > build.lastYear)
    return { kind: "historical-decline", explanation: `County-wide sums cover ${COUNTYWIDE_FIRST_YEAR} through ${build.lastYear} (which agencies are in a county comes from the FBI's agency records, ${COUNTYWIDE_FIRST_YEAR} on).` };
  const c = cq.canonicalRoot;
  const got = execute(`WITH f AS (SELECT data_year, ori, fips_county FROM read_parquet(${q(`${c}/agency_fips_county/**/*.parquet`)}, hive_partitioning = 1) WHERE ordinal = 1), `
    + `s AS (SELECT DISTINCT data_year, ori, state_abbr FROM read_parquet(${q(`${c}/agency_year/**/*.parquet`)}, hive_partitioning = 1)), `
    + `k AS (SELECT data_year, fips_county FROM f WHERE ori = ${q(cq.countyOri)}), `
    + `mem AS (SELECT f.data_year AS y, f.ori FROM f JOIN k USING (data_year, fips_county) JOIN s ON s.data_year = f.data_year AND s.ori = f.ori `
    + `WHERE s.state_abbr IN (${headerStates(cq.state).map(q).join(", ")}) AND f.data_year BETWEEN ${cq.from} AND ${cq.to}) `
    + `SELECT mem.y, mem.ori, a.name, a.population, a.${m.col}_total FROM mem LEFT JOIN read_parquet(${q(`${build.root}/agency_crime.parquet`)}) a ON a.ori = mem.ori AND a.year = mem.y ORDER BY mem.y, a.name`);
  const years = Array.from({ length: cq.to - cq.from + 1 }, (_, i) => cq.from + i);
  const rate = cq.statistic === "rate";
  // A rate needs every reporting member's population (Codex rankings-B review 01.4): one missing, no rate that year.
  const members = new Map<string, { ori: string; label: string; state: string; years: number[] }>();
  type Y = { total: number | null; pop: number; popAll: number; reporting: string[]; missing: string[]; members: number; popMissing: boolean };
  const per = new Map<number, Y>();
  for (const y of years) per.set(y, { total: null, pop: 0, popAll: 0, reporting: [], missing: [], members: 0, popMissing: false });
  for (const r of got) {
    const y = per.get(Number(r[0]));
    if (!y) continue;
    y.members++;
    const ori = String(r[1]);
    const mem = members.get(ori) ?? { ori, label: String(r[2] ?? ori), state: cq.state, years: [] };
    mem.years.push(Number(r[0])); members.set(ori, mem);
    const pop = num(r[3]), total = num(r[4]);
    if (pop !== null) y.popAll += pop;
    if (total !== null) { y.total = (y.total ?? 0) + total; if (pop !== null) y.pop += pop; else y.popMissing = true; y.reporting.push(String(r[2] ?? r[1])); }
    else y.missing.push(String(r[2] ?? r[1]));
  }
  if (![...per.values()].some((y) => y.members)) return { kind: "historical-decline", explanation: `The FBI's agency records have no agencies in ${cq.countyName} for ${cq.from === cq.to ? cq.from : `${cq.from} through ${cq.to}`}.` };
  const value = (y: Y) => (y.total === null ? null : rate ? (y.pop > 0 && !y.popMissing ? Math.round((y.total * 1e6) / y.pop) / 10 : null) : y.total);
  const multi = cq.byYear || cq.from !== cq.to;
  const rows: (string | number | null)[][] = multi ? years.map((y) => [String(y), value(per.get(y)!)]) : [[value(per.get(cq.from)!)]];
  const where = `${cq.countyName}, ${stateName(cq.state)}`;
  const what = rate ? `${m.words} per 100,000` : m.words;
  const span = cq.from === cq.to ? `${cq.from}` : `${cq.from} through ${cq.to}`;
  const text = [`${where}, county-wide: ${what}${multi ? " by year" : ""}, ${span}.`,
    `The sum of every agency in the county that reported to Crime Index (the county's agency and the cities and other agencies whose primary county it is, by the FBI's agency records, ${COUNTYWIDE_FIRST_YEAR} on). Agencies with no figure are not estimated.`];
  if (!multi) {
    const y = per.get(cq.from)!;
    const share = y.popAll > 0 ? Math.round((y.pop * 1000) / y.popAll) / 10 : null;
    text.push(`${y.reporting.length} of ${y.members} agencies in the county reported${share !== null ? `, covering ${share}% of the people in the agencies' areas with a population` : ""}: ${y.reporting.join(", ")}.`);
    if (y.missing.length) text.push(`No figure: ${y.missing.join(", ")}.`);
  } else {
    // Each year's reporting agencies and share (Codex rankings-B review 01.7).
    for (const yr of years) {
      const y = per.get(yr)!;
      const share = y.popAll > 0 ? Math.round((y.pop * 1000) / y.popAll) / 10 : null;
      text.push(`${yr}: ${y.reporting.length} of ${y.members} agencies reported${share !== null ? `, covering ${share}% of the people in the agencies' areas with a population` : ""}${y.reporting.length ? `: ${y.reporting.join(", ")}` : ""}${y.missing.length ? `; no figure: ${y.missing.join(", ")}` : ""}.`);
    }
  }
  if (rate && [...per.values()].some((y) => y.total !== null && y.popMissing)) text.push("A year with a reporting agency whose population isn't published has no rate.");
  if (rate) text.push("The rate is per 100,000 of the reporting agencies' summed population.");
  text.push(SRS_SOURCE);
  const period = { from: `${cq.from}-01`, to: `${cq.to}-12` };
  const header = `${ucFirst(m.words)}${rate ? " per 100,000" : ""}`;
  const columns = [...(multi ? [{ binding: { kind: "grouping" as const, dimension: "time.year" }, header: "Year" }] : []), { binding: { kind: "statistic" as const, as: "x" }, header }];
  return explainTag("historical:answerCountywide.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: cq.measure, agencies: [], from: cq.from, to: cq.to, byYear: multi, statistic: cq.statistic, comparison: null, countywide: { members: [...members.values()] } },
    meaning: { source: "historical", places: [{ kind: "county", name: where, state: cq.state }], filters: ["every reporting agency in the county (P70)"], measures: [{ name: m.name, unit: m.unit }], period,
      groupings: multi ? ["year"] : [], statistic: rate ? "rate" : "count", ...(rate ? { denominator: "the reporting agencies' summed populations, per 100,000" } : {}) } as unknown as HistoricalAnswer["meaning"],
    delivered: { table: { columns, rows }, text },
    read: { table: "agency_crime + agency_fips_county", column: `${m.col}_total`, release: build.release },
  });
}

/**
 * "Where does Durham rank in murder rate in 2024?" (Jeff 2026-11-10, ranking decision 4): the city's place among the
 * cities of its state (a rate: 100,000+ by default, the city always in) or among U.S. cities of its size (the FBI's
 * population groups: 250,000+, 100,000-249,999, 50,000-99,999, 25,000-49,999, 10,000-24,999, under 10,000), complete
 * data only; its place out of how many, and the two above and below it.
 */
export const SIZE_GROUPS: [number, number | null, string][] = [[250000, null, "250,000 or more"], [100000, 250000, "100,000 to 249,999"], [50000, 100000, "50,000 to 99,999"],
  [25000, 50000, "25,000 to 49,999"], [10000, 25000, "10,000 to 24,999"], [0, 10000, "under 10,000"]];
export type PositionQuestion = { measure: string; ori: string; label: string; state: string; year: number; statistic: "count" | "rate"; scope: "state" | "size" };
export function answerHistoricalPosition(pq: PositionQuestion, build: HistoricalBuild, execute: (sql: string) => unknown[][]): HistoricalAnswer | HistoricalDecline {
  const m = HISTORICAL_MEASURE[pq.measure];
  if (!m) return { kind: "historical-decline", explanation: "Historical has violent and property crime and the seven Part I offenses only." };
  if (pq.year < build.firstYear || pq.year > build.lastYear)
    return { kind: "historical-decline", explanation: `Historical city figures in the data cover ${build.firstYear} through ${build.lastYear}, so ${pq.year} is outside them.` };
  const file = q(`${build.root}/agency_crime.parquet`);
  const self = execute(`SELECT population FROM read_parquet(${file}) WHERE ori = ${q(pq.ori)} AND year = ${pq.year}`);
  const pop = num(self[0]?.[0]);
  const rate = pq.statistic === "rate";
  let within: string, said: string;
  if (pq.scope === "size") {
    if (pop === null) return { kind: "historical-decline", explanation: `Crime Index has no population for ${pq.label} in ${pq.year}, so its size group isn't known.` };
    const g = SIZE_GROUPS.find(([lo, hi]) => pop >= lo && (hi === null || pop < hi))!;
    within = `population >= ${g[0]}${g[1] !== null ? ` AND population < ${g[1]}` : ""}`;
    said = `U.S. cities of ${g[2]} (the FBI's population group ${pq.label} is in)`;
  } else {
    within = `state = ${q(pq.state)}${rate ? ` AND (population >= 100000 OR ori = ${q(pq.ori)})` : ""}`;
    said = `${stateName(pq.state)} cities${rate ? " of 100,000 or more (and the city asked about)" : ""}`;
  }
  const got = execute(`SELECT ori, ${cityNameSql()}, population, ${m.col}_total, ${m.col}_capita, state FROM read_parquet(${file}) `
    + `WHERE ${citySql()} AND year = ${pq.year} AND ${within} ORDER BY ori`);
  const entries = got.map((r) => {
    const total = num(r[3]), capita = num(r[4]), population = num(r[2]);
    const v = rate ? historicalRate(capita, total, population) : { rate: total, computed: false };
    const name = pq.scope === "size" ? `${String(r[1])}, ${String(r[5])}` : String(r[1]);
    return { ori: String(r[0]), name, value: v.rate, known: v.rate !== null };
  });
  const { ranked } = rankAgencies(entries, "top", null);
  const at = ranked.findIndex((e) => e.ori === pq.ori);
  if (at < 0) return { kind: "historical-decline", explanation: `Crime Index has no ${m.name} ${rate ? "rate" : "figure"} for ${pq.label} in ${pq.year}, so it can't be ranked.` };
  // Places: equal values share the higher place (ties ordered by name, P17).
  const place = (i: number) => ranked.findIndex((e) => e.value === ranked[i].value) + 1;
  const near = ranked.map((e, i) => ({ e, i })).filter(({ i }) => Math.abs(i - at) <= 2);
  const nth = (n: number) => `${n}${n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th")}`;
  const what = rate ? `${m.name} rate` : m.words;
  // A title that reads back the question's datapoints (Jeff 2026-11-17), then plain notes, then the source line.
  const text = [`Where ${pq.label.split(",")[0]} Ranks on ${pq.year} ${titleCase(`${m.name} ${rate ? "rate" : "count"}`)} Among ${pq.scope === "size" ? "U.S. Cities" : `${stateName(pq.state)} Cities`}`,
    `${pq.label} ranks ${nth(place(at))} of ${ranked.length} ${said} by ${what} in ${pq.year}; 1st is the highest.`,
    "It is shown with the two cities above and the two below; ties share a place and are ordered by name."];
  if (rate) text.push("Rates are per 100,000 of each agency's population as published by Crime Index.");
  text.push(SRS_SOURCE);
  const header = `${ucFirst(m.words)}${rate ? " per 100,000" : ""}`;
  const period = { from: `${pq.year}-01`, to: `${pq.year}-12` };
  return explainTag("historical:answerHistoricalPosition.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: pq.measure, agencies: [], from: pq.year, to: pq.year, byYear: false, statistic: pq.statistic, comparison: null },
    meaning: { source: "historical", places: [pq.scope === "size" ? { kind: "national", name: "United States" } : { kind: "state", name: stateName(pq.state), state: pq.state }],
      filters: [said], measures: [{ name: m.name, unit: m.unit }], period, groupings: ["agency"], statistic: "rank",
      rank: { by: what, direction: "top", limit: null } } as unknown as HistoricalAnswer["meaning"],
    delivered: { table: { columns: [{ binding: { kind: "statistic", as: "place" }, header: "Place" }, { binding: { kind: "grouping", dimension: "geo.agency" }, header: "City" },
      { binding: { kind: "statistic", as: "x" }, header }], rows: near.map(({ e, i }) => [place(i), e.name, e.value]) } as unknown as ResultTable, text },
    read: { table: "agency_crime", column: `${m.col}_${rate ? "capita" : "total"}`, release: build.release },
  });
}
