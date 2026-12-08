/**
 * Population on its own (item 11, bad-decline audit 2026-11-06): an agency's, a state's or the nation's population for
 * a year or by year, several places side by side, never summed or estimated. As Crime Index publishes it: an agency's
 * from the build's agency_crime table (the population the agency covers), a state's and the nation's from the
 * historical file. A missing figure is blank and named, never zero.
 */
import type { Meaning } from "../answer-eval/case";
import type { ResultTable } from "../nibrs-plan/result";
import { fmt, periodWords, SRS_SOURCE } from "./deliver";
import { agencyCrimeSeries, cityNameSql, citySql, type HistoricalAgency, type HistoricalAnswer, type HistoricalBuild, type HistoricalDecline } from "./historical";
import { stateName } from "./places";
import { agencySubject, seriesTitle } from "./headline";
import { carriedPopulation } from "./population-carry";
import { srsPopulation, SRS_YEARS, type SrsPlace } from "./srs";
import { explainTag } from "./explain";

/** One place, in the order asked: an agency (the Crime Index build) or a state or the nation (the historical file). */
export type PopulationPlace = { agency: HistoricalAgency } | { geo: SrsPlace };

const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const range = (a: number, b: number) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
const spans = (ys: number[]) => ys.reduce<[number, number][]>((out, y) => { const l = out[out.length - 1]; if (l && y === l[1] + 1) l[1] = y; else out.push([y, y]); return out; }, []);
const spanWords = (sp: [number, number][]) => {
  const w = sp.map(([x, y]) => (x === y ? String(x) : `${x} to ${y}`));
  return sp.length === 1 && sp[0][0] !== sp[0][1] ? `from ${w[0]}` : `in ${w.length > 1 ? `${w.slice(0, -1).join(", ")} and ${w[w.length - 1]}` : w[0]}`;
};

export function answerPopulation(places: PopulationPlace[], from: number, to: number, byYear: boolean, build: HistoricalBuild,
  execute: (sql: string) => unknown[][], extra: { agencyLine?: string; notes?: string[] } = {}): HistoricalAnswer | HistoricalDecline {
  const agencies = places.flatMap((p) => ("agency" in p ? [p.agency] : []));
  const geos = places.flatMap((p) => ("geo" in p ? [p.geo] : []));
  // The years either source holds, the rest named; none held: declined, the range named.
  const first = Math.min(...(agencies.length ? [build.firstYear] : []), ...(geos.length ? [SRS_YEARS.first] : []));
  const last = Math.max(...(agencies.length ? [build.lastYear] : []), ...(geos.length ? [SRS_YEARS.last] : []));
  // The year after the latest completed one is answered with that year's population (population-carry.ts).
  const reach = last + 1;
  const wanted = range(from, to), covered = wanted.filter((y) => y >= first && y <= reach), outside = wanted.filter((y) => !covered.includes(y));
  const yearsWords = (a: number, b: number) => (a === b ? String(a) : `${a} through ${b}`);
  // A carried year in the table is covered too: the text never says "through 2025" beside a 2026 row.
  const span = `Population figures in the data cover ${first} through ${covered.some((y) => y > last) ? reach : last}`;
  if (!covered.length) return { kind: "historical-decline", explanation: `${span}, so ${yearsWords(from, to)} ${from === to ? "is" : "are"} outside them.` };
  const got = agencies.length ? execute(`SELECT ori, year, population FROM read_parquet(${q(`${build.root}/agency_crime.parquet`)}) `
    + `WHERE ori IN (${agencies.map((a) => q(a.ori)).join(", ")}) AND year BETWEEN ${Math.min(covered[0], build.lastYear)} AND ${covered[covered.length - 1]} ORDER BY ori, year`) : [];
  const pop = new Map(got.map((r) => [`${r[0]}|${r[1]}`, r[2] === null || r[2] === undefined ? null : Number(r[2])]));
  const value = (p: PopulationPlace, y: number): number | null => ("agency" in p
    ? carriedPopulation((x) => pop.get(`${p.agency.ori}|${x}`) ?? null, y, build.lastYear) : srsPopulation(p.geo, y));
  // A series starts at its first year with a figure for any place, as a crime series does.
  const firstFigure = covered.findIndex((y) => places.some((p) => value(p, y) !== null));
  if (firstFigure < 0) return { kind: "historical-decline", explanation: `Crime Index has no population for ${places.length > 1 ? "these places" : nameOf(places[0])} in ${yearsWords(covered[0], covered[covered.length - 1])}: not available in this data.` };
  const years = covered.slice(firstFigure);
  const names = places.map(nameOf);
  const said = places.map((p, i) => ("geo" in p && p.geo.kind === "national" ? "the United States" : names[i]));
  const joined = said.length > 2 ? `${said.slice(0, -1).join(", ")} and ${said[said.length - 1]}` : said.join(" and ");
  const where = `${joined[0].toUpperCase()}${joined.slice(1)}`;
  const blanks = places.flatMap((p, i) => {
    const miss = years.filter((y) => value(p, y) === null);
    return miss.length ? [`Crime Index has no population for ${names[i]} ${spanWords(spans(miss))}, shown blank.`] : [];
  });
  const lead = firstFigure > 0 ? [`Crime Index has no population for ${places.length > 1 ? "these places" : names[0]} ${spanWords(spans(covered.slice(0, firstFigure)))}, so the table starts in ${years[0]}.`] : [];
  const outsideLine = outside.length ? [`${span}; ${yearsWords(outside[0], outside[outside.length - 1])} ${outside.length > 1 ? "are" : "is"} outside them.`] : [];
  const agencyNote = agencies.length ? ["An agency's population is the population it covers, as Crime Index publishes it."] : [];
  const notes = [...(extra.agencyLine ? [extra.agencyLine] : []), ...lead, ...outsideLine, ...(extra.notes ?? []), ...blanks, ...agencyNote];
  const period = { from: `${years[0]}-01`, to: `${years[years.length - 1]}-12` };
  const several = places.length > 1;
  let columns: ResultTable["columns"], rows: (string | number | null)[][], title: string;
  if (!byYear && years.length === 1) {
    const y = years[0];
    if (several) {
      columns = [{ binding: { kind: "grouping", dimension: "geo.place" }, header: "Place" }, { binding: { kind: "statistic", as: "x" }, header: "Population" }];
      rows = places.map((p, i) => [names[i], value(p, y)]);
      title = seriesTitle(String(y), "Population", "Place", where);
    } else {
      const v = value(places[0], y);
      columns = [{ binding: { kind: "statistic", as: "x" }, header: "Population" }];
      rows = [[v]];
      // A sentence: the population is one figure, no chart.
      const p0 = places[0];
      title = `${"geo" in p0 ? (p0.geo.kind === "national" ? "The United States" : stateName(p0.geo.code)) : agencySubject(p0.agency.label, p0.agency.ori).text} had a population of ${fmt(v!)} in ${y}.`;
    }
  } else {
    columns = [{ binding: { kind: "grouping", dimension: "time.year" }, header: "Year", ordered: true },
      ...places.map((_, i) => ({ binding: { kind: "statistic" as const, as: several ? `x.${i}` : "x" }, header: several ? `${names[i]}: population` : "Population" }))];
    rows = years.map((y) => [String(y), ...places.map((p) => value(p, y))]);
    title = seriesTitle(periodWords(period.from, period.to), "Population", "Year", where);
  }
  const placeMeaning = (p: PopulationPlace): Meaning["places"][number] => ("agency" in p ? { kind: "agency", name: p.agency.name, ...(p.agency.state ? { state: p.agency.state } : {}) }
    : p.geo.kind === "national" ? { kind: "national", name: "United States" } : { kind: "state", name: stateName(p.geo.code), state: p.geo.code });
  return explainTag("population:answerPopulation.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: "population", agencies, from, to, byYear, statistic: "count", comparison: null, ...(geos.length ? { beside: geos } : {}), shown: names,
      ...(extra.agencyLine ? { agencyLine: extra.agencyLine } : {}) },
    meaning: { source: "historical", places: places.map(placeMeaning), filters: [], measures: [{ name: "population", unit: "person" }], period,
      groupings: [...(rows.length > 1 && columns[0].header === "Year" ? ["year"] : []), ...(several ? ["place"] : [])], statistic: "count" },
    delivered: { table: { columns, rows }, text: [title, ...notes, SRS_SOURCE] },
    read: { table: agencies.length ? `agency_crime${geos.length ? " + historical_crime_states_nation_1960-2025.csv" : ""}` : "historical_crime_states_nation_1960-2025.csv", column: "population", release: build.release },
  });
}

function nameOf(p: PopulationPlace): string {
  return "agency" in p ? p.agency.label : p.geo.kind === "national" ? "United States" : stateName(p.geo.code);
}

/**
 * A state's agencies with their populations for a year (item 11b; coordinator 2026-11-07): every agency Crime Index
 * publishes for the state that year, largest first; an agency with no population is listed last, blank, never
 * dropped. `label`: the agency's name as the answers show it (the place index's), else the build's own.
 */
export type CityPopulationAsk = { state: string | null; year: number; min: number | null; max: number | null; limit: number | null; strictMin: boolean; strictMax: boolean };
/**
 * FREEZE10 F1 (Jeff 12-07): a population-only ask over cities ("Texas cities with more than 100,000 people", "largest cities by population"):
 * a table of Agency and Population, largest first, no crime columns. A state, or the nation when `state` is null; city agencies only
 * (citySql); the population is the one Crime Index publishes for the year, and the title states state, year and threshold.
 */
export function answerCityPopulation(ask: CityPopulationAsk, build: HistoricalBuild, execute: (sql: string) => unknown[][],
  label: (ori: string) => string | null): HistoricalAnswer | HistoricalDecline {
  const { state, year } = ask;
  const where = state ? stateName(state) : "United States";
  if (year < build.firstYear || year > build.lastYear + 1)
    return { kind: "historical-decline", explanation: `Agency figures in the data cover ${build.firstYear} through ${build.lastYear}, so ${year} is outside them.` };
  const readYear = Math.min(year, build.lastYear);
  const code = state === "NE" ? "NB" : state;
  const lo = ask.min === null ? null : ask.strictMin ? Math.floor(ask.min) + 1 : Math.ceil(ask.min);
  const hi = ask.max === null ? null : ask.strictMax ? Math.ceil(ask.max) - 1 : Math.floor(ask.max);
  const got = execute(`SELECT ori, ${cityNameSql()}, population, state FROM ${agencyCrimeSeries(build)} WHERE ${code ? `state = ${q(code)} AND ` : ""}${citySql()} AND year = ${readYear} AND population IS NOT NULL`
    + `${lo !== null ? ` AND population >= ${lo}` : ""}${hi !== null ? ` AND population <= ${hi}` : ""}`);
  const filt = [ask.min !== null ? (ask.strictMin ? `over ${fmt(ask.min)}` : `of ${fmt(ask.min)} or more`) : "", ask.max !== null ? (ask.strictMax ? `under ${fmt(ask.max)}` : `of ${fmt(ask.max)} or less`) : ""].filter(Boolean).join(" and ");
  const filterWords = filt ? ` with a population ${filt}` : "";
  if (!got.length) return { kind: "historical-decline", explanation: `Crime Index has no city agencies${filterWords} in ${where} for ${year}.` };
  const all = got.map((r) => {
    const st = String(r[3]) === "NB" ? "NE" : String(r[3]);
    const nm = label(String(r[0]));
    return { ori: String(r[0]), label: state ? (nm ?? `${String(r[1])}, ${where}`) : `${String(r[1])}, ${st}`, population: Number(r[2]) };
  }).sort((a, b) => b.population - a.population || a.label.localeCompare(b.label));
  const cap = ask.limit ?? (filt ? 50 : 10);
  const rows = all.slice(0, cap);
  const period = { from: `${year}-01`, to: `${year}-12` };
  const text = [`${year} City Agencies by Population, ${where}${filterWords}`,
    rows.length < all.length ? `Top ${fmt(rows.length)} of ${fmt(all.length)} city agencies${filterWords}, largest population first.` : `${fmt(all.length)} city ${all.length === 1 ? "agency" : "agencies"}${filterWords}, largest population first.`,
    "An agency's population is the population it covers, as Crime Index publishes it.", SRS_SOURCE];
  const top = rows.slice(0, 3).map((r) => ({ label: r.label, population: r.population }));
  return explainTag("population:answerCityPopulation.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: "population", agencies: [], from: year, to: year, byYear: false, statistic: "count", comparison: null,
      beside: state ? [{ kind: "state", code: state }] : [], shown: [where], list: { state: state ?? "US", count: rows.length, top } },
    meaning: { source: "historical", places: state ? [{ kind: "state", name: where, state }] : [{ kind: "national" }], filters: [], measures: [{ name: "population", unit: "person" }], period, groupings: ["agency"], statistic: "count" },
    delivered: { table: { columns: [{ binding: { kind: "grouping", dimension: "geo.agency" }, header: "Agency" }, { binding: { kind: "statistic", as: "x" }, header: "Population" }],
      rows: rows.map((r) => [r.label, r.population]) }, text },
    read: { table: "agency_crime", column: "population", release: build.release },
  }) as HistoricalAnswer;
}

export function answerAgencyList(state: string, year: number, build: HistoricalBuild, execute: (sql: string) => unknown[][],
  label: (ori: string) => string | null): HistoricalAnswer | HistoricalDecline {
  const where = stateName(state);
  if (year < build.firstYear || year > build.lastYear + 1)
    return { kind: "historical-decline", explanation: `Agency figures in the data cover ${build.firstYear} through ${build.lastYear}, so ${year} is outside them.` };
  // The year after the latest completed one lists that year's agencies and populations (population-carry.ts).
  const readYear = Math.min(year, build.lastYear);
  // The build's state is the ORI's first two letters, which are the postal code except Nebraska's "NB" (Codex
  // population review 02.1: Nebraska's list was empty).
  const code = state === "NE" ? "NB" : state;
  const got = execute(`SELECT ori, name, population FROM read_parquet(${q(`${build.root}/agency_crime.parquet`)}) WHERE state = ${q(code)} AND year = ${readYear}`);
  if (!got.length) return { kind: "historical-decline", explanation: `Crime Index publishes no agencies for ${where} in ${year}.` };
  const rows = got.map((r) => ({ ori: String(r[0]), label: label(String(r[0])) ?? `${String(r[1])}, ${where}`, population: r[2] === null || r[2] === undefined ? null : Number(r[2]) }))
    .sort((a, b) => (a.population === null ? 1 : 0) - (b.population === null ? 1 : 0) || (b.population ?? 0) - (a.population ?? 0) || a.label.localeCompare(b.label));
  const blank = rows.filter((r) => r.population === null).length;
  const top = rows.filter((r) => r.population !== null).slice(0, 3).map((r) => ({ label: r.label, population: r.population! }));
  const period = { from: `${year}-01`, to: `${year}-12` };
  const text = [`${year} Agencies by Population, ${where}`, `The ${fmt(rows.length)} agencies Crime Index publishes for ${year} are listed with the largest population first.`,
    ...(blank ? [`${fmt(blank)} ${blank === 1 ? "agency has" : "agencies have"} no population for ${year}, listed last, blank.`] : []),
    "An agency's population is the population it covers, as Crime Index publishes it.", SRS_SOURCE];
  return explainTag("population:answerAgencyList.DELIVER_HISTORICAL", {
    kind: "historical", period,
    question: { measure: "population", agencies: [], from: year, to: year, byYear: false, statistic: "count", comparison: null,
      beside: [{ kind: "state", code: state }], shown: [where], list: { state, count: rows.length, top } },
    meaning: { source: "historical", places: [{ kind: "state", name: where, state }], filters: [], measures: [{ name: "population", unit: "person" }], period, groupings: ["agency"], statistic: "count" },
    delivered: { table: { columns: [{ binding: { kind: "grouping", dimension: "geo.agency" }, header: "Agency" }, { binding: { kind: "statistic", as: "x" }, header: "Population" }],
      rows: rows.map((r) => [r.label, r.population]) }, text },
    read: { table: "agency_crime", column: "population", release: build.release },
  });
}
