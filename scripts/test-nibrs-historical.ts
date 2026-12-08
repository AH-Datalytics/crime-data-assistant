/**
 * Historical in the new engine (P75-P79): agencies' Part I figures from the Crime Index build, read as published.
 * Offline: a stub executor stands in for DuckDB over the build (scripts/build-crimeindex.py), and its SQL is checked.
 */
import assert from "node:assert/strict";
import { answerBeside, answerCountywide, answerHistorical, answerHistoricalPosition, answerHistoricalRanking, answerHistoricalRegion, answerHistoricalSet, historicalRate, historicalUnitFits, type HistoricalBuild, type HistoricalQuestion } from "../lib/nibrs-shadow/historical";
import { readQuestion } from "../lib/nibrs-shadow/reading";
import { carriedPopulation } from "../lib/nibrs-shadow/population-carry";
import { srsPopulation } from "../lib/nibrs-shadow/srs";
import { answerAgencyList, answerPopulation } from "../lib/nibrs-shadow/population";
import { answerCurrentRanking, type CurrentBuild } from "../lib/nibrs-shadow/current";
import { rankAgencies } from "../lib/nibrs-plan/transforms";
import { SRS_SOURCE } from "../lib/nibrs-shadow/deliver";
import { shadowAnswer, shadowFollowUp, type ShadowOutcome } from "../lib/nibrs-shadow/answer";
import { standsAlone } from "../lib/nibrs-shadow/follow-up";
import { loadPlaceIndex } from "../lib/nibrs-shadow/places";

const build: HistoricalBuild = { root: "/ci", release: "crimeindex-20261101", firstYear: 1930, lastYear: 2025, clearanceFirstYear: 1960 };
// Memphis 2022-2023 as published (crimeindex.org page API, 2026-11-01: 2023 violent 16,091, population 616,061, rate 2,611.9);
// 2021's murder count is blank in this stub (not available, not zero); Dallas has 2023 only.
const CRIME: Record<string, Record<number, [number | null, number | null, number | null]>> = {
  TNMPD0000: { 2021: [null, null, 628127], 2022: [252, 40.3, 624944], 2023: [351, 57.0, 616061] },
  TXDPD0000: { 2023: [246, 18.7, 1302868] },
  TX0200000: { 1960: [10, null, 41843] },
  // A Tennessee agency with no 2023 population (item 11b: listed last, blank).
  TN9999900: { 2023: [5, null, null] },
  // Nebraska's ORIs start "NB" (Codex population review 02.1); IL0740400 has no name in the place index (02.2).
  NB9999900: { 2023: [1, null, 900] },
  IL0740400: { 2023: [0, null, 950] },
};
const NAMES: Record<string, string> = { TNMPD0000: "Memphis", TN9999900: "Example Town", TXDPD0000: "Dallas", NB9999900: "Example Village", IL0740400: "Mansfield" };
const sqls: string[] = [];
// The agency series read is agencyCrimeSeries (P196's Jacksonville subquery, with its own year BETWEEN and oris); the stubs
// match on the plain read of the file, so the subquery is folded back to it first.
const plainSeries = (sql: string) => sql.replace(/\(SELECT \* REPLACE \(CASE WHEN ori = 'FL0160200'.*?AND NOT \(ori = 'FL0160200' AND year NOT BETWEEN 1960 AND 2020\)\)/g, "read_parquet('/ci/agency_crime.parquet')");
function stub(sqlIn: string): unknown[][] {
  const sql = plainSeries(sqlIn);
  sqls.push(sql);
  const oris = [...sql.matchAll(/'([A-Z]{2}[A-Z0-9]{7})'/g)].map((m) => m[1]);
  // Item 7: clearance rates over years and agencies (Memphis 2021 blank, 2022 and 2023 published; Dallas 2023 only).
  const CLR: Record<string, Record<number, number>> = { TNMPD0000: { 2022: 12.3, 2023: 15.1 }, TXDPD0000: { 2023: 40.2 } };
  const clrSpan = /SELECT ori, year, \w+_cleared_rate FROM .*year BETWEEN (\d{4}) AND (\d{4})/.exec(sql);
  if (clrSpan) return oris.flatMap((o) => Object.entries(CLR[o] ?? {}).filter(([y]) => Number(y) >= Number(clrSpan[1]) && Number(y) <= Number(clrSpan[2])).map(([y, v]) => [o, Number(y), v]));
  // Item 11b: a state's agencies for a year.
  const list = /SELECT ori, name, population FROM .* WHERE state = '([A-Z]{2})' AND year = (\d{4})/.exec(sql);
  if (list) return Object.entries(CRIME).flatMap(([o, ys]) => (o.startsWith(list[1]) && ys[Number(list[2])] ? [[o, NAMES[o] ?? o, ys[Number(list[2])][2]]] : []));
  // Item 1: staffing, [ori, year, total, capita, population] for the kind asked (officer / civilian / all).
  const staff = /SELECT ori, year, (officer|civilian|all)_total, \w+_capita, population FROM read_parquet\('\/ci\/agency_staffing\.parquet'\) WHERE ori IN \(.*\) AND year BETWEEN (\d{4}) AND (\d{4})/.exec(sql);
  if (staff) {
    const STAFF: Record<string, Record<number, Record<string, [number | null, number | null]>>> = {
      TNMPD0000: { 2022: { officer: [1950, 312.0], civilian: [600, 96.0], all: [2550, 408.0] }, 2023: { officer: [1900, 308.4], civilian: [610, null], all: [2510, 407.4] } },
      TXDPD0000: { 2023: { officer: [3100, 237.9], civilian: [700, 53.7], all: [3800, 291.7] } },
    };
    const POP: Record<string, Record<number, number>> = { TNMPD0000: { 2022: 624944, 2023: 616061 }, TXDPD0000: { 2023: 1302868 } };
    return oris.flatMap((o) => Object.entries(STAFF[o] ?? {}).filter(([y]) => Number(y) >= Number(staff[2]) && Number(y) <= Number(staff[3]))
      .map(([y, k]) => [o, Number(y), k[staff[1]][0], k[staff[1]][1], POP[o][Number(y)]]));
  }
  if (/agency_clearances/.test(sql)) return /TNMPD0000/.test(sql) && /year = 2023/.test(sql) ? [[15.1, 53, 351]] : [];
  const between = /year BETWEEN (\d{4}) AND (\d{4})/.exec(sql), years = /year IN \((\d{4}), (\d{4})\)/.exec(sql);
  const out: unknown[][] = [];
  for (const o of oris) for (const [y, [t, c, p]] of Object.entries(CRIME[o] ?? {})) {
    const yr = Number(y);
    if (between && (yr < Number(between[1]) || yr > Number(between[2]))) continue;
    if (years && yr !== Number(years[1]) && yr !== Number(years[2])) continue;
    out.push(years ? (/_capita/.test(sql) ? [yr, t, c, p] : [yr, t]) : /SELECT ori, year, population /.test(sql) ? [o, yr, p] : [o, yr, t, c, p]);
  }
  return out;
}
const memphis = { ori: "TNMPD0000", label: "Memphis, Tennessee", name: "Memphis", state: "TN" }, dallas = { ori: "TXDPD0000", label: "Dallas, Texas", name: "Dallas", state: "TX" };
const ask = (q: Partial<HistoricalQuestion>) => answerHistorical({ measure: "murder", agencies: [memphis], from: 2023, to: 2023, byYear: false, statistic: "count", comparison: null, ...q }, build, stub);
const ok = (q: Partial<HistoricalQuestion>) => { const r = ask(q); assert.equal(r.kind, "historical", JSON.stringify(r)); return r as Extract<ReturnType<typeof ask>, { kind: "historical" }>; };
const no = (q: Partial<HistoricalQuestion>) => { const r = ask(q); assert.equal(r.kind, "historical-decline", JSON.stringify(r)); return (r as { explanation: string }).explanation; };

// A count as published, the plain availability line and P77's source line last; the build is read, never live tables.
const one = ok({});
assert.deepEqual(one.delivered.table.rows, [[351]]);
assert.equal(one.delivered.text[0], "Memphis had 351 murders in 2023.");
assert.equal(one.delivered.text[one.delivered.text.length - 1], SRS_SOURCE);
assert.equal(SRS_SOURCE, "Source: Crime Index.");
assert.doesNotMatch(one.delivered.text.join(" "), /as published by Crime Index; a blank means/, "P86: no generic availability note");
assert.ok(sqls.every((s) => s.includes("/ci/agency_")), "reads the build only");
assert.deepEqual(one.meaning.places, [{ kind: "agency", name: "Memphis", state: "TN" }]);
assert.equal(one.meaning.source, "historical");

// P75: the published rate (one decimal), never one calculated; no rate published: blank, said, not computed.
const rate = ok({ statistic: "rate" });
assert.deepEqual(rate.delivered.table.rows, [[57]]);
assert.equal(rate.delivered.text[0], "Memphis's murder rate in 2023 was 57.0 per 100,000.");
assert.equal(rate.read.column, "murder_capita");
assert.match(no({ statistic: "rate", from: 2021, to: 2021 }), /^Crime Index has no murder rate for Memphis, Tennessee in 2021: not available in this data\.$/);
assert.ok(!rate.delivered.text.some((t) => /as crimeindex\.org shows it/.test(t)), "a published rate needs no note");
// P75 amended (Jeff 2026-11-01): no published rate but a count and a population: the page's count per 100,000, one
// decimal, said in the answer (TX0200000 1960: 10 / 41,843 -> 23.9).
assert.deepEqual(historicalRate(null, 10, 41843), { rate: 23.9, computed: true });
assert.deepEqual(historicalRate(57.0, 351, 616061), { rate: 57, computed: false });
assert.deepEqual(historicalRate(null, null, 41843), { rate: null, computed: false });
assert.deepEqual(historicalRate(null, 10, null), { rate: null, computed: false });
const pageRate = ok({ agencies: [{ ori: "TX0200000", label: "Brazoria County, Texas", name: "Brazoria County", state: "TX" }], statistic: "rate", from: 1960, to: 1960 });
assert.deepEqual(pageRate.delivered.table.rows, [[23.9]]);
assert.ok(!pageRate.delivered.text.some((t) => /as crimeindex\.org shows it/.test(t)), "P86: the computed rate needs no note");

// A blank is not available, never zero: a single year declines. A series starts at its first year with a figure
// (coordinator 2026-11-02): a leading blank year is left out, the first year named and the period starting there.
assert.match(no({ from: 2021, to: 2021 }), /not available in this data/);
const series = ok({ from: 2021, to: 2023, byYear: true });
assert.deepEqual(series.delivered.table.rows, [["2022", 252], ["2023", 351]]);
assert.ok(series.delivered.text.includes("Crime Index has no murder figure for Memphis, Tennessee in 2021, so the chart and table start in 2022."), series.delivered.text.join(" / "));
assert.deepEqual(series.period, { from: "2022-01", to: "2023-12" });

// P76: the build's years; outside them named, never "doesn't exist"; part of a span outside: the rest answered.
assert.match(no({ from: 1925, to: 1925 }), /cover 1930 through 2025, so 1925 is outside them/);
const partly = ok({ from: 2023, to: 2027, byYear: true });
assert.ok(partly.delivered.text.some((t) => /2026 through 2027 are outside them/.test(t)));

// A change (P54, P55): both counts, the change and the percent; a missing base gives none.
const ch = ok({ from: 2022, to: 2023, comparison: { earlier: 2022, later: 2023 } });
assert.deepEqual(ch.delivered.table.rows, [[252, 351, 99, 39.3]]);
assert.equal(ch.delivered.text[0], "Memphis had 252 murders in 2022 and 351 in 2023, a change of +99 (+39.3%).");
assert.match(no({ from: 2021, to: 2023, comparison: { earlier: 2021, later: 2023 } }), /no murders for Memphis, Tennessee in 2021: not available in this data, so there is no change/);

// A change in a rate ("percent change in the violent crime rate from 2024-2025"): the two published rates, the change in
// points per 100,000 and the percent change on the rates; a blank rate gives no change.
const rch = ok({ statistic: "rate", from: 2022, to: 2023, comparison: { earlier: 2022, later: 2023, change: true } });
// "2022 vs 2025" of a rate (no change asked in words) stays the years side by side, as before (runner gate on PR 212).
assert.deepEqual(ok({ statistic: "rate", from: 2022, to: 2023, byYear: true, comparison: { earlier: 2022, later: 2023 } }).delivered.table.rows, [["2022", 40.3], ["2023", 57]]);
assert.deepEqual(rch.delivered.table.rows, [[40.3, 57, 16.7, 41.4]]);
assert.equal(rch.delivered.text[0], "Memphis's murder rate was 40.3 per 100,000 in 2022 and 57.0 in 2023, a change of +16.7 (+41.4%).");
assert.match(no({ statistic: "rate", from: 2021, to: 2023, comparison: { earlier: 2021, later: 2023, change: true } }), /no murder rate for Memphis, Tennessee in 2021: not available in this data, so there is no change/);

// Clearance: the published percentage with its counts; from 1960 only; one agency and one year.
const clr = ok({ statistic: "clearance_rate" });
assert.equal(clr.delivered.text[0], "Memphis cleared 15.1% of its murders in 2023: 53 of 351.");
assert.equal(clr.read.column, "murder_cleared_rate");
assert.match(no({ statistic: "clearance_rate", from: 1950, to: 1950 }), /clearance figures in the data cover 1960 through 2025/);
assert.match(no({ statistic: "clearance_rate", from: 2022, to: 2022 }), /no murder clearance rate for Memphis, Tennessee in 2022/);
assert.match(no({ statistic: "clearance_rate", from: 1959, to: 1960 }), /no murder clearance rate for Memphis, Tennessee in 1960: not available/);
// Item 7: clearance rates by year and across agencies, each as published, side by side, never combined; a year with
// none blank and named; the leading years with none for any agency left out and named.
const clrYears = ok({ statistic: "clearance_rate", from: 2021, to: 2023, byYear: true });
assert.deepEqual(clrYears.delivered.table.rows, [["2022", 12.3], ["2023", 15.1]]);
assert.deepEqual(clrYears.delivered.text, ["Memphis, Tennessee Murders Cleared (%) Per Year, 2022-2023",
  "Crime Index has no murder clearance rate for Memphis, Tennessee in 2021, so the chart and table start in 2022.", SRS_SOURCE]);
const clrPair = ok({ statistic: "clearance_rate", agencies: [memphis, dallas], from: 2022, to: 2023, byYear: true });
assert.deepEqual(clrPair.delivered.table.rows, [["2022", 12.3, null], ["2023", 15.1, 40.2]]);
assert.deepEqual(clrPair.delivered.table.columns.map((c) => c.header), ["Year", "Memphis, Tennessee: murders cleared (%)", "Dallas, Texas: murders cleared (%)"]);
assert.ok(clrPair.delivered.text.includes("Crime Index has no murder clearance rate for Dallas, Texas in 2022, shown blank."), JSON.stringify(clrPair.delivered.text));
const clrOneYear = ok({ statistic: "clearance_rate", agencies: [memphis, dallas], from: 2023, to: 2023 });
assert.deepEqual(clrOneYear.delivered.table.rows, [["Memphis, Tennessee", 15.1], ["Dallas, Texas", 40.2]]);
assert.equal(clrOneYear.meaning.statistic, "rate");
// Codex clearance review 01: a change in a clearance rate is declined, never the rates by year; years outside the
// data before and after are named apart.
assert.match(no({ statistic: "clearance_rate", from: 2022, to: 2023, comparison: { earlier: 2022, later: 2023 } }), /a change in a clearance rate/);
const wide = ok({ statistic: "clearance_rate", from: 1959, to: 2026, byYear: true });
assert.ok(wide.delivered.text.some((t) => /; 1959 and 2026 are outside them\.$/.test(t)), JSON.stringify(wide.delivered.text));

// Several agencies: side by side, never combined; one year a row each, a span a column each; blanks named per agency.
const pair = ok({ agencies: [memphis, dallas] });
assert.deepEqual(pair.delivered.table.rows, [["Memphis, Tennessee", 351], ["Dallas, Texas", 246]]);
assert.deepEqual(pair.meaning.groupings, ["agency"]);
const pairs = ok({ agencies: [memphis, dallas], from: 2022, to: 2023, byYear: true });
assert.deepEqual(pairs.delivered.table.rows, [["2022", 252, null], ["2023", 351, 246]]);
assert.ok(pairs.delivered.text.includes("Crime Index has no murder figure for Dallas, Texas in 2022, shown blank."), JSON.stringify(pairs.delivered.text));
assert.ok(!pairs.delivered.text.some((t) => /combined|total of/i.test(t)));

// The agencies named by their FBI names, second, and never "reported by" (the file is what Crime Index published).
const named = ok({ agencyLine: "Figures for the Memphis Police Department." });
assert.equal(named.delivered.text[1], "Figures for the Memphis Police Department.");
assert.ok(!named.delivered.text.some((t) => /reported by/i.test(t)));

// Item 3 (coordinator 2026-11-07): an agency beside its state or the nation, each place's own Crime Index figures side
// by side in the order asked (the agency's from the build, Tennessee's and the nation's from the historical file).
{
  const beside = (q: Partial<HistoricalQuestion>, places: Parameters<typeof answerBeside>[1]) =>
    answerBeside({ measure: "murder", agencies: [], from: 2023, to: 2023, byYear: false, statistic: "count", comparison: null, ...q }, places, build, stub);
  const tn = { geo: { kind: "state" as const, code: "TN" } }, us = { geo: { kind: "national" as const } };
  const year = beside({ statistic: "rate", agencyLine: "Figures for the Memphis Police Department." }, [{ agency: memphis }, tn]);
  assert.equal(year.kind, "historical", JSON.stringify(year));
  if (year.kind === "historical") {
    assert.deepEqual(year.delivered.table.rows, [["Memphis, Tennessee", 57], ["Tennessee", 10]]);
    assert.deepEqual(year.delivered.text, ["Memphis, Tennessee and Tennessee Murders per 100,000 by Place, 2023", "Figures for the Memphis Police Department.",
      "Each rate is per 100,000 of that place's own population.", SRS_SOURCE]);
    assert.deepEqual(year.meaning.places, [{ kind: "agency", name: "Memphis", state: "TN" }, { kind: "state", name: "Tennessee", state: "TN" }]);
    assert.deepEqual([year.question.shown, year.question.beside], [["Memphis, Tennessee", "Tennessee"], [{ kind: "state", code: "TN" }]]);
  }
  // By year, in the order asked: the nation first is said "The United States", its column "United States".
  const years = beside({ from: 2022, to: 2023, byYear: true }, [us, { agency: memphis }]);
  assert.ok(years.kind === "historical", JSON.stringify(years));
  if (years.kind === "historical") {
    assert.deepEqual(years.delivered.table.rows, [["2022", 21923, 252], ["2023", 19935, 351]]);
    assert.deepEqual(years.delivered.table.columns.map((c) => c.header), ["Year", "United States: murders", "Memphis, Tennessee: murders"]);
    assert.equal(years.delivered.text[0], "United States and Memphis, Tennessee Murders Per Year, 2022-2023");
  }
  // A year with no agency figure that the state has starts the series, the agency blank (not "starts in 2022").
  const blank = beside({ from: 2021, to: 2022, byYear: true }, [{ agency: memphis }, tn]);
  assert.ok(blank.kind === "historical" && JSON.stringify(blank.delivered.table.rows) === JSON.stringify([["2021", null, 709], ["2022", 252, 647]]) && blank.delivered.text.includes("Crime Index has no murder figure for Memphis, Tennessee in 2021, shown blank.") && !blank.delivered.text.some((t) => /start in/.test(t)), JSON.stringify(blank));
  // A change or a clearance rate is one place at a time, as for several states.
  {
    const r = beside({ comparison: { earlier: 2022, later: 2023 } }, [{ agency: memphis }, us]);
    assert.ok(r.kind === "historical-decline" && /beside a state or the nation\. Ask for one place\./.test(r.explanation), JSON.stringify(r));
  }
  // Round LL: a clearance rate answers for an agency beside the nation only; beside a state it stays declined.
  {
    const r = beside({ statistic: "clearance_rate" }, [{ agency: memphis }, tn]);
    assert.ok(r.kind === "historical-decline" && /a clearance rate for an agency beside anything but the nation/.test(r.explanation), JSON.stringify(r));
    const n = beside({ statistic: "clearance_rate", unavailableParts: true }, [{ agency: memphis }, us]);
    assert.ok(n.kind === "historical" && n.delivered.text.some((t) => t === "State and regional clearance rates aren't available."), JSON.stringify(n));
  }
}

// Codex 01.1: the unit each offense is counted in; another unit is not this file's figure.
assert.equal(historicalUnitFits("robbery", "victims"), false);
assert.equal(historicalUnitFits("robbery", "offenses"), true);
assert.equal(historicalUnitFits("murder", "victims"), true);
assert.equal(historicalUnitFits("murder", "offenses"), false);
assert.equal(historicalUnitFits("violent_crime", "victims"), false);
assert.equal(historicalUnitFits("violent_crime", null), true);

// Not a Historical measure: declined, never guessed.
assert.match((answerHistorical({ measure: "shoplifting", agencies: [memphis], from: 2023, to: 2023, byYear: false, statistic: "count", comparison: null }, build, stub) as { explanation: string }).explanation, /seven Part I offenses only/);

// Through the shadow (Codex review 01): routed only with the build, restrictions kept, combined declined.
{
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: stub };
  const withBuild = (q: string) => shadowAnswer(q, { ...base, historical: build });
  assert.equal(withBuild("Murders in Memphis in 2023").kind, "historical");
  assert.notEqual(shadowAnswer("Murders in Memphis in 2023", base).kind, "historical", "no build: not Historical's answer");
  const victims = withBuild("How many robbery victims were there in Memphis in 2023?");
  assert.ok(victims.kind === "decline" && /counts robberies as offenses, not victims/.test(victims.explanation), JSON.stringify(victims).slice(0, 300));
  const combined = withBuild("Murders in Memphis and Dallas combined in 2023");
  assert.ok(combined.kind === "decline" && /can't be combined across agencies/.test(combined.explanation) && combined.alternative?.question === "Murders in Memphis and Dallas in 2023", JSON.stringify(combined).slice(0, 300));
  assert.notEqual(withBuild("Robberies in Memphis in 2023 according to NIBRS").kind, "historical");
  // Jeff 2026-11-14, span choices: monthly for one agency back before any monthly source. With Crime Index and NIBRS both
  // reaching it, the choices are asked, yearly first, each running the same question on its own source.
  {
    const ch = withBuild("Memphis robberies per month since 1960") as ShadowOutcome & { options?: { label: string; continuation?: ShadowOutcome }[]; note?: string };
    assert.equal(ch.kind, "clarify", JSON.stringify(ch).slice(0, 300));
    assert.equal(ch.note, "No single source has monthly figures for Memphis, Tennessee back to 1960.");
    assert.deepEqual(ch.options!.map((o) => o.label), [`Yearly, 1960 to ${build.lastYear} (Crime Index)`, "Monthly, January 2017 to September 2026 (NIBRS)"]);
    assert.deepEqual(ch.options!.map((o) => o.continuation!.kind), ["historical", "answer"]);
    // Entirely before every monthly source: only the yearly figures reach it, so they answer, saying why.
    const early = withBuild("Memphis robberies per month in 1999") as ShadowOutcome & { delivered?: { text: string[] } };
    assert.equal(early.kind, "historical", JSON.stringify(early).slice(0, 200));
    assert.match(early.delivered!.text[1], /^No monthly figures for Memphis, Tennessee go back to 1999; yearly figures go back to 1999 in Crime Index\. Showing yearly figures from 1999\.$/);
    // A span inside the monthly sources is answered as before.
    assert.equal(withBuild("Memphis robberies per month since 2019").kind, "answer");
    // Codex span review 06: an explicit month range reaching only yearly years gets the yearly figures (the asked end year kept);
    // a span ending inside NIBRS labels each choice with the years it really covers; a rate and a crime Crime Index lacks
    // get no yearly choice or note.
    const rangeEarly = withBuild("Memphis robberies per month from January 1960 to March 2010") as ShadowOutcome & { period?: unknown; delivered?: { text: string[] } };
    assert.equal(rangeEarly.kind, "historical", JSON.stringify(rangeEarly).slice(0, 200));
    assert.match(rangeEarly.delivered!.text[1], /^No monthly figures for Memphis, Tennessee go back to 1960; yearly figures go back to 1960 in Crime Index\. Showing yearly figures from 1960\.$/);
    const mid = withBuild("Memphis robberies per month from 1960 to 2020") as ShadowOutcome & { options?: { label: string }[] };
    assert.equal(mid.kind, "clarify", JSON.stringify(mid).slice(0, 200));
    assert.deepEqual(mid.options!.map((o) => o.label), ["Yearly, 1960 to 2020 (Crime Index)", "Monthly, January 2017 to December 2020 (NIBRS)"]);
    assert.notEqual((withBuild("Memphis robbery rate per month since 1960") as { options?: unknown }).options && withBuild("Memphis robbery rate per month since 1960").kind, "clarify", "a rate gets no choices");
    // Codex span review 07: only the months are excused by a yearly stand-in; another named breakdown is still checked.
    const dropped = withBuild("Memphis shoplifting by month and year since 1960") as ShadowOutcome & { options?: unknown };
    assert.ok(!(dropped.kind === "answer"), "a monthly-only answer must not silently drop the year breakdown: " + JSON.stringify(dropped).slice(0, 160));
    const cj = withBuild("Memphis carjackings per month since 1960") as ShadowOutcome & { delivered?: { text: string[] } };
    assert.equal(cj.kind, "answer", JSON.stringify(cj).slice(0, 200));
    assert.doesNotMatch(cj.delivered!.text[1], /Crime Index/, "no Crime Index series for carjackings: not named");
  }
  // Item 3: an agency beside its state or the nation answers; combined, a count beside a rate, a clearance rate and
  // a month keep their declines; no period asks which.
  for (const q of ["Murder rate in Memphis and Tennessee in 2023", "Memphis vs national murders in 2023", "Murders in Memphis compared to Tennessee and the US in 2023"]) {
    const o = withBuild(q);
    assert.ok(o.kind === "historical" && o.question.beside?.length, `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  // Owner rule (Jeff 2026-11-23): an agency beside the nation with no period starts at 1960; beside a state, or with a stated period, it is unchanged.
  for (const q of ["violent crime in memphis, nashville and nationwide", "how Memphis murder rate compares to the national average", "show murder rates in Memphis and nationwide side-by-side", "compare Memphis vs national level in terms of motor vehicle theft"]) {
    const o0: any = withBuild(q);
    const o: any = o0.kind === "clarify" ? o0.options.find((x: any) => x.label === "Every year available").continuation : o0;
    assert.ok(o.kind === "historical" && o.question.from === 1960 && o.question.to === 2025, `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  for (const [q, from, to] of [["Memphis vs Tennessee murder rate", 1930, 2025], ["Memphis vs national murder rate from 1950 to 1970", 1950, 1970]] as const) {
    const o0: any = withBuild(q);
    const o: any = o0.kind === "clarify" ? o0.options.find((x: any) => x.label === "Every year available").continuation : o0;
    assert.ok(o.kind === "historical" && o.question.from === from && o.question.to === to, `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  for (const q of ["Murders in Memphis and Tennessee combined in 2023", "Murder count in Memphis and the murder rate in Tennessee in 2023", "Murder clearance rate in Memphis and Tennessee in 2023", "Murders in Memphis and Tennessee in March 2023"])
    assert.notEqual(withBuild(q).kind, "historical", q);
  // Round LL (Jeff 2026-12-06): an agency's clearance rate beside the nation answers (agency plus nation only).
  {
    const o: any = withBuild("Murder clearance rate in Memphis and the US in 2023");
    assert.ok(o.kind === "historical" && o.question.statistic === "clearance_rate" && o.delivered.table.rows.length === 2 && o.delivered.text.some((t: string) => /percentage of that place's offenses cleared/.test(t)), JSON.stringify(o).slice(0, 400));
    assert.ok(!o.delivered.text.some((t: string) => /State and regional/.test(t)));
  }
  // Codex beside review 01.1: a statistic said of some places only is never applied to all (351 victims, not 57).
  for (const q of ["Murder victims in Memphis and murder rate in Tennessee in 2023", "Murder rate in Tennessee and murder victims in Memphis in 2023", "Murders in Memphis and the rate in Tennessee in 2023",
    "Murders in Memphis and Tennessee's rate in 2023", "Memphis murders and Tennessee's murder rate in 2023", "Murders in Memphis and Tennessee's rate, the rate in 2023"]) {
    const o = withBuild(q);
    assert.ok(o.kind === "decline" && /same figure for every place/.test(o.explanation), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  // Codex beside review 02.2: one statistic for every place, however it is said, still answers.
  for (const q of ["Memphis murder rate vs Tennessee murder rate in 2023", "Memphis murder rate compared with Tennessee in 2023", "Murders per 100,000 in Memphis and Tennessee in 2023",
    "Rate of murders in Memphis and Tennessee in 2023", "Murder victim rate in Memphis and Tennessee in 2023", "the murder rate in Memphis compared to the Tennessee rate in 2023",
    "Memphis murder rate vs Tennessee murders per 100,000 in 2023", "Memphis and Tennessee murder rate per 100,000 in 2023", "per capita murders in Memphis and Tennessee in 2023"]) {
    const o = withBuild(q);
    assert.ok(o.kind === "historical" && JSON.stringify(o.delivered.table.rows) === JSON.stringify([["Memphis, Tennessee", 57], ["Tennessee", 10]]), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  // PR #129 scorecard (QL-nibrs-6900e4157e): a state written right after its own agency is that agency's state.
  for (const q of ["Murder rate for Fairfax County Police Department in Virginia from 2021 to 2025", "Murders in Memphis Police Department in Tennessee in 2023"]) {
    const o = withBuild(q);
    assert.ok(!(o.kind === "historical" && o.question.beside?.length), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  const twice = withBuild("Murders in Memphis and murders in Tennessee in 2023");
  assert.ok(twice.kind === "historical" && twice.delivered.table.rows[0][1] === 351, JSON.stringify(twice).slice(0, 300));
  // Codex beside review 01.2: the order asked, the nation first too.
  for (const [q, order] of [["US vs Memphis murder rate in 2023", ["United States", "Memphis, Tennessee"]], ["Tennessee, Memphis and the US murders in 2023", ["Tennessee", "Memphis, Tennessee", "United States"]],
    ["Memphis vs the US murders since 2022", ["Memphis, Tennessee", "United States"]]] as const) {
    const o = withBuild(q);
    assert.ok(o.kind === "historical" && JSON.stringify(o.question.shown) === JSON.stringify(order), `${q}: ${JSON.stringify(o).slice(0, 400)}`);
  }
  assert.equal(withBuild("Murders in Memphis and Tennessee").kind, "clarify");
  assert.notEqual(withBuild("Robberies in Memphis in 2023 by weapon").kind, "historical");
  // Arrests and offenders are NIBRS's own counts: never Historical's, never its unit decline (scored-run regression).
  for (const q of ["Robbery arrests in Memphis in 2023", "Aggravated assault offenders in Detroit in 2023"]) {
    const o = withBuild(q);
    assert.ok(o.kind !== "historical" && !(o.kind === "decline" && /Historical counts/.test(o.explanation)), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  // Coordinator 2026-11-02 (the redesign's preview of Jeff's own question): months route by the sources' grain, and
  // every button runs now. A button is runnable when it carries a question, or a continuation that is not a decline
  // and whose own buttons are runnable.
  const runnable = (o: ShadowOutcome): boolean => o.kind === "clarify" ? o.options.length > 0 && o.options.every((x) => !x.otherSource && (!!x.question || !!x.entry || (!!x.continuation && x.continuation.kind !== "decline" && runnable(x.continuation))))
    : o.kind === "decline" ? !o.alternative || (!o.alternative.otherSource && (!!o.alternative.question || (!!o.alternative.continuation && o.alternative.continuation.kind !== "decline" && runnable(o.alternative.continuation))))
    : true;
  // "Memphis crime per month in 2023" and its rewrites ("show me 2022", "the year before"): violent and property totals
  // are annual (no NIBRS total yet), so a plain decline with the whole-year question, which answers violent and property
  // crime and their parts by year (crime in a place over time, 2026-11-21; it asked the kind before).
  for (const q of ["Memphis crime per month in 2023", "Memphis crime per month in 2022", "Memphis crime by month in 2023"]) {
    const o = withBuild(q);
    assert.ok(o.kind === "decline" && /whole years only/.test(o.explanation) && runnable(o), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
    const by = o.kind === "decline" ? o.alternative?.continuation : undefined;
    assert.ok(by?.kind === "historical" && by.delivered.table.columns.map((c) => c.header).join("|").startsWith("Year|Violent crime|Property crime|Part I crime|Murder"), JSON.stringify(by).slice(0, 300));
  }
  // Codex routing review 01: rolling windows never recurse; a route to Current Trends (not loaded) is not a button.
  assert.ok(runnable(withBuild("violent crime in Memphis rolling 12 months in 2023")));
  const now = withBuild("crime in Memphis in 2026");
  assert.ok(runnable(now) && !(now.kind === "clarify" && now.options.some((x) => x.continuation?.kind === "route")), JSON.stringify(now).slice(0, 300));
  const kinds = withBuild("Memphis crime in 2023");
  assert.ok(kinds.kind === "clarify" && runnable(kinds) && kinds.options.map((x) => x.label).join() === "Violent crime,Property crime", JSON.stringify(kinds).slice(0, 300));
  // A Part I crime by month goes to NIBRS (monthly), never Historical's whole-years decline or P01's.
  for (const q of ["Memphis robberies per month in 2023", "Memphis burglaries by quarter in 2023"]) {
    const o = withBuild(q);
    assert.ok(o.kind !== "historical" && !(o.kind === "decline" && /whole years|Crime Index's Historical/.test(o.explanation)), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
}

// Item 11: population on its own, as Crime Index publishes it (the agency's from the build, Tennessee's and the
// nation's from the historical file); the period asked when none; a crime or a column beside it goes on as before.
{
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: stub, historical: build };
  const pop = (q: string) => { const o = shadowAnswer(q, base); assert.equal(o.kind, "historical", `${q}: ${JSON.stringify(o).slice(0, 300)}`); return o as Extract<ShadowOutcome, { kind: "historical" }>; };
  const one = pop("Population of Memphis in 2023");
  assert.deepEqual(one.delivered.table.rows, [[616061]]);
  assert.deepEqual(one.delivered.text, ["Memphis had a population of 616,061 in 2023.", "Figures for the Memphis Police Department.",
    "An agency's population is the population it covers, as Crime Index publishes it.", SRS_SOURCE]);
  assert.ok(sqls[sqls.length - 1].includes("SELECT ori, year, population FROM read_parquet('/ci/agency_crime.parquet')"), sqls[sqls.length - 1]);
  assert.deepEqual(pop("population of Memphis and Tennessee in 2023").delivered.table.rows, [["Memphis, Tennessee", 616061], ["Tennessee", 7148304]]);
  assert.deepEqual(pop("US population per year from 2022 to 2023").delivered.table.rows, [["2022", 333287550], ["2023", 334914880]]);
  assert.deepEqual(pop("What is the current population of the United States?").delivered.table.rows, [[pop("US population in 2025").delivered.table.rows[0][0]]], "current: the latest year");
  // A blank year is blank and named (2021 has a population in the stub; Dallas has 2023 only).
  const dal = pop("Population of Dallas by year from 2022 to 2023");
  assert.ok(JSON.stringify(dal.delivered.table.rows) === JSON.stringify([["2023", 1302868]]) && dal.delivered.text.some((t) => /no population for Dallas, Texas in 2022, so the table starts in 2023/.test(t)), JSON.stringify(dal.delivered));
  const none = shadowAnswer("Population of Memphis", base);
  // Jeff 2026-12-07: the population of ONE place with no year answers with the latest year (the stub has Memphis 2023 only, so it names 2025 as missing).
  assert.ok(none.kind === "decline" && /no population for Memphis, Tennessee in 2025/.test(none.explanation), JSON.stringify(none).slice(0, 200));
  const noneTx = shadowAnswer("Texas population", base);
  assert.ok(noneTx.kind === "historical" && /^Texas had a population of/.test(noneTx.delivered.text[0]), JSON.stringify(noneTx).slice(0, 300));
  // Jeff 2026-11-14: the current year takes the latest completed year's population (population-carry.ts), so 2026 answers
  // (with 2025's figure, no note) and only 2027 is outside.
  const later = shadowAnswer("Texas population in 2027", base);
  assert.ok(later.kind === "decline" && later.reason === "outside_release_coverage", JSON.stringify(later).slice(0, 200));
  const current = shadowAnswer("Texas population in 2026", base);
  assert.ok(current.kind === "historical" && !current.delivered.text.some((t) => /outside|carried/.test(t)), JSON.stringify(current).slice(0, 300));
  const since = shadowAnswer("Texas population since 2026", base);
  assert.ok(since.kind === "historical", JSON.stringify(since).slice(0, 300));
  // Codex population review 01.1: a qualifier the reader kept aside is never dropped (a region read as the nation, a
  // change, NIBRS asked by name).
  for (const q of ["Population in the Northeast in 2023", "Percent change in US population from 2022 to 2023", "Population of Memphis in 2023 according to NIBRS"]) {
    const o = shadowAnswer(q, base);
    assert.ok(!(o.kind === "historical" && o.question.measure === "population"), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  // PR #130's scorecard: only population on its own or "agencies" stand alone; one Police Department, "... and
  // population" or a turn pointing back stays a follow-up.
  for (const [q, alone] of [["just anne arundel county police department", false], ["Durham, North Carolina and population", false],
    ["Annual from 2000-2020, sum of agencies within NY state that meet that reporting criteria", false], ["give me Kansas City, MO's population per year", true],
    ["List of Tennessee law enforcement agencies ordered by population in 2023", true]] as const) assert.equal(standsAlone(q), alone, q);
  // 01.2: a population question with its own place, after a crime question, is a question of its own.
  const after = shadowFollowUp("Murders in Memphis in 2023", "Population of Tennessee in 2023", base);
  assert.ok(after.kind === "historical" && JSON.stringify(after.delivered.table.rows) === "[[7148304]]", JSON.stringify(after).slice(0, 300));
  // 11b: a state's agencies with their populations, largest first; one with none listed last, blank, never dropped.
  const tn = pop("List of Tennessee law enforcement agencies ordered by population in 2023");
  assert.deepEqual(tn.delivered.table.rows, [["Memphis, Tennessee", 616061], ["Example Town, Tennessee", null]]);
  assert.deepEqual(tn.question.list, { state: "TN", count: 2, top: [{ label: "Memphis, Tennessee", population: 616061 }] });
  assert.ok(tn.delivered.text.includes("1 agency has no population for 2023, listed last, blank."), JSON.stringify(tn.delivered.text));
  assert.equal(pop("which agencies are in Tennessee in 2023").delivered.table.rows.length, 2);
  // No year: asked with buttons that run (02.3).
  const noYear = shadowAnswer("List of Tennessee agencies", base);
  // Never a button that leads to a decline (Jeff 2026-11-14, no note): this stub holds no Tennessee agency for 2025, so the
  // latest-year button is not shown; with 2025 rows it is shown and runs.
  assert.ok(noYear.kind === "clarify" && noYear.about === "which timeframe" && noYear.options.length === 1 && noYear.options[0].entry === "which timeframe", JSON.stringify(noYear).slice(0, 300));
  const with25 = shadowAnswer("List of Tennessee agencies", { ...base, execute: (sql: string) => (/state = 'TN' AND year = 2025/.test(sql) ? [["TNMPD0000", "Memphis", 610000]] : stub(sql)) });
  assert.ok(with25.kind === "clarify" && with25.options[0].label === "The latest year (2025)" && with25.options[0].continuation?.kind === "historical" && !with25.options.some((o) => /Every year/.test(o.label)), JSON.stringify(with25).slice(0, 300));
  assert.deepEqual(pop("List of Nebraska agencies in 2023").delivered.table.rows, [["Example Village, Nebraska", 900]]);
  assert.deepEqual(pop("List of Illinois agencies in 2023").delivered.table.rows, [["Mansfield, Illinois", 950]]);
  for (const q of ["which agencies are in Cook County, Illinois in 2023", "agencies in Tennessee that report to NIBRS in 2023", "List all agencies in Texas with type County in 2023", "murders by agency in Tennessee in 2023"]) {
    const o = shadowAnswer(q, base);
    assert.ok(!(o.kind === "historical" && o.question.list), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  for (const q of ["murders and population in Memphis in 2023", "murder rate in Memphis in 2023", "population of Memphis and Tennessee combined in 2023"])
    assert.ok(!(shadowAnswer(q, base).kind === "historical" && (shadowAnswer(q, base) as { question: { measure: string } }).question.measure === "population"), q);
}

// P70 (Jeff 2026-11-18, overriding 2026-10-30): a county-wide sum is declined, naming the county's own agency; nothing is summed.
{
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: stub, historical: build };
  const dec = (q: string) => { const o = shadowAnswer(q, base); assert.equal(o.kind, "decline", `${q}: ${JSON.stringify(o).slice(0, 240)}`); return o as Extract<ShadowOutcome, { kind: "decline" }>; };
  for (const q of ["countywide murders in Cook County Illinois by year", "Murders across all agencies in Kern County, California in 2025", "calculate the countywide percent change in violent crime rates in Cook County, IL from 2024-2025"])
    assert.match(dec(q).explanation, /^Countywide sums across all agencies are not available\. Ask for (?:the (?:Cook|Kern) County Sheriff's Office|the county's sheriff's office) or a city\.$/, q);
  assert.match(dec("countywide murders in Zzyzx County Nevada").explanation, /^County-wide sums aren't given, and Crime Index has no agency for Zzyzx County Nevada\./);
}

// Item 1: police staffing for agencies, as published by Crime Index; per 100,000 only (another scale said, never
// converted); a rate Crime Index leaves blank is the count per 100,000 of its population, said; states and the nation
// have none; officers and civilians together are asked which.
{
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: stub, historical: build };
  const hist = (q: string) => { const o = shadowAnswer(q, base); assert.equal(o.kind, "historical", `${q}: ${JSON.stringify(o).slice(0, 300)}`); return o as Extract<ShadowOutcome, { kind: "historical" }>; };
  const officers = hist("Show me the number of police officers in Memphis in 2023");
  assert.deepEqual(officers.delivered.table.rows, [[1900]]);
  assert.deepEqual(officers.delivered.text, ["Memphis had 1,900 sworn officers in 2023.", "Figures for the Memphis Police Department.", SRS_SOURCE]);
  const per1000 = hist("officers per 1,000 population in Memphis in 2023");
  // P97 (Jeff 2026-11-07: "Convert to per 1,000"): the published per-100,000 rate at the asked base, labeled, said once.
  assert.deepEqual(per1000.delivered.table.rows, [[3.084]]);
  assert.deepEqual(per1000.delivered.table.columns.map((c) => c.header), ["Sworn officers per 1,000"]);
  assert.deepEqual(per1000.delivered.text, ["Memphis had 3.084 sworn officers per 1,000 people in 2023.", "Figures for the Memphis Police Department.",
    "Rates per 1,000 are Crime Index's published rates per 100,000, divided by 100.", SRS_SOURCE]);
  const per10k = hist("officers per 10,000 residents in Memphis by year from 2022 to 2023");
  assert.deepEqual(per10k.delivered.table.rows, [["2022", 31.2], ["2023", 30.84]]);
  assert.ok(per10k.delivered.text.includes("Rates per 10,000 are Crime Index's published rates per 100,000, divided by 10."), JSON.stringify(per10k.delivered.text));
  const civ1000 = hist("civilian employees per 1,000 in Memphis in 2023");
  assert.deepEqual(civ1000.delivered.table.rows, [[0.99]], "a computed rate converts too: 99.0 per 100,000");
  // Codex staffing review 04: with a computed rate, neither line calls it published or per 100,000.
  assert.ok(civ1000.delivered.text.includes("Rates per 1,000 are rates per 100,000, divided by 100.") && civ1000.delivered.text.some((t) => /that year's rate is the count per 1,000 of the published population/.test(t))
    && !civ1000.delivered.text.some((t) => /Crime Index's published rates/.test(t)), JSON.stringify(civ1000.delivered.text));
  assert.deepEqual(hist("officers per 100,000 people in Memphis in 2023").delivered.table.rows, [[308.4]], "per 100,000: as published, no note");
  assert.ok(!hist("officers per 100,000 people in Memphis in 2023").delivered.text.some((t) => /divided by/.test(t)));
  const civ = hist("civilian employees per capita in Memphis in 2023");
  assert.deepEqual(civ.delivered.table.rows, [[99]], "no published rate: 610 per 100,000 of 616,061");
  assert.ok(civ.delivered.text.some((t) => /publishes no civilian employee rate for Memphis, Tennessee in 2023; that year's rate is the count per 100,000/.test(t)), JSON.stringify(civ.delivered.text));
  assert.deepEqual(hist("civilian employees in Memphis and Dallas in 2023").delivered.table.rows, [["Memphis, Tennessee", 610], ["Dallas, Texas", 700]]);
  const series = hist("police staffing in Memphis by year from 2022 to 2023");
  assert.deepEqual(series.delivered.table.rows, [["2022", 2550], ["2023", 2510]]);
  assert.equal(series.question.measure, "staffing:employees");
  for (const [q, re] of [["police officers in Tennessee in 2023", /there is no state or national staffing total/], ["officers and civilian employees in Memphis in 2023", /Ask for one: sworn officers, civilian employees or all employees/],
        // Codex staffing review 01: never one kind answered for two, a staff ratio as a count, or a rate for a count too.
    ["Police officers and police employees in Memphis in 2023", /Ask for one: sworn officers/], ["civilian employees and police employees in Memphis in 2023", /Ask for one/],
    ["Police employees per officer in Memphis in 2023", /a ratio between kinds of staff/],
    ["What is the count of police officers and the rate per capita in Memphis in 2023?", /same figure throughout/]] as const) {
    const o = shadowAnswer(q, base);
    assert.ok(o.kind === "decline" && re.test(o.explanation), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  assert.equal(shadowAnswer("police officers in Memphis", base).kind, "clarify", "no period: asked");
  assert.deepEqual(hist("How many officers per capita does Memphis have in 2023?").delivered.table.rows, [[308.4]], "how many ... per capita is the rate");
  assert.deepEqual(hist("police staffing per-capita in Memphis in 2023").delivered.table.rows, [[407.4]], "per-capita, hyphenated, is the rate (Codex staffing review 02)");
  assert.deepEqual(hist("police staffing per year in Memphis from 2022 to 2023").delivered.table.rows, [["2022", 2550], ["2023", 2510]], "per year is the grain");
  for (const q of ["officers killed in Memphis in 2023", "assaults on police officers in Memphis in 2023", "murders in Memphis per officer in 2023"]) {
    const o = shadowAnswer(q, base);
    assert.ok(!(o.kind === "historical" && o.question.measure.startsWith("staffing:")), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  // Engine 2: a neutral change is the series by year; "number of officers per capita" and "in 1,000" are rates; a
  // misspelled "year" is the grain; "since A until B" is a span; no period is asked; the words must name staff.
  assert.deepEqual(hist("How has police staffing changed in Memphis since 2022?").delivered.table.rows.slice(0, 2), [["2022", 2550], ["2023", 2510]]);
  assert.deepEqual(hist("Number of Memphis officers per eyar").delivered.table.rows.slice(0, 2), [["2022", 1950], ["2023", 1900]]);
  assert.deepEqual(hist("Show me the number of officers per capita in Memphis in 2023").delivered.table.rows, [[308.4]], "number of ... per capita is the rate");
  assert.deepEqual(hist("sworn police officers in 1,000 in Memphis since 2022").delivered.table.rows.slice(0, 2), [["2022", 3.12], ["2023", 3.084]]);
  assert.deepEqual(hist("Staffing level of Memphis since 2022 until 2023").delivered.table.rows, [["2022", 2550], ["2023", 2510]]);
  assert.deepEqual(hist("How many officers are with the Memphis police department by year total?").delivered.table.rows.slice(0, 2), [["2022", 1950], ["2023", 1900]]);
  for (const q of ["how many cops does Memphis have?", "How many police officers are employed in Memphis?"]) assert.equal(shadowAnswer(q, base).kind, "clarify", q);
  // Staffing and a crime in one question (Jeff 2026-11-11: "it should do one dataset at a time, not mix"): declined in plain
  // words, never answered as either one, also for a set of cities, an open crime, two years or rates.
  for (const q of ["Compare murders to the number of police officers in Memphis in 2022 vs 2023", "murder rates vs police officers per 1,000 in Memphis from 2022 to 2023",
    "violent crime and police staffing in Memphis in 2023", "police staffing and murders in Memphis", "police staffing vs murders in the 2 largest cities in 2023",
    "Compare crime rates vs police staffing levels across the 2 largest cities in 2023", "Compare police officers in Memphis in 2022 to murders in 2023",
    "Compare the number of police officers to murder rates per 100,000 in Memphis in 2023", "Police staffing vs murders in the 2 largest cities so far in 2023",
    "Compare police staffing today with murders in Memphis in 2023"]) {
    const o = shadowAnswer(q, base);
    assert.ok(o.kind === "decline" && /one dataset at a time|one period at a time|full years/.test(o.explanation), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  // Codex staffing review 07: a count and a rate asked together are asked about; "per 1,000 per year" is a rate by year.
  const both = shadowAnswer("What is the total number of officers and rate per capita in Memphis in 2023?", base);
  assert.ok(both.kind === "decline" && /same figure throughout/.test(both.explanation), JSON.stringify(both).slice(0, 200));
  assert.deepEqual(hist("Police officers per 1,000 per year in Memphis from 2022 to 2023").delivered.table.rows, [["2022", 3.12], ["2023", 3.084]]);
  const both2 = shadowAnswer("Show the total number of police officers and per capita in Memphis in 2023", base);
  assert.ok(both2.kind === "decline" && /same figure throughout/.test(both2.explanation), JSON.stringify(both2).slice(0, 200));
  assert.deepEqual(hist("Police officers per 1,000 each year in Memphis from 2022 to 2023").delivered.table.rows, [["2022", 3.12], ["2023", 3.084]]);
  for (const q of ["Police staffing and aggravated assaults in Memphis in 2023", "Murders per sworn officer in Memphis in 2023"]) {
    const o = shadowAnswer(q, base);
    assert.ok(o.kind === "decline" && !/staffing:/.test(JSON.stringify(o)), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  // The staffing alone and the crime alone still answer.
  assert.deepEqual(hist("Police staffing in Memphis in 2023").delivered.table.rows, [[2510]]);
  assert.deepEqual(hist("murders in Memphis in 2023").delivered.table.rows, [[351]]);
  // Two rate bases, a base on something other than people, and a year to date are never answered as asked.
  for (const [q, re] of [["Police officers per 1,000 murders in Memphis in 2023", /one dataset at a time/], ["Police officers per 1,000 residents and per 100,000 residents in Memphis in 2023", /one rate base/],
    ["Police staffing in Memphis so far in 2023", /full years/]] as const) {
    const o = shadowAnswer(q, base);
    assert.ok(o.kind === "decline" && re.test(o.explanation), `${q}: ${JSON.stringify(o).slice(0, 300)}`);
  }
  for (const q of ["Show police staffing and robberies of civilian employees in Memphis in 2023", "Show police staffing and robberies against civilian employees in Memphis in 2023", "Robberies of sworn officers and police staffing in the 2 largest cities in 2023", "Robberies of police employees and police staffing in Memphis in 2023"]) {
    const o = shadowAnswer(q, base);
    assert.ok(!(o.kind === "historical" && o.question.measure.startsWith("staffing:")), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  for (const q of ["murders in Memphis per officer in 2023", "police officers killed and murders in Memphis in 2023", "murders and assaults on officers in Memphis in 2023", "murders in Memphis in 2023"]) {
    const o = shadowAnswer(q, base);
    assert.ok(!(o.kind === "historical" && o.question.measure.startsWith("staffing:")), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
}

// A state's city agencies ranked from Crime Index for one year (Jeff 2026-11-10, option A): ties at the cut all shown,
// agencies with no figure left out and named, the computed rate said, P08's floor in the SQL, the pre-1960 caveat.
{
  const rsql: string[] = [];
  // ori, name, population, total, capita
  const TX1950: unknown[][] = [["TXHPD0000", "Houston", 596163, 91, 15.3], ["TXDPD0000", "Dallas", 434462, 59, 13.6], ["TX2201200", "Fort Worth", 278778, 48, 17.2],
    ["TX0000001", "Abilene", 45570, 48, null], ["TX0000002", "Tyler", 38968, null, null], ["TX0000003", "Laredo", 51910, null, null]];
  const rexec = (sqlIn: string) => { const sql = plainSeries(sqlIn); rsql.push(sql); return /type = 'city'/.test(sql) && /year = 1950/.test(sql) ? TX1950 : []; };
  const r = answerHistoricalRanking({ measure: "murder", state: "TX", year: 1950, statistic: "count", direction: "top", limit: 3, minPopulation: null }, build, rexec);
  assert.ok(r.kind === "historical", JSON.stringify(r));
  if (r.kind === "historical") {
    assert.deepEqual(r.delivered.table.rows, [["Houston", 91], ["Dallas", 59], ["Abilene", 48], ["Fort Worth", 48]]);
    // A title that reads back the question (Jeff 2026-11-17), then plain notes, then the source.
    assert.equal(r.delivered.text[0], "Cities in Texas With the Most Murders, 1950");
    assert.equal(r.delivered.text[1], "The 4 cities with the most murders are shown.");
    assert.equal(r.delivered.text[2], "Cities are Crime Index's city agencies, whatever the agency.");
    assert.ok(r.delivered.text.includes("Abilene and Fort Worth tie for 3rd, so 4 agencies are shown."), JSON.stringify(r.delivered.text));
    assert.ok(r.delivered.text.includes("Laredo and Tyler aren't ranked because Crime Index has no murder figure for them in 1950."), JSON.stringify(r.delivered.text));
    assert.ok(r.delivered.text.includes("Ties are ordered by agency name."), JSON.stringify(r.delivered.text));
    assert.ok(!r.delivered.text.some((t) => /^(?:Ranked|Not ranked because)\b.*:/.test(t)), "no Label: lead-in is left");
    assert.ok(r.delivered.text.some((t) => /^Data before 1960 may reflect incomplete or limited reporting/.test(t)));
    assert.equal(r.delivered.text[r.delivered.text.length - 1], SRS_SOURCE);
    assert.equal(r.meaning.statistic, "rank");
    assert.match(rsql[0], /FROM read_parquet\('\/ci\/agency_crime\.parquet'\) WHERE state = 'TX' AND \(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 1950/);
  }
  // A rate: the published one, else the count per 100,000 of the published population (P75), said.
  const rr = answerHistoricalRanking({ measure: "murder", state: "TX", year: 1950, statistic: "rate", direction: "top", limit: 2, minPopulation: null }, build, rexec);
  assert.ok(rr.kind === "historical");
  if (rr.kind === "historical") {
    assert.deepEqual(rr.delivered.table.rows, [["Abilene", 105.3], ["Fort Worth", 17.2]]);
    const all = answerHistoricalRanking({ measure: "murder", state: "TX", year: 1950, statistic: "rate", direction: "bottom", limit: 10, minPopulation: null }, build, rexec);
    assert.ok(all.kind === "historical" && all.delivered.text.some((t) => /publishes no murder rate for Abilene in 1950; its rate is the count per 100,000/.test(t)), JSON.stringify(all));
    assert.ok(all.kind === "historical" && all.delivered.table.rows[0][0] === "Dallas");
  }
  // P08's floor is in the query; a year outside the build is declined with the span.
  rsql.length = 0;
  answerHistoricalRanking({ measure: "robbery", state: "CA", year: 1985, statistic: "count", direction: "bottom", limit: 20, minPopulation: 250000 }, build, rexec);
  assert.match(rsql[0], /AND population >= 250000/);
  const out = answerHistoricalRanking({ measure: "murder", state: "TX", year: 1925, statistic: "count", direction: "top", limit: 20, minPopulation: null }, build, rexec);
  assert.ok(out.kind === "historical-decline" && /cover 1930 through 2025, so 1925 is outside them/.test(out.explanation));
  // No 1960 caveat from 1960 on.
  const later = answerHistoricalRanking({ measure: "murder", state: "TX", year: 1950, statistic: "count", direction: "top", limit: 20, minPopulation: null }, { ...build, firstYear: 1930 }, rexec);
  assert.ok(later.kind === "historical");
  // The shadow: a ranking of a state's cities in a year before NIBRS's is Crime Index's; a NIBRS year never is.
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: rexec, historical: build };
  const viaShadow = shadowAnswer("Which Texas cities had the most murders in 1950?", base as never) as ShadowOutcome & { question?: { ranking?: unknown } };
  assert.ok(viaShadow.kind === "historical" && !!viaShadow.question?.ranking, JSON.stringify(viaShadow).slice(0, 300));
  // One city asked for, however the state is said (Codex ranking review 1): one row.
  for (const q of ["Which city in Texas had the most murders in 1950?", "Which city had the most murders in Texas in 1950?"]) {
    const one = shadowAnswer(q, base as never);
    assert.ok(one.kind === "historical" && one.delivered.table.rows.length === 1 && one.delivered.table.rows[0][0] === "Houston", `${q}: ${JSON.stringify(one).slice(0, 300)}`);
  }
  // Jeff 2026-11-10, ranking decision 3: Part I city rankings in NIBRS years are Crime Index's too.
  rsql.length = 0;
  shadowAnswer("Which Texas cities had the most murders in 2024?", base as never);
  assert.ok(rsql.some((s) => /agency_crime\.parquet'\) WHERE state = 'TX' AND \(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2024/.test(s)), rsql.join("\n"));
}
// The nation's cities, every agency, and the states (Jeff 2026-11-10, ranking decisions 1-5).
{
  const rsql: string[] = [];
  const US: unknown[][] = [["ILCPD0000", "Chicago", 2_700_000, 461, 17.1, "IL"], ["NY0303000", "New York City", 8_300_000, 356, 4.3, "NY"],
    ["TXHPD0000", "Houston", 2_300_000, 334, 14.5, "TX"], ["OHCOP0000", "Columbus", 900_000, 120, 13.3, "OH"], ["GACPD0000", "Columbus", 200_000, 40, 20, "GA"]];
  const ST: unknown[][] = [["LA", "Louisiana", 4_600_000, 760, 16.5, "LA"], ["MS", "Mississippi", 2_900_000, 420, 14.4, "MS"], ["AL", "Alabama", 5_000_000, 600, 12, "AL"]];
  const rexec = (sqlIn: string) => { const sql = plainSeries(sqlIn); rsql.push(sql); return /state_crime/.test(sql) ? ST : /agency_crime/.test(sql) ? US : []; };
  // The nation's cities: named with their state, so two Columbuses stay apart; no state in the query.
  const us = answerHistoricalRanking({ measure: "murder", state: "US", year: 2024, statistic: "count", direction: "top", limit: 3, minPopulation: 250000, floorAsked: true }, build, rexec);
  assert.ok(us.kind === "historical", JSON.stringify(us));
  if (us.kind === "historical") {
    assert.deepEqual(us.delivered.table.rows, [["Chicago, IL", 461], ["New York City, NY", 356], ["Houston, TX", 334]]);
    // The floor the question carried is in the title; a default floor (not asked) is a note instead.
    assert.equal(us.delivered.text[0], "Cities With the Most Murders, Population 250,000 or More, 2024");
    assert.match(rsql[0], /agency_crime\.parquet'\) WHERE \(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2024 AND population >= 250000/);
  }
  // Rankings group B: several measures in one table, sorted by the first.
  {
    const mexec = (sql: string) => /SELECT ori, robbery_total/.test(sql)
      ? [["ILCPD0000", 9000, 330, 2_700_000], ["NY0303000", 12000, 144, 8_300_000], ["TXHPD0000", 8000, 350, 2_300_000]]
      : US;
    const multi = answerHistoricalRanking({ measure: "murder", state: "US", year: 2024, statistic: "rate", direction: "top", limit: 3, minPopulation: 100000, more: ["robbery"] }, build, mexec);
    assert.ok(multi.kind === "historical", JSON.stringify(multi));
    if (multi.kind === "historical") {
      assert.equal(multi.delivered.table.columns.length, 3, "one extra column per extra measure");
      assert.equal(multi.delivered.table.rows[0].length, 3);
      assert.equal(multi.delivered.table.rows[0][0], "Columbus, GA", "sorted by the first measure's rate");
      assert.match(multi.delivered.text[0], /Murder Rate and Robbery Rate/);
      const chi = multi.delivered.table.rows.find((r) => r[0] === "Chicago, IL");
      assert.equal(chi?.[2], 330);
    }
  }
  // Review 419 item 5: an agency with no row for the further crime is left blank and said.
  {
    const nexec = (sql: string) => /SELECT ori, robbery_total/.test(sql) ? [["ILCPD0000", 9000, 330, 2_700_000], ["NY0303000", 12000, 144, 8_300_000]] : US;
    const gap = answerHistoricalRanking({ measure: "murder", state: "US", year: 2024, statistic: "rate", direction: "top", limit: 3, minPopulation: 100000, more: ["robbery"] }, build, nexec);
    assert.ok(gap.kind === "historical" && gap.delivered.table.rows.some((r) => r[2] === null), JSON.stringify(gap).slice(0, 300));
    if (gap.kind === "historical") assert.ok(gap.delivered.text.some((t) => /(?:One agency has|\d+ agencies have) no figure for that crime in 2024; (?:its cell is|their cells are) left blank\./.test(t)), JSON.stringify(gap.delivered.text));
    // Review 419 item 1: a crime named alone is the count, with the rate offered.
    const places0 = loadPlaceIndex();
    const b0 = { noDefaults: true, places: places0, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: rexec, historical: build };
    const alone = shadowAnswer("Which cities have the highest murder in 2024?", b0 as never);
    assert.ok(alone.kind === "historical" && alone.question.statistic === "count" && alone.delivered.text.some((t) => /Ask for the rate/.test(t)), JSON.stringify(alone).slice(0, 400));
    const most = shadowAnswer("Which cities have the most murders in 2024?", b0 as never);
    assert.ok(most.kind === "historical" && !most.delivered.text.some((t) => /Ask for the rate/.test(t)), "a count word needs no offer: " + JSON.stringify((most as any).delivered.text));
    const rated = shadowAnswer("Which cities have the highest murder rate in 2024?", b0 as never);
    assert.ok(rated.kind === "historical" && rated.question.statistic === "rate" && !rated.delivered.text.some((t) => /Ask for the rate/.test(t)));
    // Review 419 item 3: "min 30 murders" on a rate ranking is never a population of 30, nor a count table.
    const minRate = shadowAnswer("Top 10 cities by murder rate, min 30 murders in 2024", b0 as never);
    assert.ok(minRate.kind === "decline" && /minimum number of murders/.test(minRate.explanation), JSON.stringify(minRate).slice(0, 300));
    const pop5k = shadowAnswer("cities with min 5,000 residents by murder count in 2024", b0 as never);
    assert.ok(pop5k.kind === "historical" && !/minimum number of murders/.test(JSON.stringify(pop5k)), "a stated population stays a population floor");
    // Review 419 item 6: a several-crimes ranking that cannot be built is declined with its reason, never one crime with the others dropped.
    const st = shadowAnswer("Which states have the highest murder rate and robbery rate in 2024?", b0 as never);
    assert.ok(st.kind === "decline" && /^States are ranked one crime at a time\./.test(st.explanation) && /murder/.test(st.detail ?? "") && /robbery/.test(st.detail ?? ""), "states: a decline that says why and names both crimes: " + JSON.stringify(st).slice(0, 400));
    const mc = shadowAnswer("Top 10 cities by murder rate and robbery rate in 2021 to 2024", b0 as never);
    assert.ok(mc.kind === "decline" && /^A ranking with several crimes side by side is built for Historical/.test(mc.explanation) && /for one year/.test(mc.explanation), "several years of several crimes: declined with its reason, never one crime: " + JSON.stringify(mc).slice(0, 400));
  }
  // A floor with no number to show (PR 507): capped, said in the title and a note; "Over" for a strict >.
  const cap = answerHistoricalRanking({ measure: "murder", state: "US", year: 2024, statistic: "count", direction: "top", limit: 3, minPopulation: 50001, floorAsked: true, floorOver: true, floorCapped: true }, build, rexec);
  assert.ok(cap.kind === "historical", JSON.stringify(cap));
  if (cap.kind === "historical") {
    assert.equal(cap.delivered.text[0], "Cities With the Most Murders, Population Over 50,000, Top 3 of 5 Agencies, 2024");
    assert.ok(cap.delivered.text.includes("The 3 cities with the most murders are shown. Asking for all of them shows every row."), JSON.stringify(cap.delivered.text));
  }
  // Asked for all of them: no cap, no note.
  const nocap = answerHistoricalRanking({ measure: "murder", state: "US", year: 2024, statistic: "count", direction: "top", limit: 100000, minPopulation: 50000, floorAsked: true, floorCapped: false }, build, rexec);
  assert.ok(nocap.kind === "historical" && nocap.delivered.table.rows.length === 5 && !/Top \d+ of/.test(nocap.delivered.text[0]) && !nocap.delivered.text.some((t) => /shows every row/.test(t)), JSON.stringify(nocap));
  // Every agency, city and county: no type in the query.
  rsql.length = 0;
  answerHistoricalRanking({ measure: "murder", state: "CA", year: 2020, statistic: "count", direction: "top", limit: 10, minPopulation: null, entity: "agency" }, build, rexec);
  assert.match(rsql[0], /WHERE state = 'CA' AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2020 ORDER BY ori/);
  // The states: 1960 on, without DC.
  rsql.length = 0;
  const st = answerHistoricalRanking({ measure: "murder", state: "US", year: 2022, statistic: "rate", direction: "top", limit: 1, minPopulation: null, entity: "state" }, build, rexec);
  assert.ok(st.kind === "historical" && JSON.stringify(st.delivered.table.rows) === '[["Louisiana",16.5]]', JSON.stringify(st));
  assert.match(rsql[0], /state_crime\.parquet'\) WHERE year = 2022 AND state <> 'DC'/);
  if (st.kind === "historical") assert.ok(st.delivered.text.some((t) => /the District of Columbia is not a state/.test(t)));
  const early = answerHistoricalRanking({ measure: "murder", state: "US", year: 1958, statistic: "rate", direction: "top", limit: 1, minPopulation: null, entity: "state" }, build, rexec);
  assert.ok(early.kind === "historical-decline" && /cover 1960 through/.test(early.explanation));
  // Through the shadow: states ranked need no place; "big cities" with none are the nation's of 250,000 or more.
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: rexec, historical: build };
  const s1 = shadowAnswer("Which state had the highest murder rate in 2022", base as never);
  assert.ok(s1.kind === "historical" && s1.delivered.table.rows[0][0] === "Louisiana", JSON.stringify(s1).slice(0, 300));
  rsql.length = 0;
  const big = shadowAnswer("Which big cities had the most murders in 2024?", base as never);
  assert.ok(big.kind === "historical" && rsql.some((s) => /\(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2024 AND population >= 250000/.test(s)), JSON.stringify(big).slice(0, 300));
  rsql.length = 0;
  shadowAnswer("Big cities with most murder victims in 2024", base as never);
  assert.ok(rsql.some((s) => /population >= 250000/.test(s)), "murder victims are the murders a ranking counts");
}
// "The N largest cities" (Jeff 2026-11-10, ranking decisions 1-2): the N city agencies by the population published for
// the last year asked, largest first, and their figure each year; never a national or state total in their place.
{
  const ssql: string[] = [];
  const SET: unknown[][] = [["NY0303000", "New York City", "NY", 8_300_000], ["CA0194200", "Los Angeles", "CA", 3_800_000]];
  const VALS: unknown[][] = [["NY0303000", 2023, 391, 4.7, 8_300_000], ["NY0303000", 2024, 356, null, 8_300_000], ["CA0194200", 2024, 268, 7, 3_800_000]];
  const sexec = (sql: string) => { ssql.push(sql); return /ORDER BY population DESC/.test(sql) ? SET : /ori IN/.test(sql) ? VALS : []; };
  const one = answerHistoricalSet({ measure: "murder", state: "US", from: 2024, to: 2024, statistic: "count", n: 2 }, build, sexec);
  assert.ok(one.kind === "historical", JSON.stringify(one));
  if (one.kind === "historical") {
    assert.deepEqual(one.delivered.table.rows, [["New York City, NY", 356], ["Los Angeles, CA", 268]]);
    assert.equal(one.delivered.text[0], "The 2 largest cities in the United States by population (2024): murders, 2024.");
    assert.match(ssql[0], /WHERE \(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2024 AND population IS NOT NULL\), cut AS \(SELECT population FROM c ORDER BY population DESC LIMIT 1 OFFSET 1\)/);
  }
  // Several years: one row a city a year; a year with no figure is blank and said; the rate is computed where none is published.
  const two = answerHistoricalSet({ measure: "murder", state: "US", from: 2023, to: 2024, statistic: "rate", n: 2 }, build, sexec);
  assert.ok(two.kind === "historical");
  if (two.kind === "historical") {
    assert.deepEqual(two.delivered.table.rows, [["New York City, NY", "2023", 4.7], ["New York City, NY", "2024", 4.3], ["Los Angeles, CA", "2023", null], ["Los Angeles, CA", "2024", 7]]);
    assert.ok(two.delivered.text.some((t) => /A blank means Crime Index has no murder rate/.test(t)));
    assert.ok(two.delivered.text.some((t) => /the rate is the count per 100,000/.test(t)));
  }
  // A state's: the state in the query.
  ssql.length = 0;
  answerHistoricalSet({ measure: "robbery", state: "TX", from: 2023, to: 2023, statistic: "count", n: 5 }, build, sexec);
  assert.match(ssql[0], /WHERE state = 'TX' AND \(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2023/);
  assert.ok(answerHistoricalSet({ measure: "murder", state: "US", from: 2026, to: 2026, statistic: "count", n: 5 }, build, sexec).kind === "historical-decline");
  // Through the shadow: the set is read, the place is the nation or the state named, and nothing else answers in its place.
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: sexec, historical: build };
  for (const [q, n] of [["murder rate for the 10 largest cities in 2024", 10], ["Murder counts for the four largest U.S. cities, 2010-2024", 4], ["the 20 most populous cities ranked by their 2024 murder rate", 20]] as const) {
    assert.equal(readQuestion(q, 2026, "2026-09").largestSet, n, q);
  }
  ssql.length = 0;
  const viaShadow = shadowAnswer("murder rate for the 2 largest cities in 2024", base as never);
  assert.ok(viaShadow.kind === "historical" && ssql.some((x) => /OFFSET 1\)/.test(x)), JSON.stringify(viaShadow).slice(0, 300));
  const tx = shadowAnswer("murders for the 5 largest Texas cities in 2023", base as never);
  assert.ok(ssql.some((x) => /state = 'TX' AND \(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2023/.test(x)), JSON.stringify(tx).slice(0, 300));
  const ask = shadowAnswer("Compare violent crime rates in the 5 biggest Texas cities", base as never);
  assert.ok(ask.kind === "clarify" && ask.about === "which period", JSON.stringify(ask).slice(0, 300));
  for (const q of ["Show me the homicide rate for the 100 largest US cities in 2026", "drug arrests in the 10 largest cities in 2024"]) {
    const o = shadowAnswer(q, base as never);
    assert.ok(!["historical", "current", "srs", "answer"].includes(o.kind), `${q}: never a total in the set's place: ${JSON.stringify(o).slice(0, 200)}`);
  }
}
// Rankings and sets past Crime Index's last year from Current Trends' sample agencies (Jeff 2026-11-10, decisions 1, 4):
// January through the latest month, only agencies with every month ranked, the population of the latest month, said.
{
  const csql: string[] = [];
  const cb: CurrentBuild = { root: "/ct", release: "ct-test", firstMonth: "2025-01", lastMonth: "2026-08", finalFirstMonth: "2017-01" };
  // ori, name, state, pop (latest month), total, months known
  const ROWS: unknown[][] = [["TXDPD0000", "Dallas", "TX", 1_300_000, 89, 8], ["TXHPD0000", "Houston", "TX", 2_400_000, 120, 7], ["TXSPD0000", "San Antonio", "TX", 1_500_000, 58, 8]];
  const cexec = (sql: string) => { csql.push(sql); return ROWS; };
  const r = answerCurrentRanking({ measure: "murder", state: "TX", from: "2026-01", to: "2026-08", statistic: "count", pick: { kind: "rank", direction: "top", limit: 20 },
    minPopulation: null, entity: "city" }, cb, "/ci", cexec, rankAgencies);
  assert.ok(r.kind === "current", JSON.stringify(r));
  if (r.kind === "current") {
    assert.deepEqual(r.delivered.table.rows, [["Dallas", 89], ["San Antonio", 58]]);
    assert.equal(r.delivered.text[0], "Cities in Texas With the Most Murders, Year to Date 2026");
    assert.ok(r.delivered.text.includes("The 2 cities with the most murders are shown, January 2026 through August 2026."), JSON.stringify(r.delivered.text));
    assert.ok(r.delivered.text.includes("Houston isn't ranked because a month is missing."), JSON.stringify(r.delivered.text));
    assert.ok(r.delivered.text.some((t) => /Only Current Trends' sample agencies are included/.test(t)));
    assert.match(csql[0], /WHERE sample AND year \* 100 \+ month BETWEEN 202601 AND 202608 AND state = 'TX'/);
    assert.match(csql[0], /agency_crime\.parquet'\)\) SELECT .* WHERE \(n\.type = 'city' OR n\.ori IN \('FL0160000'\)\)/);
  }
  // The largest cities (a set by population): a title that reads the question back, then plain notes; no "Label:" lead-in is left.
  const big = answerCurrentRanking({ measure: "murder", state: "TX", from: "2026-01", to: "2026-08", statistic: "count", pick: { kind: "largest", n: 2 },
    minPopulation: null, entity: "city" }, cb, "/ci", cexec, rankAgencies);
  assert.ok(big.kind === "current", JSON.stringify(big));
  if (big.kind === "current") {
    assert.equal(big.delivered.text[0], "Texas Murder Count by City, 2 Largest Cities, Year to Date 2026");
    assert.ok(big.delivered.text.includes("The cities are the 2 largest in Current Trends' sample by population (August 2026), January 2026 through August 2026."), JSON.stringify(big.delivered.text));
    assert.ok(!big.delivered.text.some((t) => /^(?:Ranked|Not ranked because|Blank because)\b.*:/.test(t)), "no Label: lead-in is left");
  }
  // The nation after the comma is "United States", not "The United States".
  const nat = answerCurrentRanking({ measure: "murder", state: "US", from: "2026-01", to: "2026-08", statistic: "rate", pick: { kind: "rank", direction: "top", limit: 2 },
    minPopulation: 250000, floorAsked: true, entity: "city" }, cb, "/ci", cexec, rankAgencies);
  assert.ok(nat.kind === "current", JSON.stringify(nat));
  if (nat.kind === "current") assert.equal(nat.delivered.text[0], "Cities With the Highest Murder Rates, Population 250,000 or More, Year to Date 2026");
  // A rate: per 100,000 of the latest month's population, not scaled to a full year.
  const rr =answerCurrentRanking({ measure: "murder", state: "TX", from: "2026-01", to: "2026-08", statistic: "rate", pick: { kind: "rank", direction: "top", limit: 1 },
    minPopulation: null, entity: "city" }, cb, "/ci", cexec, rankAgencies);
  assert.ok(rr.kind === "current" && JSON.stringify(rr.delivered.table.rows) === '[["Dallas",6.8]]' && rr.delivered.text.some((t) => /not scaled to a full year/.test(t)), JSON.stringify(rr));
  // The set: the largest by population, Houston blank (a month missing), said.
  const st = answerCurrentRanking({ measure: "murder", state: "TX", from: "2026-01", to: "2026-08", statistic: "count", pick: { kind: "largest", n: 2 },
    minPopulation: null, entity: "city" }, cb, "/ci", cexec, rankAgencies);
  assert.ok(st.kind === "current" && JSON.stringify(st.delivered.table.rows) === '[["Houston",null],["San Antonio",58]]', JSON.stringify(st));
}
// Codex rankings review 01: the set and the ranking never drop what was asked.
{
  const xsql: string[] = [];
  const TIE: unknown[][] = [["A1", "Alpha", "TX", 500_000], ["B1", "Beta", "TX", 400_000], ["C1", "Gamma", "TX", 400_000]];
  const xexec = (sql: string) => { xsql.push(sql); return /ORDER BY population DESC, name$/.test(sql) ? TIE : []; };
  // 01.4: cities tied at the Nth population are all in the set, said.
  const tied = answerHistoricalSet({ measure: "murder", state: "TX", from: 2024, to: 2024, statistic: "count", n: 2 }, build, xexec);
  assert.ok(tied.kind === "historical" && tied.delivered.table.rows.length === 3 && tied.delivered.text.some((t) => /2 cities tie at the 2nd largest population, so 3 are shown/.test(t)), JSON.stringify(tied));
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: xexec, historical: build };
  // 01.1: a unit Crime Index doesn't count, and 01.2: a region or "combined", keep their own paths (never a set answer).
  for (const q of ["robbery victims in the 5 largest Texas cities in 2024", "murders for the 5 largest Texas cities in 2024 combined", "murders for the 5 largest cities in the Northeast in 2024"]) {
    const o = shadowAnswer(q, base as never);
    assert.notEqual(o.kind, "historical", `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  // 01.3: "so far in 2025" is never Crime Index's full year.
  xsql.length = 0;
  const ytd = shadowAnswer("Which Texas cities had the most murders so far in 2025?", base as never);
  assert.ok(ytd.kind !== "historical" && !xsql.some((x) => /agency_crime\.parquet'\) WHERE state = 'TX' AND \(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\) AND year = 2025/.test(x)), JSON.stringify(ytd).slice(0, 200));
}
// Jeff 2026-11-10: the Jacksonville Sheriff's Office is the city of Jacksonville; empty duplicate city rows are dropped.
{
  const jsql: string[] = [];
  const jexec = (sql: string) => { jsql.push(sql); return []; };
  answerHistoricalRanking({ measure: "murder", state: "FL", year: 2024, statistic: "count", direction: "top", limit: 5, minPopulation: null }, build, jexec);
  assert.match(jsql[0], /CASE WHEN ori = 'FL0160000' THEN 'Jacksonville' ELSE name END/);
  assert.match(jsql[0], /\(type = 'city' OR ori IN \('FL0160000'\)\) AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200'\)/);
}
// Jeff 2026-11-10: a rate ranking with no population named ranks agencies of 100,000 or more, said (counts: no floor);
// a bare "top N cities" is the N largest, said.
{
  const fsql: string[] = [];
  const fexec = (sql: string) => { fsql.push(sql); return [["X1", "Alpha", 200_000, 10, 5, "TX"]]; };
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: fexec, historical: build };
  const rate = shadowAnswer("Which Texas cities had the highest murder rate in 2024?", base as never);
  assert.ok(fsql.some((x) => /population >= 100000/.test(x)) && rate.kind === "historical" && rate.delivered.text.includes("No population was given, so rates are ranked among agencies of 100,000 or more."), JSON.stringify(rate).slice(0, 300));
  fsql.length = 0;
  shadowAnswer("Which Texas cities had the most murders in 2024?", base as never);
  assert.ok(!fsql.some((x) => /population >= /.test(x)), "a count ranking has no floor");
  fsql.length = 0;
  shadowAnswer("which cities in Texas (min 250k) had the highest murder rate in 2024?", base as never);
  assert.ok(!fsql.some((x) => /population >= 100000/.test(x)), "a population named overrides the default");
  // "top 100 U.S. cities" (no "by") is the 100 largest; "top 10 cities by murder" ranks by murder.
  assert.equal(readQuestion("Homicide rate for top 100 U.S. cities in 2024", 2026, "2026-09").largestSet, 100);
  assert.equal(readQuestion("Homicide rate for top 100 U.S. cities in 2024", 2026, "2026-09").topAsLargest, "top 100 U.S. cities");
  assert.equal(readQuestion("top 10 cities by murder in Texas 2024", 2026, "2026-09").largestSet, null);
  assert.equal(readQuestion("top 10 cities with the highest murder rate in 2024", 2026, "2026-09").largestSet, null);
  // Picked by something else: not the N largest; a change asked of the N largest: still them (Codex job-S review 01).
  assert.equal(readQuestion("show me the top 10 cities over 250000 people with the slowest decline in violent crime since 2020", 2026, "2026-09").largestSet, null);
  assert.equal(readQuestion("Show the homicide change from 2024 to 2025 in the top 100 cities", 2026, "2026-09").largestSet, 100);
  // "Top 25 cities for murder rate": ranked by it, not the 25 largest (job S2).
  assert.equal(readQuestion("Top 25 cities for murder rate in 2024", 2026, "2026-09").largestSet, null);
  // "Sort by year" orders rows; "sort them by homicide rate" ranks (Codex rankings review 09.1).
  assert.ok(!/ranked by/.test(readQuestion("Homicides in the four largest cities in 2024, sort by year", 2026, "2026-09").text));
  assert.ok(/ranked by/.test(readQuestion("make a list of the 20 most populous cities and sort them by 2026 homicide rate", 2026, "2026-09").text));
  // "By" a crime after a place or a year still ranks by it (Codex rankings review 03.1).
  assert.equal(readQuestion("top 10 cities in Texas by murder in 2024", 2026, "2026-09").largestSet, null);
  assert.equal(readQuestion("top 10 cities in 2024 by murder rate", 2026, "2026-09").largestSet, null);
  assert.equal(readQuestion("top 10 cities by population murder rate 2024", 2026, "2026-09").largestSet, 10);
}
// Census regions from Crime Index (bad-declines plan item 8): the region's cities ranked; its yearly total the sum of
// its states, a year counted only when every state has a figure; DC said for the South.
{
  const gsql: string[] = [];
  const MW = ["IL", "IN", "MI", "OH", "WI", "IA", "KS", "MN", "MO", "NE", "ND", "SD"];
  const gexec = (sql: string) => { gsql.push(sql); return /state_crime/.test(sql) ? [[2023, 1000, 10_000_000, 12, 12, 12], [2024, 900, 10_000_000, 11, 12, 12]] : []; };
  answerHistoricalRanking({ measure: "murder", state: "US", year: 2024, statistic: "rate", direction: "top", limit: 20, minPopulation: 100000, region: { name: "the Midwest", states: MW } }, build, gexec);
  assert.match(gsql[0], /WHERE state IN \('IL', 'IN', 'MI', 'OH', 'WI', 'IA', 'KS', 'MN', 'MO', 'NE', 'ND', 'SD'\) AND \(type = 'city'/);
  const g = answerHistoricalRegion({ measure: "robbery", region: { name: "the Midwest", states: MW }, from: 2023, to: 2024, statistic: "count", byYear: true }, build, gexec);
  assert.ok(g.kind === "historical" && JSON.stringify(g.delivered.table.rows) === '[["2023",1000],["2024",null]]', JSON.stringify(g));
  if (g.kind === "historical") assert.ok(g.delivered.text.some((t) => /A blank year is one in which a state of the region has no figure/.test(t)));
  const south = answerHistoricalRegion({ measure: "robbery", region: { name: "the South", states: ["DC", "TX"] }, from: 2023, to: 2023, statistic: "rate", byYear: false },
    build, () => [[2023, 100, 1_000_000, 1, 1, 1]]);
  assert.ok(south.kind === "historical" && JSON.stringify(south.delivered.table.rows) === "[[10]]" && south.delivered.text.some((t) => /District of Columbia isn't in the state totals/.test(t)), JSON.stringify(south));
  // Through the shadow: a region's city ranking and total, never the nation's.
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: gexec, historical: build };
  gsql.length = 0;
  shadowAnswer("Which Midwest cities had the highest murder rate in 2024?", base as never);
  assert.ok(gsql.some((x) => /state IN \('IL'.*population >= 100000/.test(x)), gsql.join("\n"));
  gsql.length = 0;
  const tot = shadowAnswer("robberies in the Midwest by year from 2023 to 2024", base as never);
  assert.ok(tot.kind === "historical" && gsql.some((x) => /state_crime.*state IN \('IL'/.test(x)), JSON.stringify(tot).slice(0, 200));
}
// Rankings PR B (Jeff 2026-11-10): counties ranked by their own agency; county-wide sums (P70, 2017 on); "where does X rank".
{
  const sql: string[] = [];
  const ex = (rows: (s: string) => unknown[][]) => (s: string) => { sql.push(s); return rows(s); };
  // Counties: Crime Index's county agencies, the consolidated sheriff counted as its city left out; cities said not included.
  const c = answerHistoricalRanking({ measure: "murder", state: "TX", year: 2023, statistic: "count", direction: "top", limit: 2, minPopulation: null, entity: "county" }, build,
    ex(() => [["TX1010000", "Harris County", 2_000_000, 121, 6, "TX"], ["TX0150000", "Bexar County", 500_000, 13, 2.6, "TX"]]));
  assert.ok(c.kind === "historical" && c.delivered.text.some((t) => /cities in the county are not included/.test(t)), JSON.stringify(c));
  assert.match(sql[sql.length - 1], /type = 'county' AND ori NOT IN \('FL0160200', 'MO0956800', 'KY0560200', 'FL0160000'\)/);
  // County-wide: the reporting members summed, listed, the share said, non-reporters not estimated; 2017 on only.
  const cw = answerCountywide({ measure: "murder", countyOri: "CA0150000", countyName: "Kern County", state: "CA", from: 2024, to: 2024, statistic: "count", byYear: false, canonicalRoot: "/nb" }, build,
    ex(() => [[2024, "CA0150000", "Kern County", 300_000, 40], [2024, "CA0150100", "Bakersfield", 400_000, 28], [2024, "CA0150200", "Arvin", 20_000, null]]));
  assert.ok(cw.kind === "historical" && JSON.stringify(cw.delivered.table.rows) === "[[68]]", JSON.stringify(cw));
  if (cw.kind === "historical") {
    assert.ok(cw.delivered.text.some((t) => /^2 of 3 agencies in the county reported, covering 97\.2% of the people in the agencies' areas with a population.*: Kern County, Bakersfield\.$/.test(t)), JSON.stringify(cw.delivered.text));
    assert.ok(cw.delivered.text.some((t) => /2017 on/.test(t)) && cw.delivered.text.some((t) => /not estimated/.test(t)));
    // A member with no figure is named (coordinator 2026-11-11).
    assert.ok(cw.delivered.text.includes("No figure: Arvin."), JSON.stringify(cw.delivered.text));
    // Every member, reporting or not, with its years, for the checker (job SB1).
    assert.deepEqual(cw.question.countywide?.members.map((m) => [m.ori, m.years]), [["CA0150000", [2024]], ["CA0150100", [2024]], ["CA0150200", [2024]]]);
  }
  assert.match(sql[sql.length - 1], /agency_fips_county.*WHERE ordinal = 1/);
  const early = answerCountywide({ measure: "murder", countyOri: "CA0150000", countyName: "Kern County", state: "CA", from: 2010, to: 2010, statistic: "count", byYear: false, canonicalRoot: "/nb" }, build, ex(() => []));
  assert.ok(early.kind === "historical-decline" && /2017 through/.test(early.explanation));
  // Where does X rank: the place out of how many, the two above and below; the size group or the state.
  const field: unknown[][] = [["A", "Alpha", 300_000, 50, 20, "NC"], ["B", "Beta", 290_000, 40, 15, "NC"], ["D", "Durham", 290_000, 30, 10.3, "NC"],
    ["E", "Epsilon", 260_000, 20, 8, "NC"], ["F", "Phi", 255_000, 10, 4, "NC"], ["G", "Gamma", 270_000, 5, 2, "NC"]];
  const pos = answerHistoricalPosition({ measure: "murder", ori: "D", label: "Durham, North Carolina", state: "NC", year: 2024, statistic: "rate", scope: "size" }, build,
    ex((s2) => (/^SELECT population/.test(s2) ? [[290_000]] : field)));
  assert.ok(pos.kind === "historical", JSON.stringify(pos));
  if (pos.kind === "historical") {
    assert.equal(pos.delivered.text[0], "Where Durham Ranks on 2024 Murder Rate Among U.S. Cities");
    assert.equal(pos.delivered.text[1], "Durham, North Carolina ranks 3rd of 6 U.S. cities of 250,000 or more (the FBI's population group Durham, North Carolina is in) by murder rate in 2024; 1st is the highest.");
    assert.equal(pos.delivered.text[2], "It is shown with the two cities above and the two below; ties share a place and are ordered by name.");
    assert.deepEqual(pos.delivered.table.rows.map((r) => r[1]), ["Alpha, NC", "Beta, NC", "Durham, NC", "Epsilon, NC", "Phi, NC"]);
    assert.ok(sql.some((x) => /population >= 250000 ORDER BY ori/.test(x)));
  }
  answerHistoricalPosition({ measure: "murder", ori: "D", label: "Durham, North Carolina", state: "NC", year: 2024, statistic: "rate", scope: "state" }, build, ex((s2) => (/^SELECT population/.test(s2) ? [[290_000]] : field)));
  assert.ok(sql.some((x) => /state = 'NC' AND \(population >= 100000 OR ori = 'D'\)/.test(x)));
}
// Codex rankings-B review 01: county-wide wording, qualifiers, rates with a missing population, Nebraska, yearly members.
{
  assert.equal(readQuestion("All agencies in Kern County, California murders in 2024", 2026, "2026-09").countywide, true);
  assert.equal(readQuestion("murders across all agencies in Texas in 2024", 2026, "2026-09").countywide, false);
  const sql: string[] = [];
  const ex = (rows: unknown[][]) => (s2: string) => { sql.push(s2); return rows; };
  // A rate needs every reporting member's population.
  const r1 = answerCountywide({ measure: "murder", countyOri: "CA0150000", countyName: "Kern County", state: "CA", from: 2024, to: 2024, statistic: "rate", byYear: false, canonicalRoot: "/nb" }, build,
    ex([[2024, "A", "Kern County", 100_000, 10], [2024, "B", "Bakersfield", null, 90]]));
  assert.ok(r1.kind === "historical" && JSON.stringify(r1.delivered.table.rows) === "[[null]]", JSON.stringify(r1));
  // Nebraska's batch headers are filed under NB too.
  answerCountywide({ measure: "murder", countyOri: "NB0280000", countyName: "Douglas County", state: "NE", from: 2024, to: 2024, statistic: "count", byYear: false, canonicalRoot: "/nb" }, build, ex([]));
  assert.match(sql[sql.length - 1], /state_abbr IN \('NE', 'NB'\)/);
  // Several years: each year's reporting agencies and share.
  const r2 = answerCountywide({ measure: "murder", countyOri: "CA0150000", countyName: "Kern County", state: "CA", from: 2023, to: 2024, statistic: "count", byYear: true, canonicalRoot: "/nb" }, build,
    ex([[2023, "A", "Kern County", 100_000, 10], [2024, "A", "Kern County", 100_000, 12], [2024, "B", "Bakersfield", 300_000, null]]));
  assert.ok(r2.kind === "historical" && r2.delivered.text.some((t) => /^2023: 1 of 1 agencies reported/.test(t)) && r2.delivered.text.some((t) => /^2024: 1 of 2 agencies reported, covering 25%/.test(t)), JSON.stringify(r2));
  // A region's rate needs every state's population.
  const r3 = answerHistoricalRegion({ measure: "robbery", region: { name: "the West", states: ["CA", "OR"] }, from: 2023, to: 2023, statistic: "rate", byYear: false }, build, () => [[2023, 100, 1_000_000, 2, 2, 1]]);
  assert.ok(r3.kind === "historical" && JSON.stringify(r3.delivered.table.rows) === "[[null]]", JSON.stringify(r3));
  // Through the shadow: county-wide population and the position's year to date or another scale are never answered.
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: () => [[500_000]], historical: build };
  assert.notEqual(shadowAnswer("Countywide population in Kern County, California in 2024", base as never).kind, "historical");
  for (const q of ["Where does Durham rank in murder rate so far in 2025 nationally?", "Where does Durham rank in murder rate per 1,000 in 2024 nationally?"]) {
    const o = shadowAnswer(q, base as never) as { kind: string; delivered?: { text: string[] } };
    assert.ok(!(o.kind === "historical" && /\bRanks on\b/.test(o.delivered?.text[0] ?? "")), `${q}: ${JSON.stringify(o).slice(0, 200)}`);
  }
  // "Where does X stand on ..." is "where does X rank in ..." (Jeff 2026-11-17, P132): the same reading, the same answer or ask.
  const concepts = (q: string) => readQuestion(q, 2026, "2026-09").ledger.parts.filter((p) => p.state !== "context").map((p) => `${p.concept}:${p.state}`).sort().join();
  assert.equal(concepts("Where does Houston stand on murder rate in 2024 in the state?"), concepts("Where does Houston rank in murder rate in 2024 in the state?"));
  assert.equal(concepts("where does houston stand on murder rate 2024"), concepts("where does houston rank in murder rate 2024"));
  const field2: unknown[][] = [["TXHPD0000", "Houston", 2_300_000, 334, 14.5, "TX"], ["TXDPD0000", "Dallas", 1_300_000, 181, 13.9, "TX"], ["TX0000001", "Beaumont", 110_000, 14, 12.7, "TX"]];
  const standBase = { ...base, execute: (s2: string) => (/^SELECT population/.test(s2) ? [[2_300_000]] : field2) };
  const asRank = shadowAnswer("Where does Houston rank in murder rate in 2024 in the state?", standBase as never) as { kind: string; delivered?: unknown };
  const asStand = shadowAnswer("Where does Houston stand on murder rate in 2024 in the state?", standBase as never) as { kind: string; delivered?: unknown };
  assert.equal(asRank.kind, "historical", JSON.stringify(asRank).slice(0, 200));
  assert.deepEqual(asStand, asRank, "stand on reads as rank");
  // With no scope named it asks, as "rank" does; and it never reads as the position when more is asked ("compared to Dallas").
  const noScope = shadowAnswer("where does houston stand on murder rate 2024", standBase as never) as { kind: string };
  const noScopeRank = shadowAnswer("where does houston rank on murder rate 2024", standBase as never) as { kind: string };
  assert.equal(noScope.kind, noScopeRank.kind);
}
// Engine 2, rules 1 and 3 (Jeff 2026-11-12): a rate for a group of people (D03) and what the data doesn't record are declined
// in plain words before any place, period or crime is asked; counts and shares by group, and place names, still answer.
{
  const places = loadPlaceIndex();
  const base = { noDefaults: true, places, release: { id: "t", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" }, target: { root: "/b", builtYears: [2023] }, execute: () => [], historical: build };
  const GROUP = /^Rates are available for places, not for groups of people\./;
  for (const q of ["show me the crime rate for 18 to 25 year olds", "How do juvenile crime rates compare to criminal rates", "homicide rates for gender and race", "violent crime rates by race 2006 to 2026",
    "How do juvenile arrest rates compare to adult rates", "compare the rate of violent victimization for males and females from 1995 to 2013", "Can you show me the national female arrest rate for simple assault over time please",
    "what is the homicide victimization rate for women by year?", "show the shoplifting rate by race of offender for 2019 and 2023", "show the shoplifting rate since 2010 by race of offender",
    "Black female murder victim rate per 100K Black women", "murder rates by race and sex per 100000", "murders per 10,000 Black residents", "homicide rates by gender and race",
    "Population by race and sex and rate per 100000", "i want ir in per capita seperated by race and sex"]) {
    const o = shadowAnswer(q, base as never) as { kind: string; explanation?: string };
    assert.ok(o.kind === "decline" && GROUP.test(o.explanation ?? ""), `${q}: ${JSON.stringify(o).slice(0, 240)}`);
  }
  const NOT_REC: [string, RegExp][] = [["What census data can we use? Compare violent crime rates in cities with the highest proportions of people living under the poverty line", /poverty, income or other census population/],
    ["Are vehicle deaths increasing", /traffic fatalities or vehicle crashes/], ["Add health data", /health data/], ["are there statistics that combine murders and suicides", /suicides/], ["recidivism", /corrections or repeat offending/],
    ["Crime data on cities with the highest African American population", /population by race or ethnicity/], ["can i see flowcharts or strategy diagrams of the VCRR factsheet", /program documents/],
    ["how many cases used DNA evidence", /investigative evidence/], ["What percentage of homicides were solved with video evidience?", /investigative evidence/], ["what percentage of clearances have video evidence", /investigative evidence/],
    ["top 5 cities for robberies involving the discharge use of a firearm", /whether a firearm was fired/], ["firearms trafficking?", /firearms trafficking/], ["How many people receive criminal legal fines or fees each year?", /court fines or fees/],
    ["What multifamily apartment complexes had the most burglaries in the last 5 years?", /multifamily housing/], ["How do burglaries committed on multifamily properties compare to single family homes in the last five years?", /multifamily housing/]];
  assert.equal((shadowAnswer("How many people were killed by law enforcement officers in 2025", base as never) as { explanation?: string }).explanation, "The FBI data used here does not collect fatal shootings by police or police officers killed or assaulted.");
  for (const [q, re] of NOT_REC) {
    const o = shadowAnswer(q, base as never) as { kind: string; explanation?: string };
    assert.ok(o.kind === "decline" && /^NIBRS doesn't include /.test(o.explanation ?? "") && re.test(o.explanation ?? ""), `${q}: ${JSON.stringify(o).slice(0, 240)}`);
  }
  // Jeff 2026-12-05 (via Coordinator): metro areas have their own approved sentence, replacing "NIBRS doesn't include metropolitan areas".
  { const o = shadowAnswer("which major metro areas have seen the biggest dip in homicides in the last 10 years", base as never) as { kind: string; explanation?: string };
    assert.ok(o.kind === "decline" && o.explanation === "Metro areas aren't available here. Name a city.", JSON.stringify(o).slice(0, 240)); }
  // Not declined for these reasons: a place named Black or White, counts and shares by group, a human trafficking crime, motor vehicle theft, drug trafficking.
  for (const q of ["violent crime rate in Black Hawk County, Iowa in 2023", "robberies in White Plains, New York in 2023", "murders by race in Memphis in 2023", "murders of female victims in Memphis in 2023",
    "murders in Memphis in 2023 by sex of victim", "What data can you tell me about crime at apartment complexes?", "sex assualt rate in Memphis in 2023", "How many murders in Memphis in 2023 by race of offender, not rates?", "motor vehicle theft in Memphis in 2023", "murder rate in Memphis in 2023", "aggravated assaults with a firearm in Memphis in 2023"]) {
    const o = shadowAnswer(q, base as never) as { kind: string; explanation?: string };
    assert.ok(!(o.kind === "decline" && (GROUP.test(o.explanation ?? "") || /^NIBRS doesn't include /.test(o.explanation ?? ""))), `${q}: ${JSON.stringify(o).slice(0, 240)}`);
  }
}
// The current year's population (Jeff 2026-11-14, population-carry.ts): the year right after the latest completed one
// takes that year's population, silently; later years stay outside; the year's own figure always wins.
{
  const own = (m: Record<number, number>) => (y: number) => m[y] ?? null;
  assert.equal(carriedPopulation(own({ 2025: 600 }), 2026, 2025), 600, "2026 carries 2025's");
  assert.equal(carriedPopulation(own({ 2025: 600 }), 2027, 2025), null, "2027 stays outside");
  assert.equal(carriedPopulation(own({ 2025: 600, 2026: 650 }), 2026, 2025), 650, "the year's own figure wins");
  assert.equal(carriedPopulation(own({ 2024: 590 }), 2026, 2025), null, "nothing is invented when the completed year has none");
  assert.equal(carriedPopulation(own({ 2024: 590 }), 2025, 2024), 590, "the latest completed year is read from the data, not written down");
  assert.equal(carriedPopulation(own({ 2024: 590 }), 2026, 2024), null, "a gap of two years is not carried");
  // States and the nation: the file ends in 2025; 2026 shows 2025's figure, 2027 none.
  const nation = { kind: "national" } as const, ca = { kind: "state", code: "CA" } as const;
  assert.ok(srsPopulation(nation, 2025)! > 300_000_000);
  assert.equal(srsPopulation(nation, 2026), srsPopulation(nation, 2025));
  assert.equal(srsPopulation(ca, 2026), srsPopulation(ca, 2025));
  assert.equal(srsPopulation(nation, 2027), null);
  // Population on its own for 2026: an agency and the nation show 2025's figure as the 2026 value, no relabel.
  const memphis = { ori: "TNMPD0000", label: "Memphis, TN", name: "Memphis", state: "TN" };
  const exec25 = (sql: string): unknown[][] => (/year BETWEEN (\d{4}) AND 2026/.test(sql) ? [["TNMPD0000", 2025, 610000]] : []);
  const r26 = answerPopulation([{ agency: memphis }], 2026, 2026, false, build, exec25);
  assert.ok(r26.kind === "historical" && JSON.stringify(r26.delivered.table.rows) === "[[610000]]" && /in 2026\./.test(r26.delivered.text[0]), JSON.stringify(r26));
  assert.ok(r26.kind === "historical" && !r26.delivered.text.some((t) => /outside|carr|2025/.test(t)), "silent: no note");
  const n26 = answerPopulation([{ geo: nation }], 2025, 2026, true, build, exec25);
  assert.ok(n26.kind === "historical" && n26.delivered.table.rows.length === 2 && n26.delivered.table.rows[0][1] === n26.delivered.table.rows[1][1], JSON.stringify(n26));
  // "Since 2026" and a span through 2026 answer the carried year, and the text never says "through 2025" beside a 2026 row.
  const wide = answerPopulation([{ geo: nation }], 2025, 2027, true, build, exec25);
  assert.ok(wide.kind === "historical" && wide.delivered.text.some((t) => /cover 1960 through 2026/.test(t) && /2027 is outside/.test(t)) && !wide.delivered.text.some((t) => /through 2025/.test(t)), JSON.stringify(wide).slice(0, 400));
  const n27 = answerPopulation([{ geo: nation }], 2027, 2027, false, build, exec25);
  assert.equal(n27.kind, "historical-decline");
  // A state's agencies listed for 2026 read 2025's rows.
  const listSql: string[] = [];
  const l26 = answerAgencyList("TN", 2026, build, (sql) => (listSql.push(sql), [["TNMPD0000", "Memphis", 610000]]), () => "Memphis, TN");
  assert.ok(l26.kind === "historical" && listSql[0].includes("year = 2025"), JSON.stringify(l26).slice(0, 300));
  assert.equal(answerAgencyList("TN", 2027, build, () => [], () => null).kind, "historical-decline");
}
console.log("nibrs historical: agencies' Part I figures from the Crime Index build, as published; blanks never zero");
