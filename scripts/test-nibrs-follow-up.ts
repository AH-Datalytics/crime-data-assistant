/**
 * Increment 7b (P69): the follow-up rewriter. A follow-up becomes one standalone question, or a presentation-only
 * edit, or a complete question of its own; anything it cannot place fully is asked about, never guessed (the
 * coordinator's rule 2). The rewriter sits behind an interface, so a model-backed one can replace this baseline.
 * Offline: no database, no model.
 */
import assert from "node:assert/strict";
import { deterministicRewriter as R, JUDGEMENT, JUDGEMENT_SENTENCE, judgementOffer, PLACE_ASK, standsAlone, type FollowUpRewriter, type Rewrite } from "../lib/nibrs-shadow/follow-up";
import { shadowAnswer, shadowFollowUp, type ShadowDeps } from "../lib/nibrs-shadow/answer";
import { loadPlaceIndex } from "../lib/nibrs-shadow/places";
import { readQuestion } from "../lib/nibrs-shadow/reading";

const P = "Shoplifting in Memphis by year from 2021 to 2024";
// A fixed calendar year (2026), so no test depends on today's date (timing-gate inventory: no clock reads).
const rw = (prev: string, f: string, thisYear = 2026) => R.rewrite(prev, f, thisYear);
const q = (r: Rewrite) => { assert.notEqual(r.kind, "ask", JSON.stringify(r)); return (r as Extract<Rewrite, { question: string }>).question; };
const asked = (r: Rewrite) => { assert.equal(r.kind, "ask", JSON.stringify(r)); return r as Extract<Rewrite, { kind: "ask" }>; };

// Rewrites: the previous question with the follow-up's change, and nothing else.
assert.equal(q(rw(P, "what about Nashville?")), "Shoplifting in Nashville by year from 2021 to 2024");
assert.equal(q(rw(P, "rate instead")), "Shoplifting rate in Memphis by year from 2021 to 2024");
assert.equal(q(rw(P, "by month")), "Shoplifting in Memphis by month from 2021 to 2024");
assert.equal(q(rw("carjackings in Memphis TN by month in 2025", "make it quarterly")), "carjackings in Memphis TN by quarter in 2025");
// A swap in one follow-up (Engine 2.0 / coordinator 2026-11-22, QL-ct-0fa509b9b4): one place out, another in, in the same spot.
const FIVE = "can you plot murders benchmarked to 2021 levels for the cities Philadelphia, New York, Boston, Los Angeles, and Chicago?";
assert.equal(q(rw(FIVE, "exclude boston but include Baltimore")), "can you plot murders benchmarked to 2021 levels for the cities Philadelphia, New York, Baltimore, Los Angeles, and Chicago?");
assert.equal(q(rw(FIVE, "remove Boston and add Baltimore")), q(rw(FIVE, "exclude boston but include Baltimore")));
assert.equal(q(rw(FIVE, "replace Boston with Baltimore")), q(rw(FIVE, "exclude boston but include Baltimore")));
assert.equal(q(rw("Murders in Memphis and Nashville in 2024", "exclude Memphis but include Knoxville")), "Murders in Knoxville and Nashville in 2024");
// A place that is not in the previous question, or one already in it, or a single place, is asked about, never guessed.
asked(rw(FIVE, "exclude Denver but include Baltimore"));
asked(rw(FIVE, "exclude Boston but include Chicago"));
asked(rw("Murders in Memphis in 2024", "exclude Memphis but include Knoxville"));
// P72: a population column goes with a rate; agencies reporting with a state or national total.
assert.equal(q(rw("Shoplifting rate in Wichita in 2024", "add a column for population")), "Shoplifting rate in Wichita in 2024, with a column showing the population used to calculate the rate");
assert.equal(q(rw("Shoplifting in Kansas in 2024", "how many agencies reported")), "Shoplifting in Kansas in 2024, with the number of agencies reporting");
// QL-nibrs-6d7c1e8aa9 (Jeff 2026-11-26): the previous question's own place and "and population": the previous scope kept, a population column added, never a rate.
assert.equal(q(rw("Larceny - from motor vehicle incidents per month from 2022-2025 durham compared to other cities of a similar size", "Durham, North Carolina and population")), "Larceny - from motor vehicle incidents per month from 2022-2025 durham compared to other cities of a similar size, with a column showing the population of each city");
assert.match(asked(rw(P, "add a column for population")).why, /goes with a rate/);
assert.match(asked(rw(P, "how many agencies reported")).why, /state or national total/);

// Group 2 follow-ups of the query log (2026-11-18): "countywide", "calculate for X", "do it for X", a crime with a grain, a start year.
assert.equal(q(rw("violent crime in Alameda County since 2008", "Countywide total")), "violent crime in Alameda County since 2008, countywide");
assert.equal(q(rw("how many murders in baltimore county this year", "countywide")), "how many murders in baltimore county this year, countywide");
// A county named anywhere in the previous question, also in a comparison of two places (QL-ct-75a35f41a5, QL-nibrs-68bb961815).
assert.match(q(rw("compare murders between the City of St. Louis, and St. Louis County, MO from 1990 to the most recent data", "countywide total")), /, countywide$/);
assert.match(q(rw("what is the trend of aggravated assaults with a firearm in DC and Prince George's County over the past 10 years", "countywide")), /, countywide$/);
asked(rw("violent crime in Memphis in 2024", "countywide"));
// P70 over P135 (Jeff 2026-11-22): "<county> as a whole" and a change to a county-wide question stay county-wide, so P70 declines them.
assert.equal(q(rw("calculate percent change in violent crimes rates from 2024-2025 for Fort Worth, TX", "for tarrant county, tx as a whole")), "calculate percent change in violent crimes rates from 2024-2025 for tarrant county, tx, countywide");
assert.equal(q(rw("calculate the countywide percent change in violent crimes in Cook County, IL from 2024-2025", "use rates")), "calculate the countywide percent change in violent crimes in Cook County, IL from 2024-2025");
// After an answer about the data itself (definitions, sources, agencies reporting, states with no data) there is no figure to change: the follow-up is a
// question of its own, never rebuilt into another question about the data (QL-nibrs-534978cb8e: "Carjackings per year" after "how is domestic violence defined?").
for (const prevQ of ["how is domestic violence defined?", "where is this data taken from", "How many agencies reported NIBRS data in 2023?", "what states are not represented?"]) {
  const r = rw(prevQ, "Carjackings per year");
  assert.equal(r.kind, "new", prevQ);
  assert.equal(q(r), "Carjackings per year", prevQ);
}
assert.equal(rw("murders in Texas in 2024", "make it a bar chart").kind, "presentation", "presentation follow-ups are unchanged");
assert.notEqual(rw("murders in Texas in 2024", "Carjackings per year").kind, "new", "a data question is still changed as before");
asked(rw("violent crime in Alameda County countywide since 2020", "countywide total"));
assert.equal(q(rw("violent crime rate in Minneapolis, MN from 2024 to 2025", "calculate for Chicago, IL")), "violent crime rate in Chicago, IL from 2024 to 2025");
assert.equal(q(rw("What was the violent crime rate in Minneapolis, MN in 2024?", "show the same chart and table for Chicago")), "What was the violent crime rate in Chicago in 2024?");
assert.equal(q(rw("kentucky murders rolling over 12 months", "now do violent crime")), "kentucky violent crime rolling over 12 months");
assert.equal(q(rw("atlanta violent crime per year since 2016", "murders per year")), "atlanta murders by year since 2016");
assert.equal(q(rw("Houston hate crimes rolling over 12 months", "Start rolling in 2000")), "Houston hate crimes rolling over 12 months since 2000");
assert.equal(q(rw("Show me violent crime rates for Minnesota from 1998 to present", "Can you change the start year to 1988?")), "Show me violent crime rates for Minnesota from 1988 to present");
assert.equal(q(rw("clearance rates in Albuquerque in 2024", "ok; let's do 2020 through 2024")), "clearance rates in Albuquerque from 2020 to 2024");
asked(rw("kentucky murders rolling over 12 months", "do it for shootings and rapes"));

// A complete question of its own is asked as it is; a presentation edit keeps the data question (P69).
const own = rw(P, "How many robberies were there in Detroit in 2023?");
assert.equal(own.kind, "new");
assert.equal(q(own), "How many robberies were there in Detroit in 2023?");
const pres = rw(P, "show it as a line chart");
assert.equal(pres.kind, "presentation");
assert.equal(q(pres), P);

// Rule 2: what cannot be placed fully is asked about, never a partial guess.
asked(rw(P, "why did it go up?"));
asked(rw(P, "same for 2020"));
asked(rw(P, "make the bars blue but only for violent crime"));
// A new place after several: replace or add is asked, each option a complete question (places joined by "and": a
// comma reads "Tulsa, Oklahoma City" as Tulsa, Oklahoma).
assert.deepEqual(asked(rw("Shoplifting in Tulsa and Oklahoma City in 2024", "what about Wichita?")).options, [
  { label: "Wichita only", question: "Shoplifting in Wichita in 2024" },
  { label: "Add Wichita; show all three separately", question: "Shoplifting in Tulsa and Oklahoma City and Wichita in 2024" }]);
// Codex 7b-04.1: a form inside longer words is asked about, never applied with the rest dropped.
const M = "Shoplifting in Memphis by month in 2024";
for (const f of ["make it a bar chart for 2023", "make it quarterly for Nashville in 2023", "add a column for population and make it 2023",
  "what about Nashville by month", "now murders in Nashville instead", "only the offenders linked to each victim in 2023"]) asked(rw(M, f));
// Codex 7b-04.2: "add" adds a year; a period of months, a range or a set is asked about, never overwritten.
assert.equal(q(rw("Shoplifting in Memphis in 2024", "add 2023")), "Shoplifting in Memphis in 2023 and 2024");
asked(rw("Shoplifting in Memphis in January 2024", "same for 2023"));
asked(rw("Shoplifting in Memphis in 2019 and 2024", "same for 2023"));
// Codex 7b-04.4: a second supporting column is asked about, never swapped for the first.
asked(rw("Shoplifting rate in Kansas in 2024, with a column showing the population used to calculate the rate", "how many agencies reported"));
// Codex 7b-04 re-check: an additive or comparative opening keeps its meaning; a color is a color; quarters replace the
// grain; an existing column is found by the reader, whatever the punctuation.
const Y = "Shoplifting in Memphis in 2024";
assert.equal(q(rw(Y, "also 2023")), "Shoplifting in Memphis in 2023 and 2024");
assert.equal(q(rw(Y, "and Nashville")), "Shoplifting in Memphis and Nashville in 2024");
asked(rw(Y, "compare shoplifting in Nashville in 2023"));
asked(rw(Y, "also by month"));
asked(rw(Y, "make the lines quarterly"));
assert.equal(rw(Y, "make the bars blue").kind, "presentation");
assert.equal(q(rw(P, "quarterly")), "Shoplifting in Memphis by quarter from 2021 to 2024");
asked(rw("Shoplifting rate in Kansas in 2024 with a column showing the population used to calculate the rate", "how many agencies reported"));
// Codex 7b-04 third pass: a comparison never joins a combined total; words pointing back make a question not its own.
asked(rw("Shoplifting in Memphis and Nashville combined in 2024", "compare to Knoxville"));
asked(rw(Y, "please now compare shoplifting in Nashville in 2023"));
asked(rw(Y, "show shoplifting in Nashville in 2023 alongside that"));
// Codex 7b-04 fourth pass: each option's question says what its label says; a word the reader leaves unread keeps a
// question from being its own.
const comb = asked(rw("Shoplifting in Memphis and Nashville combined in 2024", "what about Knoxville?")).options;
assert.deepEqual(comb.map((o) => o.question), ["Shoplifting in Knoxville in 2024", "Shoplifting in Memphis and Nashville and Knoxville in 2024",
  "Shoplifting in Memphis and Nashville and Knoxville combined in 2024"]);
assert.deepEqual(comb.map((o) => o.label), ["Knoxville only", "Add Knoxville; show all three separately", "Add Knoxville to the combined total"]);
asked(rw(Y, "show shoplifting in Nashville in 2023 using the same breakdown"));
asked(rw(Y, "please include shoplifting in Nashville in 2023"));
// Codex 7b-04 fifth pass: filler or context words that point back ("same", "side by side", "for comparison") are asked.
for (const f of ["show the same shoplifting breakdown in Nashville in 2023", "show shoplifting in Nashville in 2023 side by side",
  "show shoplifting in Nashville in 2023 for comparison"]) asked(rw(M, f));
assert.equal(rw(M, "What was the number of robberies in Detroit in 2023?").kind, "new");
// Codex 7b-04 sixth pass: no option drops the year asked; a place with other words is asked about.
assert.deepEqual(asked(rw("Shoplifting in Memphis and Nashville in 2024", "what about Knoxville in 2023?")).options, []);
asked(rw("Shoplifting in Memphis and Nashville in 2024", "combined with Knoxville"));
assert.equal(q(rw(Y, "what about Knoxville in 2023?")), "Shoplifting in Knoxville in 2023");
// Codex 7b-04 seventh pass: with two sex words, which one "male" replaces is asked.
asked(rw("Female murder victims with female offenders in Memphis in 2024", "male"));
// P69 amendment: "show 10 years" and its kin are the last N complete years by year, from the release (the reader reads
// "over the last N years"); a month period asks; "go back further" asks how far. "Make the graph green" is presentation.
assert.equal(q(rw(P, "show 10 years")), "Shoplifting in Memphis by year over the last 10 years");
assert.equal(q(rw(P, "show the seven-year trend")), "Shoplifting in Memphis by year over the last 7 years");
assert.equal(q(rw(M, "Past 5 years")), "Shoplifting in Memphis by year over the last 5 years");
asked(rw("Shoplifting in Memphis in January 2024", "show 10 years"));
asked(rw(P, "can you go back further in time?"));
assert.equal(rw(M, "Make the graph green").kind, "presentation");
// The preview's chart and table commands (coordinator, 2026-11-01): presentation, never "could not be placed".
for (const f of ["as bars", "show as a line", "table only", "show it as bars", "as a table", "just the table", "chart only", "hide the chart", "in a table"]) assert.equal(rw(M, f).kind, "presentation", f);
// A data change in the same words stays a data change.
assert.notEqual(rw(M, "as bars by year").kind, "presentation");
// Codex full review 1: a previous period of several years is not one phrase to replace: asked.
asked(rw("Shoplifting in Memphis in 2023 and 2024", "show 5 years"));
// Real conversations (hand check of the production log's follow-up turns): a previous turn that was itself a follow-up
// is not a question to change (#13); a bare state names an ambiguous city's state (#46), and after a placed city it asks.
asked(rw("Make it per capita", "Show counts instead"));
// The sweep of the real turns: a complete new question after an incomplete previous turn still runs as itself.
assert.equal(q(rw("where is it", "How many murders in Chicago in 2024")), "How many murders in Chicago in 2024");
assert.equal(q(rw("show me springfield murders", "Missouri")), "show me springfield, Missouri murders");
// Codex review of the rule fixes, 1: "instead" still replaces; "what about" after an ambiguous city asks.
assert.equal(q(rw("show me springfield murders", "Missouri instead")), "show me Missouri murders");
asked(rw("show me springfield murders", "what about Missouri?"));
asked(rw("murders in Chicago in 2024", "Illinois"));
assert.equal(q(rw("Shoplifting in Missouri in 2024", "Kansas")), "Shoplifting in Kansas in 2024");
// Jeff (2026-11-01): "it assumes everything is a follow up." A turn with its own crime and place, pointing back at
// nothing, is a new question; one missing the crime or the place, or pointing back, is a follow-up.
for (const t of ["Murders in Chicago in 2024", "Did shoplifting go up in Detroit from 2022 to 2023?", "violent crime in Kansas City", "How many simple assaults were there in Detroit in 2023?"])
  assert.ok(standsAlone(t), `new: ${t}`);
for (const t of ["what about Denver in 2023?", "now murders instead", "male", "compare to Dallas", "Nashville", "2024", "by month", "same for Houston",
  "show it for Memphis", "and robberies in Detroit in 2023", "robberies in Detroit in 2023 too",
  "How does that compare to shoplifting in Nashville in 2024?", "Can you compare shoplifting in Nashville in 2024?", "Is shoplifting in Nashville higher than that?"])
  assert.ok(!standsAlone(t), `follow-up: ${t}`);
// Follow-up cluster A (2026-11-05): a comparison naming both sides, a ranking or set of places, a unit with a place, or
// an unread county is the turn's own question (answered, asked about or declined as a new one, never "couldn't tell").
for (const t of ["shoplifting in Nashville in 2024 versus Memphis", "Murder rate comparison between Houston and Chicago for 2026", "Top 10 auto theft rates in 2025",
  "Victim age breakdown in Texas in 2023", "number of homicides in bexar county tx in 2025", "Murder rates in Bexar County versus Travis County", "Murder rates in Houston versus Dallas this year"])
  assert.ok(standsAlone(t), `new: ${t}`);
// Codex follow-up review 01.1: a comparison referring to the answer ("that", "it") points back, whatever it names.
for (const t of ["How does that compare to robberies in Houston and Dallas?", "Is it higher in Houston than in Dallas?", "Murder rates in Houston versus Dallas that year",
  "How does this last comparison of murder rates in Houston and Dallas differ?"]) assert.ok(!standsAlone(t), `follow-up: ${t}`);
// Follow-up errors (2026-11-17, the query log's turns): a complete question typed as a follow-up is a question of its own.
//  - a comparison that names its own places ("Compare ... in Tampa, New York City, and San Francisco since 1980", after "Indianapolis homicide rate trend");
//  - "these cities: A, B, C" names them after the colon; "for as long as you have them" is the data's span;
//  - "crime in Portland" names no crime but is a question with a place: asked "violent, property or both" (D09), not "what changed?";
//  - police staffing with its place ("Chicago police staffing since 1930").
for (const t of ["Compare homicide rates in Tampa, New York City, and San Francisco since 1980", "compare murders in Milwaukee and Chicago, 2022 to 2024",
  "Murder clearances by type in 2025 in these cities: Chicago, IL New York City, NY Houston, TX", "show me gun murders in denver for as long as you have them",
  "crime in Portland since 2010", "Naperville, IL crime per year since 2015", "tell me about crime in Loudoun County, Virginia", "Chicago police staffing since 1930"])
  assert.ok(standsAlone(t), `new: ${t}`);
// The guard: real EDITS and pointers back are still follow-ups, never run as new questions.
for (const t of ["compare to Dallas", "compare with Houston", "now for 2023", "just females", "now compare to Dallas", "now crime in Dallas", "also crime in Dallas",
  "compare murders in Houston", "crime", "violent crime", "in these cities", "murders in these cities", "the same for those cities: Dallas and Houston", "police staffing"])
  assert.ok(!standsAlone(t), `follow-up: ${t}`);
// A previous turn that names nothing to change (a reply such as "Countywide total") leaves a follow-up with its own crime and place as the question it names.
assert.equal(q(rw("Countywide total", "now compare to violent crime in Oakland since 2008")), "violent crime in Oakland since 2008");
asked(rw("Countywide total", "now compare to that"));
asked(rw("Countywide total", "by month"));
// Edit forms of the query log (follow-up errors, 2026-11-17): a period set, a rate asked for in other words, the time grain, the first year, "just <crime>".
assert.equal(q(rw("Dallas vehicle burglaries per year", "since 2019")), "Dallas vehicle burglaries per year since 2019");
assert.equal(q(rw("NYC rape per year", "make it 2010 to 2025")), "NYC rape per year from 2010 to 2025");
assert.equal(q(rw("Murders in Houston in 2024", "now do it for 2023")), "Murders in Houston in 2023");
assert.equal(q(rw("Violent crime rate in Minneapolis in 2024", "What's the data on 2026?")), "Violent crime rate in Minneapolis in 2026");
assert.equal(q(rw("Houston vehicle burglaries by year", "Please change the metric to rates")), "Houston vehicle burglaries rate by year");
assert.equal(q(rw("how has violent crime changed in Washington state from 2010 to 2020", "use crime rates instead of counts")), "how has violent crime rate changed in Washington state from 2010 to 2020");
assert.equal(q(rw("Houston vehicle burglaries by year", "give me a rate per 100k")), "Houston vehicle burglaries rate by year");
assert.equal(q(rw("Murders in Houston by year", "this is annual, show me by month")), "Murders in Houston by month");
assert.equal(q(rw("Firearm carjackings per month in Houston", "this is annual, show me by year")), "Firearm carjackings by year in Houston");
assert.equal(q(rw("Violent crime in Minneapolis from 2000 to 2020", "Can you change the start year to 1988?")), "Violent crime in Minneapolis from 1988 to 2020");
assert.equal(q(rw("Murders in Texas since 2000", "Can you show me the same data, but going back to 1940?")), "Murders in Texas since 1940");
assert.equal(q(rw("Houston robberies in 2024", "give me just murders!")), "Houston murders in 2024");
assert.equal(q(rw("Shoplifting trends in San Francisco in 2024", "Show me Oakland")), "Shoplifting trends in Oakland in 2024");
// The guards: a period that would stack, a start year that does not fit, a rate of an answer that is one, a scale that is not 100,000 are asked, never guessed.
asked(rw("Murders in Texas since 2000 and in 2010", "since 2019"));
asked(rw("Violent crime in Minneapolis from 2000 to 2020", "change the start year to 2030"));
asked(rw("Violent crime rate in Minneapolis in 2024", "use rates"));
asked(rw("Murders in Houston in 2024", "give me a rate per 1000000"));
asked(rw("Murders in Houston in 2024", "show me murders"));
asked(rw("Murders in Houston in 2024", "use the Census"));
// Every placed rewrite is certain; there is no "probably".
for (const f of ["what about Nashville?", "rate instead", "by month", "show it as a line chart"]) {
  const r = rw(P, f);
  assert.ok(r.kind !== "ask" && r.kind !== "propose" && r.confidence === "certain");
}

// Rule 1: the interface. A stand-in rewriter is used by shadowFollowUp in place of the baseline; an ask becomes a
// clarify whose options are complete questions (each run only as its own continuation).
const places = loadPlaceIndex();
let ran = 0;
const deps: ShadowDeps = { places, release: { id: "test-release", firstMonth: "2017-01", lastMonth: "2026-09", asOf: "2026-10-29" },
  target: { root: "/build", builtYears: [2024] }, execute: () => { ran++; return []; } };
const stand: FollowUpRewriter = { rewrite: () => ({ kind: "ask", why: "which place", options: [{ label: "Nashville", question: "Shoplifting in Nashville in 2024" }] }) };
// An agency answer with no rows is a dead decline, so this one's executor gives the agency a reported count for every month of 2024.
const withRows: ShadowDeps = { ...deps, execute: (sql: string) => {
  if (/SELECT count\(\*\) FROM read_parquet\([^)]*agency_month_status/.test(sql)) return [[1]];
  if (/substr\(ym, 1, 4\) AS period/.test(sql)) return [["2024", 36, "VALUE", ""]];
  if (/AS period/.test(sql)) return Array.from({ length: 12 }, (_, i) => [`2024-${String(i + 1).padStart(2, "0")}`, 3, "VALUE"]);
  return [[36, "VALUE", ""]];
} };
const c = shadowFollowUp(P, "there", withRows, stand);
assert.equal(c.kind, "clarify");
assert.equal(c.rewrite, null);
const opt = (c as Extract<typeof c, { kind: "clarify" }>).options;
assert.deepEqual(opt.map((o) => o.label), ["Nashville"]);
assert.ok("continuation" in opt[0] && opt[0].continuation, "the option is its complete question's own answer");
// A question about the earlier answer ("why did it go up?") is a labeled decline now (ruling 2026-12-04, decline-vs-clarify 121): it runs nothing.
const before = ran, b = shadowFollowUp(P, "why did it go up?", deps);
assert.equal(b.kind, "decline");
assert.equal(ran, before, "a question about the earlier answer runs nothing");

// The same question sent again is a first question (follow-ups #5): its own answer or ask, never "what does this change".
{
  const again = shadowFollowUp("violent crime counts by city in 2025", "Violent crime counts by city in 2025?", deps);
  assert.equal(again.rewriteKind, "new");
  assert.deepEqual({ ...again, rewrite: undefined, rewriteKind: undefined }, { ...shadowAnswer("Violent crime counts by city in 2025?", deps), rewrite: undefined, rewriteKind: undefined });
}

// A verdict is not given (Jeff 2026-11-18): "Is it getting better?" is declined with one sentence; the offer is the latest complete year against
// the year before, for the previous question's one crime and place (a stub that holds no data offers nothing: an offer must run).
for (const f of ["Is it getting better?", "Is it getting worse?", "has it improved?", "is it getting better or worse?", "so is it getting any better"]) assert.ok(JUDGEMENT.test(f), f);
for (const f of ["Is it getting better in Dallas?", "show it by year", "is it higher than last year", "What is better, rate or count?"]) assert.ok(!JUDGEMENT.test(f), f);
assert.equal(judgementOffer("violent crime in Detroit by year since 2020", 2025, 2017), "Violent crime in Detroit in 2025 compared with 2024");
assert.equal(judgementOffer("violent crime rate in Detroit from 2020 to 2025", 2025, 2017), "Violent crime rate in Detroit in 2025 compared with 2024");
assert.equal(judgementOffer("violent crime in Detroit from 2018 to 2022", 2025, 2017), "Violent crime in Detroit in 2022 compared with 2021");
assert.equal(judgementOffer("murders in Texas and Florida in 2024", 2025, 2017), null, "two places: no offer");
assert.equal(judgementOffer("fatal shootings in Chicago by year since 2020", 2025, 2017), null, "a crime the reader changed is not offered");
assert.equal(judgementOffer("murders in Detroit in 2017", 2025, 2017), null, "no year before the data starts");
const verdict = shadowFollowUp("violent crime in Detroit by year since 2020", "Is it getting better?", deps);
assert.equal(verdict.kind, "decline");
// Jeff 2026-12-04: the sentence is followed by what the offer is (or, with no offer that runs, by asking for a crime and a place).
assert.ok((verdict as Extract<typeof verdict, { kind: "decline" }>).explanation.startsWith(JUDGEMENT_SENTENCE));
assert.equal(JUDGEMENT_SENTENCE, "I report figures and don't judge whether they're getting better or worse.");

// An age word (P120, coordinator 2026-11-16): it goes in front of the previous question's crime and person word; the person is the
// follow-up's, else the previous question's; asked when neither names one or they differ; another age is replaced only when plain.
{
  assert.equal(q(rw("robbery victims in Houston in 2024 by month", "just the juveniles")), "juvenile robbery victims in Houston in 2024 by month");
  assert.equal(q(rw("robbery victims in Houston in 2024 by month", "what about teen victims")), "teen robbery victims in Houston in 2024 by month");
  assert.equal(q(rw("robbery offenders in Ohio in 2024", "teen offenders")), "teen robbery offenders in Ohio in 2024");
  assert.equal(q(rw("robbery arrests in Ohio in 2024", "what about teens?")), "teen robbery arrests in Ohio in 2024");
  assert.equal(q(rw("How many robbery arrests in Ohio in 2024?", "just the kids")), "How many juvenile robbery arrests in Ohio in 2024");
  assert.equal(q(rw("murders in Chicago in 2024", "how many of the victims were children")), "murders in Chicago in 2024 with a juvenile victim");
  assert.equal(q(rw("murders in Chicago in 2024", "teen victims only")), "murders in Chicago in 2024 with a teen victim");
  assert.equal(q(rw("juvenile robbery victims in Houston in 2024", "what about teens")), "teen robbery victims in Houston in 2024");
  const none = asked(rw("murders in Chicago in 2024", "just teens"));
  assert.equal(none.why, "Do you mean teen victims, offenders or arrestees?");
  assert.deepEqual(none.options, [
    { label: "Count teen victims", question: "murders in Chicago in 2024 with a teen victim" },
    { label: "Count teen offenders", question: "murders in Chicago in 2024 with a teen offender" },
    { label: "Count arrests of teens", question: "murders in Chicago in 2024 with a teen arrestee" }]);
  assert.equal(asked(rw("murders in Chicago in 2024", "only the minors")).options[2].label, "Count arrests of juveniles");
  const other = asked(rw("robbery victims in Ohio in 2024", "teen offenders"));
  assert.equal(other.why, "Do you mean teen offenders instead of the victims counted?");
  assert.deepEqual(other.options.map((o) => o.question), ["teen robbery victims in Ohio in 2024", "teen robbery offenders in Ohio in 2024"]);
  assert.equal(asked(rw("robbery victims aged 18 to 24 in Houston in 2024", "teens only")).why, 'Whether "teens" replaces the age already in the question.');
  // Not an age follow-up: a place or a sentence of its own keeps its own reading.
  assert.equal(rw("robbery victims in Houston in 2024", "what about Dallas").kind, "rewrite");
}

// The other sex (coordinator, 2026-11-01): a button for each reading, each a complete question; the plain ask otherwise.
{
  const who = asked(rw("Aggravated assaults in Memphis in 2024", "female"));
  assert.equal(who.why, "Do you mean female victims, offenders or arrestees?");
  assert.deepEqual(who.options, [
    { label: "Count female victims", question: "Aggravated assaults in Memphis in 2024 with a female victim" },
    { label: "Count female offenders", question: "Aggravated assaults in Memphis in 2024 with a female offender" },
    { label: "Count arrests of females", question: "Aggravated assaults in Memphis in 2024 with a female arrestee" }]);
  const two = asked(rw("Female simple assault victims with female offenders in Memphis in 2024", "male"));
  assert.deepEqual(two.options.map((o) => o.question), ["Male simple assault victims with female offenders in Memphis in 2024", "Female simple assault victims with male offenders in Memphis in 2024"]);
  assert.equal(q(rw("Female simple assault victims in Memphis in 2024", "male")), "Male simple assault victims in Memphis in 2024");
  assert.equal(asked(rw(P, "hmm that seems off")).why, PLACE_ASK);
  assert.doesNotMatch(PLACE_ASK, /could not be placed|follow-up/);
}

// Jeff's real follow-up (coordinator, 2026-11-01): "show me 2023" after a monthly question is the first period swap most
// people try. Every lead-in, a year, a range of years or a month; relative periods from the previous question's period.
{
  const M = "Carjacking offenses in Memphis by month in 2024";
  for (const f of ["show me 2023", "give me 2023", "how about 2023", "now 2023", "do 2023", "what about 2023", "for 2023", "in 2023", "same for 2023", "the same for 2023", "2023", "show me 2023?"])
    assert.equal(q(rw(M, f)), "Carjacking offenses in Memphis by month in 2023", f);
  assert.equal(q(rw(M, "and 2023")), "Carjacking offenses in Memphis by month in 2023 and 2024", "\"and\" adds, as before");
  assert.equal(q(rw(M, "show me 2021 to 2023")), "Carjacking offenses in Memphis by month from 2021 to 2023");
  assert.equal(q(rw(M, "what about from 2021 through 2023")), "Carjacking offenses in Memphis by month from 2021 to 2023");
  assert.equal(q(rw(M, "show me March 2023")), "Carjacking offenses in Memphis by month in March 2023");
  assert.equal(q(rw("Shoplifting in Memphis in January 2024", "show me March 2023")), "Shoplifting in Memphis in March 2023");
  assert.equal(q(rw("Shoplifting in Memphis by year from 2021 to 2024", "show me 2017 to 2020")), "Shoplifting in Memphis by year from 2017 to 2020");
  // Relative periods, from the previous question's period.
  for (const f of ["what about the year before?", "the previous year", "the prior year", "the year before that"]) assert.equal(q(rw(M, f)), "Carjacking offenses in Memphis by month in 2023", f);
  for (const f of ["the year after", "what about the following year?", "next year"]) assert.equal(q(rw(M, f)), "Carjacking offenses in Memphis by month in 2025", f);
  assert.equal(q(rw("Shoplifting in Memphis by year from 2021 to 2024", "the five years before that")), "Shoplifting in Memphis by year from 2016 to 2020");
  assert.equal(q(rw("Shoplifting in Memphis in 2024", "the three years before that")), "Shoplifting in Memphis from 2021 to 2023");
  // Codex follow-up review 01.2, 01.3: "three years before that" is one year; an offset from a range, or "last year"
  // after a range, is asked about.
  assert.equal(q(rw("Shoplifting in Memphis in 2024", "three years before that")), "Shoplifting in Memphis in 2021");
  // A first question with "vs" between places is places side by side, as "and" (coordinator, 2026-11-01); "2024 vs
  // 2023" stays a period comparison.
  assert.equal(readQuestion("Memphis vs Nashville carjacking offenses in 2024", 2026).ledger.question, readQuestion("Memphis and Nashville carjacking offenses in 2024", 2026).ledger.question);
  assert.equal(readQuestion("Robberies in Memphis versus Nashville in 2023", 2026).ledger.question, readQuestion("Robberies in Memphis and Nashville in 2023", 2026).ledger.question);
  assert.ok(readQuestion("Shoplifting in Memphis in 2024 vs 2023", 2026).comparison);
  assert.deepEqual(asked(rw("Shoplifting in Memphis from 2021 to 2024", "three years before that")).options.map((o) => o.label), ["2018", "2018 to 2020"]);
  const lastAfterRange = rw("Shoplifting in Memphis from 2021 to 2024", "last year");
  assert.equal(asked(lastAfterRange).options.length, 2);
  // Ambiguous: asked, with a button for each reading.
  const before = asked(rw("Shoplifting in Memphis by year from 2021 to 2024", "the year before"));
  assert.deepEqual(before.options.map((o) => o.question), ["Shoplifting in Memphis by year in 2020", "Shoplifting in Memphis by year from 2020 to 2023"]);
  assert.deepEqual(asked(rw(M, "last year")).options.map((o) => o.label), ["2025", "2023"]);
  assert.equal(q(rw(M, "last year", 2024)), "Carjacking offenses in Memphis by month in 2023", "both readings the same year: no question");
  // A previous question with more than one period, or none, is asked about; so is an impossible range.
  asked(rw("Shoplifting in Memphis in 2019 and 2024", "show me 2021 to 2023"));
  asked(rw("Shoplifting in Memphis in 2019 and 2024", "the year before"));
  asked(rw(M, "show me 2023 to 2021"));
  // A complete question for any source stands alone for every caller of the rewriter (coordinator, 2026-11-01).
  assert.equal(R.rewrite("Robberies in Memphis by year from 1990 to 2024", "Robberies in Memphis and Nashville by year from 2015 to 2024").kind, "new");
  // A previous question with no period takes the range (real turns), as a bare year does.
  assert.equal(q(rw("which city had the steepest decline in total violent crime?", "from 2015 to 2024")), "which city had the steepest decline in total violent crime from 2015 to 2024");
}

// Two places side by side replace the previous place, nothing else changes, with no model (coordinator 2026-11-02).
{
  const cj = "Carjackings in Chicago by year since 2022";
  for (const f of ["Chicago vs Memphis", "Chicago versus Memphis", "Chicago and Memphis", "compare Chicago and Memphis", "Chicago vs. Memphis"])
    assert.equal(q(rw(cj, f)), "Carjackings in Chicago and Memphis by year since 2022", f);
  assert.equal(q(rw("Robberies in Memphis in 2024", "Nashville vs Knoxville")), "Robberies in Nashville and Knoxville in 2024");
  asked(rw("Robberies in Memphis and Dallas combined in 2024", "Memphis vs Nashville"));
  // Not two places: left to the other forms.
  assert.equal(q(rw("Robberies in Memphis in 2024", "what about Nashville")), "Robberies in Nashville in 2024");
}

// A full question naming a place the reader doesn't know stands on its own (redesign test, 2026-11-04): answered or
// declined as a new question, never read as a change to the previous one; a bare place or year still follows up.
assert.equal(standsAlone("murders in Zzyzxville in 2024"), true);
assert.equal(standsAlone("How many murders were there in Zzyzxville in 2024?"), true);
assert.equal(standsAlone("now in Nashville"), false);
assert.equal(standsAlone("and in 2023"), false);

// Follow-up cluster B (2026-11-05): the query log's wordings of these follow-ups, each a certain rewrite.
assert.equal(q(rw("Dallas murders by year since 2020", "show me the same for Houston")), "Houston murders by year since 2020");
assert.equal(q(rw("violent crime rates in Philadelphia from 2024 to 2025", "calculate the same for chicago, IL")), "violent crime rates in chicago, IL from 2024 to 2025");
assert.equal(q(rw("Allentown, PA violent crime per year since 1930", "give it to me as a per capita rate")), "Allentown, PA violent crime rate per year since 1930");
assert.equal(q(rw("Baltimore homicides by month in 2025", "Do it per year and not each month")), "Baltimore homicides by year in 2025");
assert.equal(q(rw("murders per capita in St. Louis by year since 2000", "modify so the date range is 1960 through 2024")), "murders per capita in St. Louis by year from 1960 to 2024");
// A state written after its county is that county's, not a second place ("same for" replaces it).
assert.equal(q(rw("Tarrant County, Texas murders in 2024", "same for Dallas County, Texas")), "Dallas County, Texas murders in 2024");
assert.equal(rw("Houston and Austin murders in 2024", "same for Dallas").kind, "ask");
// A bare range after a "since" period is still asked about (replace or add).
assert.equal(rw("murders per capita in St. Louis by year since 2000", "1990 to 2000").kind, "ask");
// Codex follow-up-rewrites review 01: a set period replaces only one whole period phrase; otherwise asked.
assert.equal(rw("Denver robberies from 2010 to 2015 and from 2020 to 2024", "change the years to 2021-2023").kind, "ask");
assert.equal(rw("Denver robberies since 2010 through June 2024", "change the years to 2020-2023").kind, "ask");
// A place outside the U.S. is a place named: the turn stands alone (and is declined as a new question).
assert.equal(standsAlone("robberies in Paris, France in 2025"), true);
assert.equal(standsAlone("robberies in Paris, France vs London, England in 2025"), true);
assert.equal(standsAlone("compare to Paris, France"), false);

// Row 1 (follow-up errors by cause, 2026-11-24): fragments the rules had no form for, or read wrongly.
// A county's state written as "Washington State" goes with the county when "same for" replaces it (QL-ct-36ce0013c3).
assert.equal(q(rw("calculate the percent change in violent crime rates for King County, Washington State from 2024-2025", "calculate the same for chicago, IL")),
  "calculate the percent change in violent crime rates for chicago, IL from 2024-2025");
// The other sex, with a lead-in and the person named (QL-nibrs-ee67a5bd50); a person the question does not name is still asked.
assert.equal(q(rw("Texas domestic violence murders per year, 2019 to 2025, where the victim was female broken down by firearm and non-firearm", "now give me male victims")),
  "Texas domestic violence murders per year, 2019 to 2025, where the victim was male broken down by firearm and non-firearm");
assert.equal(rw("murders of female offenders in Texas in 2024", "now give me male victims").kind, "ask");
assert.equal(rw("murders of victims with female offenders in Texas in 2024", "what about male victims").kind, "ask");
// "how about the last 20 years" replaces a "last N years" period (QL-ct-f4129a6a05).
assert.equal(q(rw("compare Seattle and Denver homicides over the last 10 years", "how about the last 20 years")), "compare Seattle and Denver homicides over the last 20 years");
// A breakdown by bias type (QL-hc-4cef33c1eb, QL-nibrs-4cef33c1eb): added to the question.
assert.equal(q(rw("hate crimes in California since 2010", "break it down by bias type")), "hate crimes in California since 2010 by bias");
assert.equal(rw("hate crimes in California since 2010 by bias", "break it down by bias type").kind, "ask");

console.log("nibrs follow-up: rewrites are standalone and certain, the rest is asked; the rewriter is replaceable");
