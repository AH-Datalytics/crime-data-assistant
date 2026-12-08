/**
 * Request accounting for the NIBRS tab (stage 2b; plan docs/superpowers/plans/2026-10-09-request-accounting-stage2b-
 * nibrs.md, r1.1).
 *
 * Every non-space character of a NIBRS request belongs to a recorded PART (lib/request-accounting.ts). This module is
 * the NIBRS vocabulary: offenses and families, counting units, the dimensions NIBRS records (as a breakdown "by X" or a
 * filter value), clearance reasons, periods down to the month, rolling windows, shares, rankings and places. Each part
 * carries a canonical VALUE so a supported question type or a fixed path's binding can prove it used that exact value.
 * Words this vocabulary does not know become residue (`not-interpreted`); what NIBRS does not hold is `not-recorded`,
 * each with its own wording. Nothing here answers; it only accounts.
 *
 * Places, years, ranges, thresholds, ranks and change words reuse the accepted Historical rules (stage 2a) verbatim, so
 * the two tabs read them identically. ORDER MATTERS: the ledger refuses overlapping claims, so specific rules come first.
 */
import { RequestLedger, recordContext, recordBetweenFiller, refusalSentences, couldNotInterpret, type Part, type Span } from "./request-accounting";
import { STATE_NAME_TO_ABBR } from "./state-population";
import { recordAll, recordPlaces, numberToken, thresholdValue, changeDirection, type Rule } from "./historical-request-accounting";
import { detectCompletenessQuestion } from "./completeness-intent";

const R = (s: string, flags = "gi") => new RegExp(s, flags);
const YEAR = String.raw`(?:19|20)\d{2}`;
// A rolling window's length, in months or years ("6-month", "12m", "two-year"); its words: a total or an average.
const WINDOW_N = String.raw`(?:\d{1,3}|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|eighteen|twenty[-\s]four|thirty[-\s]six)`;
const WINDOW_UNIT = String.raw`(?:months?|mos?|m|years?|yrs?)`;
const WINDOW_KIND = String.raw`(?:\s+(?:totals?|sums?|counts?|basis|averages?|avg|means?))?`;
export const ROLLING_WINDOW = String.raw`\bon\s+a\s+rolling\s+${WINDOW_N}[-\s]?${WINDOW_UNIT}\s+(?:average\s+)?basis\b`
  + String.raw`|\b(?:rolling|trailing|moving)\s+(?:over\s+)?(?:the\s+(?:last|past)\s+)?${WINDOW_N}[-\s]?${WINDOW_UNIT}\b${WINDOW_KIND}`
  + String.raw`|\b${WINDOW_N}[-\s]?${WINDOW_UNIT}\s+(?:rolling|moving|trailing)\b${WINDOW_KIND}`
  + String.raw`|\b(?:rolling|moving)\s+(?:averages?|avg|means?)\s+(?:over|of|for)\s+(?:the\s+(?:last|past)\s+)?${WINDOW_N}[-\s]?${WINDOW_UNIT}\b`;
const NUMBER_WORDS: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, eighteen: 18, "twenty-four": 24, "twenty four": 24, "thirty-six": 36, "thirty six": 36 };
/** "rolling12" (the 12-month total), "rolling:N" (another length in months), "rolling-avg:N"; "?" for no length named. */
export function rollingValue(text: string): string {
  const t = text.toLowerCase();
  const average = /\b(?:averages?|avg|means?)\b|\bmoving\b/.test(t);
  const m = new RegExp(String.raw`(${WINDOW_N})[-\s]?(${WINDOW_UNIT})\b`).exec(t);
  const n = m ? (NUMBER_WORDS[m[1].replace(/\s+/, m[1].includes("-") ? "-" : " ")] ?? Number(m[1])) * (/^y/.test(m[2]) ? 12 : 1) : null;
  // A length the engine can't compute (0 months, more than 10 years) is asked about like no length (Codex P94 review 01.3:
  // "rolling 0 months" had fallen back to 12).
  const ok = n !== null && n >= 1 && n <= 120 ? n : null;
  if (average) return `rolling-avg:${ok ?? "?"}`;
  return ok === 12 ? "rolling12" : `rolling:${ok ?? "?"}`;
}
const NUM_WORDS = "one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|fifty";
const NUMBER = String.raw`(?:\d[\d,]*|${NUM_WORDS})`;
const POP_WORD = String.raw`(?:people|residents|population|persons|inhabitants|pop\.?)`;
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH = String.raw`(?:${MONTHS.join("|")})`;
const monthNo = (name: string) => String(MONTHS.indexOf(name.toLowerCase()) + 1).padStart(2, "0");

/* ------------------------------------------------------------------ wording ------------------------------------- */

export const NIBRS_CAN_ANSWER =
  "NIBRS answers counts, rates, shares, breakdowns, clearances, rankings and changes of reported offenses, victims, offenders and arrests for an agency, a state or the nation.";

const notRecorded = (what: string, pointer = "") => (text: string) =>
  `NIBRS doesn't record ${what}, so I can't apply "${text.trim()}"${pointer ? `; ${pointer}` : ""}. I haven't answered with a number that leaves it out.`;
const declined = (reason: string) => (text: string) => `I can't apply "${text.trim()}": ${reason} I haven't answered with a number that leaves it out.`;

const COURT = notRecorded("court outcomes (prosecutions, convictions, sentences or defendants); it records crimes reported to police, arrests and clearances");
const SUBCITY = notRecorded("anything below the level of an agency (ZIP codes, neighborhoods, districts, wards or beats)");
const DAILY = notRecorded("daily figures in its summary tables; monthly and yearly figures are available");
// Option 3 batch 1 (P159): the established NIBRS shooting limitation and its proxy offer (lib/guardrails.ts nibrs-shooting-override);
// the proxy is offered, never substituted.
const SHOOTING = (text: string) =>
  `NIBRS does not track shootings as a category, so I can't apply "${text.trim()}". For fatal shootings, SHR has firearm homicides. The closest NIBRS figure is aggravated assault with a firearm, which also includes brandishing, pistol-whipping and threats, not only people who were shot; ask for "firearm aggravated assault victims" if that is what you want. I haven't answered with a number that leaves it out.`;
// Option 3 batch 1: the established demographic-rate limitation (P078) and unrecorded statements (P341).
export const DEMOGRAPHIC_RATE = (text: string) =>
  `I can't apply "${text.trim()}": a per-capita rate for a demographic group needs population denominators by race, sex or age that the FBI data does not include. I can show raw counts, or the group's share of reported victims, offenders or arrestees. I haven't answered with a number that leaves it out.`;
const DRUG_ACTIVITY = notRecorded("drug distribution or sales as its own measure (drug possession and drug offenses are counted)");
const STATEMENTS = notRecorded("what people said in interviews, or how they got a weapon");
const OVERDOSE = notRecorded("overdose deaths; drug offenses are not an overdose-death count");
const IMMIGRATION = notRecorded("immigration or citizenship status");
// Places grouped by politics ("states won by Trump", "blue states", "Democrat-run cities"): named plainly, never "I didn't
// understand" (bad-decline audit, 2026-11-06).
const ELECTION = declined("the data has no election results or party control, so places can't be grouped by them.");
const ELECTION_GROUP = String.raw`(?:(?:states?|cities|counties)\s+(?:that\s+)?(?:were\s+)?(?:won|carried)\s+by\s+(?:[\w.'-]+\s+){0,2}?[\w.'-]+(?=\s+(?:vs\.?|versus|and|or|compared|in|since|from)\b|\s*[?.!,]|\s*$)|(?:red|blue|swing|purple)\s+(?:states?|cities|counties)\b|(?:republican|democrat(?:ic)?|gop)[-\s](?:(?:led|run|controlled|governed)\s+)?(?:states?|cities|counties)\b|voted\s+for\s+\w+)`;
// Officers as victims (coordinator 2026-11-05: "murders of sheriffs in King County, Washington" had answered the county's
// total murders): no source here counts them, so they are declined by name, never answered with the total.
const OFFICER_VICTIMS = declined("we don't have LEOKA data.");
/** Officers as people, never an agency ("police department", "Sheriff's Office"). */
const OFFICERS = String.raw`(?:police(?!\s+(?:departments?|dept\b|agenc|districts?|reports?|stations?))(?:\s+officers?)?|law\s+enforcement(?:\s+officers?)?|peace\s+officers?|officers?|cops?|sheriffs?(?!['’]|\s+(?:offices?|departments?|dept\b))|deput(?:y|ies)|troopers?)`;
/** No one the officers acted on after the verb: "officers shot 10 people", "officers killed a suspect" are not victims. */
// Checked after the verb and after "dead" / "and killed" alike, so the optional words can't be skipped to get past it
// ("officers shot and killed a suspect", "officers killed five suspects": Codex officer review 02).
const OFFICER_OBJECT = String.raw`(?!(?:\s+(?:dead|and\s+killed))?\s+(?:\d|a\b|an\b|the\b|at\b|one\b|two\b|three\b|four\b|five\b|six\b|seven\b|eight\b|nine\b|ten\b|dozens?\b|several\b|many\b|multiple\b|hundreds?\b|people|persons?|men\b|women|someone|anyone|him\b|her\b|them\b|suspects?|civilians?|residents?|children|kids|teens?|black|white|unarmed|\w+\s+(?:people|persons|suspects|civilians|men|women|children|residents)\b))`;
/** Up to two place words before the officers ("Chicago police", "King County sheriffs"), never "women by". */
const OFFICER_PLACE = String.raw`(?:(?:(?!(?:by|with|and|or|in|from|for|at|the)\b)[A-Za-z.'’-]+\s+){1,2}(?:county\s+)?)?`;
const FENTANYL = notRecorded("fentanyl as its own drug type (it falls under broader narcotic categories)");

/* ------------------------------------------------------------------ rules --------------------------------------- */

/**
 * The same months of each year needs the years named somewhere in the question, or "each year": "murders through April" with no year is not
 * read as a rule (the old reading stays: the words are not understood), never every year in the data chosen for the user (scorecard 2026-11-17).
 */
const YEARS_NAMED = String.raw`(?:(?<=\b${YEAR}\b[^]*)|(?=[^]*\b${YEAR}\b)|(?=[^]*\b(?:each|every)\s+(?:calendar\s+)?year\b))`;
/** Month periods: recorded before places so "May 2025" is a period, never a place. */
const MONTH_PERIODS: Rule[] = [
  // The same months of each year (Jeff 2026-11-16, Q1): "through April", "first 6 months", "first half": January through that month. Kept as a
  // recognized part so the words stay in the question when it is asked back; the answer counts those months of each year named.
  { concept: "months-through", value: (m) => `months:${Number(monthNo(m[1]))}`, pattern: R(String.raw`${YEARS_NAMED}\b(?:(?:from\s+)?(?:january|jan)\s+(?:to|through|thru|until)|through|thru)\s+(${MONTH})\b(?!\s+(?:of\s+)?${YEAR})(?:\s+of\s+(?:each|every)\s+(?:calendar\s+)?year)?`) },
  { concept: "months-through", value: (m) => `months:${({ two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11 } as Record<string, number>)[m[1].toLowerCase()] ?? Number(m[1])}`,
    pattern: R(String.raw`${YEARS_NAMED}\b(?:in\s+)?(?:the\s+)?first\s+(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten|eleven)\s+months?\b(?:\s+of\s+(?:each|every)\s+(?:calendar\s+)?year)?`) },
  { concept: "months-through", value: () => "months:6", pattern: R(String.raw`${YEARS_NAMED}\b(?:in\s+)?(?:the\s+)?first\s+half\b(?:\s+of\s+(?:each|every|the)\s+(?:calendar\s+)?year)?`) },
  { concept: "period", value: (m) => `monthrange:${m[2]}-${monthNo(m[1])}:${m[4]}-${monthNo(m[3])}`, pattern: R(String.raw`\bfrom\s+(${MONTH})\s+(${YEAR})\s+(?:to|through|until|-)\s+(${MONTH})\s+(${YEAR})\b`) },
  // "January through June 2018": both months in the one year named after the second.
  { concept: "period", value: (m) => `monthrange:${m[3]}-${monthNo(m[1])}:${m[3]}-${monthNo(m[2])}`, pattern: R(String.raw`\b(?:from\s+)?(${MONTH})\s+(?:to|through|thru|until|-)\s+(${MONTH})\s+(${YEAR})\b`) },
  { concept: "period", value: (m) => `month:${m[2]}-${monthNo(m[1])}`, pattern: R(String.raw`\b(?:(?:in|for|during|of)\s+)?(${MONTH})\s+(${YEAR})\b`) },
];
const EARLY_CONCEPTS = new Set(["officer-victims", "election", "outside-us", "ori", "phase-unsupported", "rolling", "daily", "two-way-rank", "clearance-reason", "court", "sub-city", "peer", "cohort", "overdose-deaths", "immigration-status", "shooting", "demographic-rate", "statements", "meta-codes", "drug-activity"]); // meta-codes: before "list" and the measures

/** Filter values: `dimension:value`. Specific weapons before the generic gun words; values are NIBRS codes. */
const FILTERS: Rule[] = [
  // clearance reasons (exceptional means A-E) and methods
  { concept: "filter", value: () => "clearance:A", pattern: R(String.raw`\bdeath\s+of\s+(?:the\s+)?offenders?\b`) },
  { concept: "filter", value: () => "clearance:C", pattern: R(String.raw`\bin\s+custody\s+(?:of\s+another\s+jurisdiction|elsewhere)\b`) },
  { concept: "filter", value: () => "clearance:D", pattern: R(String.raw`\bvictims?\s+refused(?:\s+to\s+cooperate)?\b`) },
  { concept: "filter", value: () => "clearance:E", pattern: R(String.raw`\bjuvenile,?\s+no\s+custody\b`) },
  { concept: "filter", value: () => "clearance:exceptional", pattern: R(String.raw`\b(?:cleared\s+)?(?:by\s+exception(?:al\s+means)?|exceptionally(?:\s+cleared)?)\b`) },
  // weapons
  { concept: "filter", value: () => "weapon:12", pattern: R(String.raw`(?<!\b(?:possession|carrying)\s+of\s+(?:a\s+)?|\b(?:illegal|unlawful)\s+|\bcarrying\s+(?:a\s+)?(?:concealed\s+)?)\b(?:killed\s+)?(?:with\s+(?:a\s+)?)?handguns?\b(?!\s+(?:possession|laws?\s+violations?|laws?|violations?)\b)`) },
  { concept: "filter", value: () => "weapon:13", pattern: R(String.raw`\b(?:with\s+(?:a\s+)?)?rifles?\b`) },
  { concept: "filter", value: () => "weapon:14", pattern: R(String.raw`\b(?:with\s+(?:a\s+)?)?shotguns?\b`) },
  { concept: "filter", value: () => "weapon:20", pattern: R(String.raw`\b(?:with\s+(?:a\s+)?)?(?:knives|knife)\b`) },
  // Jeff 2026-11-24: "armed robbery" is a robbery with a firearm, knife or other weapon recorded (not hands/fists, unknown or none).
  { concept: "filter", value: () => "weapon:armed", pattern: R(String.raw`\barmed(?=\s+robber(?:y|ies)\b)`) },
  // Jeff 2026-12-03: "incidents with more than one victim" keeps the count in incidents; the victim count is a condition on the incident.
  { concept: "filter", value: () => "victims:multiple", pattern: R(String.raw`\b(?:more\s+than\s+one|multiple|two\s+or\s+more|2\+|several)\s+victims?\b`) },
  // Not a weapon law violation ("gun possession", "possession of a firearm": job AR6), which is its own crime.
  { concept: "filter", value: () => "weapon:firearm", pattern: R(String.raw`(?<!\b(?:possession|carrying)\s+of\s+(?:a\s+)?|\b(?:illegal|unlawful)\s+|\bcarrying\s+(?:a\s+)?(?:concealed\s+)?)\b(?:(?:that|which)\s+)?(?:involv(?:e|es|ing)\s+(?:the\s+)?use\s+of\s+a\s+)?(?:guns?|firearms?)\b(?!\s+(?:possession|laws?\s+violations?|laws?|violations?)\b)`) },
  // drugs
  { concept: "filter", value: () => "drug:E", pattern: R(String.raw`\bmarijuana\b|\bcannabis\b`) },
  { concept: "filter", value: () => "drug:L", pattern: R(String.raw`\bmeth(?:amphetamines?)?\b|\bamphetamines?\b`) },
  { concept: "filter", value: () => "drug:A", pattern: R(String.raw`\bcrack(?:\s+cocaine)?\b`) },
  { concept: "filter", value: () => "drug:B", pattern: R(String.raw`\bcocaine\b`) },
  { concept: "filter", value: () => "drug:D", pattern: R(String.raw`\bheroin\b`) },
  { concept: "fentanyl", pattern: R(String.raw`\bfentanyl\b`), state: "not-recorded", explanation: FENTANYL },
  // domestic violence categories
  { concept: "filter", value: () => "dv:intimate_partner", pattern: R(String.raw`\bintimate[-\s]partners?(?:\s+violence)?\b|\bipv\b`) },
  { concept: "filter", value: () => "dv:family", pattern: R(String.raw`\bfamily\s+violence\b|\bby\s+(?:family|household)\s+members?\b`) },
  // P169 (Jeff 2026-11-19): "domestic homicides" / "domestic murders" are the murders whose victim was an intimate partner or a family or household member.
  { concept: "filter", value: () => "dv:domestic", pattern: R(String.raw`\bdomestic(?:\s+violence)?(?=\s+(?:homicides?|murders?|killings?)\b)`) },
  // bias motivations
  { concept: "filter", value: () => "bias:21", pattern: R(String.raw`\banti[-\s]?(?:jewish|semitic)\b|\bantisemitic\b`) },
  { concept: "filter", value: () => "bias:12", pattern: R(String.raw`\banti[-\s]?black\b`) },
  { concept: "filter", value: () => "bias:11", pattern: R(String.raw`\banti[-\s]?white\b`) },
  { concept: "filter", value: () => "bias:32", pattern: R(String.raw`\banti[-\s]?(?:hispanic|latino)\b`) },
  { concept: "filter", value: () => "bias:14", pattern: R(String.raw`\banti[-\s]?asian\b`) },
  { concept: "filter", value: () => "bias:24", pattern: R(String.raw`\banti[-\s]?(?:islamic|muslim)\b`) },
  { concept: "filter", value: () => "bias:41", pattern: R(String.raw`\banti[-\s]?gay\b`) },
  { concept: "filter", value: () => "bias:lgbtq", pattern: R(String.raw`\banti[-\s]?(?:lgbtq?\+?|lgbt|glbt|lgbtqia\+?)(?![a-z])|\banti[-\s]?lesbian,?\s*gay,?\s*bisexual,?\s*(?:and\s+)?transgender\b`) },
  // property loss
  { concept: "filter", value: () => "loss:7", pattern: R(String.raw`\bstolen\b`) },
  { concept: "filter", value: () => "loss:5", pattern: R(String.raw`\brecovered\b`) },
  { concept: "filter", value: () => "loss:4", pattern: R(String.raw`\b(?:damaged|destroyed|vandali[sz]ed)\b`) },
  { concept: "filter", value: () => "loss:6", pattern: R(String.raw`\bseized\b`) },
  // people
  { concept: "filter", value: () => "sex:F", pattern: R(String.raw`\b(?:females?|wom[ae]n|girls?)\b`) },
  { concept: "filter", value: () => "sex:M", pattern: R(String.raw`\b(?:males?|m[ae]n|boys?)\b`) },
  { concept: "filter", value: () => "age:Under 18", pattern: R(String.raw`\b(?:(?:who\s+were\s+|aged\s+)?(?:under|younger\s+than|below)\s+(?:the\s+age\s+of\s+|age\s+)?18|juveniles?|youths?|minors?)\b`) },
  { concept: "filter", value: () => "race:B", pattern: R(String.raw`\bblack\b`) },
  { concept: "filter", value: () => "race:W", pattern: R(String.raw`\bwhite\b`) },
  { concept: "filter", value: () => "race:A", pattern: R(String.raw`\basian\b`) },
  { concept: "filter", value: () => "ethnicity:H", pattern: R(String.raw`\bhispanic\b|\blatin[oa]s?\b`) },
  // locations and relationships (values)
  { concept: "filter", value: () => "location:20", pattern: R(String.raw`\bat\s+(?:residences?|homes?)\b`) },
  { concept: "filter", value: () => "location:13", pattern: R(String.raw`\bon\s+(?:the\s+)?streets?\b`) },
  { concept: "filter", value: () => "location:22", pattern: R(String.raw`\bat\s+schools?\b(?!\s+(?:or|and)\s+college)`) },
  // FREEZE4 R3: the school and college LOCATION TYPES (not a named campus or university).
  { concept: "filter", value: () => "location:22", pattern: R(String.raw`\bat\s+(?:school\s+(?:or|and)\s+college|college)\s+(?:campus(?:es)?|locations?)\b`) },
  { concept: "filter", value: () => "location:18", pattern: R(String.raw`\bin\s+parking\s+lots?\b`) },
  // Option 3 batch 1 (OVER-REFUSAL-PLAN-r3.md): location codes 07 (convenience store) and 14 (hotel/motel), lib/nibrs-codes.ts.
  { concept: "filter", value: () => "location:07", pattern: R(String.raw`\b(?:at|in)\s+(?:a\s+|the\s+)?convenience\s+stores?\b`) },
  { concept: "filter", value: () => "location:14", pattern: R(String.raw`\b(?:at|in)\s+(?:a\s+|the\s+)?(?:hotels?|motels?)(?:\s*(?:\/|or|and)\s*motels?)?\b`) },
  // Stage 3b owner decision (plan r1.3): "commercial" = the business location types (lib/nibrs-codes.ts).
  { concept: "filter", value: () => "location:commercial", pattern: R(String.raw`\bcommercial\b`), when: (_m, q) => !WHERE_MOST_ONCE.test(q) },
  // P36 (Jeff 2026-12-06): "by someone they knew" is every relationship except stranger and unknown.
  { concept: "filter", value: () => "relationship:known", pattern: R(String.raw`\bby\s+(?:someone|somebody|a\s+person|people)\s+(?:they|the\s+victims?|victims?|he|she)\s+(?:knew|know|knows)\b|\bby\s+(?:someone|somebody|people)\s+known\s+to\s+(?:the\s+victims?|them)\b|\bby\s+(?:someone|somebody|people)\s+(?:they|the\s+victims?)\s+(?:were|was)\s+acquainted\s+with\b`) },
  { concept: "filter", value: () => "relationship:ST", pattern: R(String.raw`\bby\s+strangers\b|\bstrangers\b`) },
];

const WHERE_MOST = R(String.raw`\bwhere\s+(?:do|does|did|are|were)\s+(?:most|the\s+most)(?=\s+[\w\s]*?\b(?:occur|occurs|happen|happens|take\s+place|committed)\b)`);
export const WHERE_MOST_ONCE = R(WHERE_MOST.source, "i");
/** Breakdown dimensions ("by X"). Two-dimension forms the source holds as one declared dimension come first. */
const BREAKDOWNS: Rule[] = [
  { concept: "breakdown", value: () => "victim-offender-race", pattern: R(String.raw`\bby\s+(?:the\s+)?race\s+of\s+(?:the\s+)?victims?\s+and\s+(?:the\s+)?race\s+of\s+(?:the\s+)?offenders?\b|\bby\s+victim[-\s]offender\s+race\b`) },
  { concept: "breakdown", value: () => "clearance-method", pattern: R(String.raw`\bby\s+arrest\s+and\s+exceptional\s+means\b|\b(?:by\s+)?arrest\s+vs\.?\s+exceptional\b|\b(?:by\s+)?arrest\s+(?:vs\.?|versus|or)\s+(?:by\s+)?exception(?:al(?:ly)?)?(?:\s+means)?\b`) },
  { concept: "breakdown", value: () => "clearance-type", pattern: R(String.raw`\bby\s+(?:the\s+)?type\s+of\s+exceptional\b|\bby\s+(?:clearance\s+)?(?:type|status|category)\b|\band\s+clearance\s+status\b`) },
  // r2: whose age is kept ("by offender age" on a victims request is not a victim-age breakdown, Codex review-13).
  { concept: "breakdown", value: (m) => (m[1] ? `${m[1].toLowerCase()}-age` : "age"), pattern: R(String.raw`\bby\s+(?:(offender|victim)\s+)?age(?:\s+(?:groups?|ranges?))?\b`) },
  // "<dimension> breakdown" ("offender age breakdown for robberies"): the unit word before it stays its own part.
  { concept: "breakdown", value: (m) => ({ gender: "sex", "age group": "age" } as Record<string, string>)[m[1].toLowerCase()] ?? m[1].toLowerCase(), pattern: R(String.raw`\b(age group|age|sex|gender|race|ethnicity)\s+breakdown\b`) },
  // Option 3 batch 1 (P139): "into different categories" asks for the offenses within the family.
  { concept: "breakdown", value: () => "offense", pattern: R(String.raw`\b(?:in\s*to|into)\s+(?:(?:its|the|different|separate)\s+)?(?:categories|types|offenses|offense\s+types|crimes)\b|\bby\s+(?:offense|crime)(?:\s+type)?\b`) },
  { concept: "breakdown", value: () => "sex", pattern: R(String.raw`\bby\s+(?:sex|gender)\b`) },
  { concept: "breakdown", value: () => "race", pattern: R(String.raw`\bby\s+race\b`) },
  { concept: "breakdown", value: () => "ethnicity", pattern: R(String.raw`\bby\s+ethnicity\b`) },
  { concept: "breakdown", value: () => "weapon", pattern: R(String.raw`\bby\s+weapon(?:\s+types?)?\b`) },
  { concept: "breakdown", value: () => "location", pattern: R(String.raw`\bby\s+location(?:\s+types?)?\b`) },
  // "Where do most robberies occur - residences, streets, or commercial buildings?" asks for every location type, largest first.
  { concept: "breakdown", value: () => "location", pattern: WHERE_MOST },
  { concept: "breakdown", value: () => "hour", pattern: R(String.raw`\bby\s+(?:hour(?:\s+of\s+(?:the\s+)?day)?|time\s+of\s+day)\b`) },
  { concept: "breakdown", value: () => "relationship", pattern: R(String.raw`\bby\s+relationship(?:\s+to\s+(?:the\s+)?offenders?)?\b`) },
  { concept: "breakdown", value: () => "circumstance", pattern: R(String.raw`\bby\s+circumstances?\b`) },
  { concept: "breakdown", value: () => "drug", pattern: R(String.raw`\bby\s+drug\s+(?:type|category)\b`) },
  { concept: "breakdown", value: () => "bias", pattern: R(String.raw`\bby\s+bias(?:\s+motivation)?\b`) },
  // Jeff 2026-11-24: "most common bias" (or motivation) is the table of every bias, largest first, with a sentence naming the top one.
  { concept: "breakdown", value: () => "bias", pattern: R(String.raw`\b(?:the\s+)?(?:most\s+(?:common|frequent|prevalent)|top|leading)\s+(?:bias(?:es)?|motivations?)(?:\s*\/\s*(?:bias(?:es)?|motivations?)|\s+motivations?)?\b|\bwhat\s+(?:bias(?:es)?|motivations?)\b`) },
  // "and sex" right after another breakdown is a second breakdown (declined by the types: one breakdown only).
  { concept: "breakdown", value: (m) => (/^gender$/i.test(m[1]) ? "sex" : m[1].toLowerCase()), pattern: R(String.raw`\band\s+(sex|gender|race|ethnicity)\b`), when: (m, q) => /\bby\s+\w+(?:\s+\w+)?\s*$/i.test(q.slice(0, m.index)) },
];

/** Measures: offense codes or families. Specific before general. */
const MEASURES: Rule[] = [
  { concept: "measure", value: () => "motor_vehicle_theft", pattern: R(String.raw`\b(?:motor[-\s]vehicle|auto(?:mobile)?|car|vehicle)\s+thefts?\b`) },
  { concept: "measure", value: () => "theft_from_motor_vehicle", pattern: R(String.raw`\b(?:(?:motor\s+)?vehicle|car|auto)\s+burglar(?:y|ies)\b|\btheft\s+from\s+(?:a\s+)?(?:motor\s+)?vehicles?\b|\bcar\s+break[-\s]?ins?\b`) },
  { concept: "measure", value: () => "motor_vehicle_property", pattern: R(String.raw`\bmotor\s+vehicles?(?:\s+property)?\b|\bcars\b`), when: (_m, q) => /\bvalue\b|\bworth\b|\bdollars?\b/i.test(q) },
  { concept: "measure", value: () => "property_value", pattern: R(String.raw`\bproperty\b`), when: (_m, q) => /\bvalue\b|\bworth\b|\bdollars?\b/i.test(q) },
  { concept: "measure", value: () => "carjacking", pattern: R(String.raw`\bcarjack(?:ing|ings|ed)?\b`) },
  { concept: "measure", value: () => "domestic_violence", pattern: R(String.raw`\bdomestic\s+violence\b|\b(?<![a-z])dv(?![a-z])\b|\bdomestic\b`) },
  { concept: "measure", value: () => "hate_crime", pattern: R(String.raw`\bhate\s+crimes?\b|\bbias[-\s]motivated(?:\s+crimes?)?\b|(?<=\b(?:anti[-\s]?[a-z]+|antisemitic)\s)incidents?\b|\b(?:most\s+(?:common|frequent|prevalent)|top|leading)\s+(?:bias(?:es)?|motivations?)\b`) },
  { concept: "measure", value: () => "dui", pattern: R(String.raw`\bdui\b|\bdwi\b|\bdrunk\s+driving\b|\bdriving\s+under\s+the\s+influence\b`) },
  // Group B offenses (arrests only), 2026-11-11.
  { concept: "measure", value: () => "disorderly_conduct", pattern: R(String.raw`\bdisorderly\s+conduct\b|\bdisorderly\b`) },
  { concept: "measure", value: () => "drunkenness", pattern: R(String.raw`\bdrunkenness\b|\bpublic\s+intoxication\b|\bdrunk\s+in\s+public\b`) },
  { concept: "measure", value: () => "liquor_law", pattern: R(String.raw`\bliquor\s+laws?(?:\s+violations?)?\b|\bunderage\s+drinking\b`) },
  { concept: "measure", value: () => "curfew_loitering", pattern: R(String.raw`\bcurfew\b|\bloitering\b|\bvagrancy\b`) },
  { concept: "measure", value: () => "trespass", pattern: R(String.raw`\btrespass(?:ing)?\b`) },
  { concept: "measure", value: () => "peeping_tom", pattern: R(String.raw`\bpeeping\s+toms?\b`) },
  // Job AR6: "gun possession", "firearm possession", "weapons law violations" are weapon law violations (520), never
  // drug possession; "gun arrests" alone stays a firearm condition.
  { concept: "measure", value: () => "weapon_law", pattern: R(String.raw`\b(?:illegal\s+|unlawful\s+)?(?:guns?|firearms?|handguns?|weapons?)\s+(?:possession|law\s+violations?|laws?\s+violations?|violations?)\b|\bweapons?\s+laws?\b|\b(?:(?:illegal|unlawful)\s+)?(?:possession|carrying)\s+of\s+(?:a\s+)?(?:guns?|firearms?|weapons?)\b|\bcarrying\s+(?:a\s+)?(?:concealed\s+)?(?:guns?|firearms?|weapons?)\b`) },
  { concept: "measure", value: () => "drug_possession", pattern: R(String.raw`\bdrug\s+possession\b|(?<!\b(?:guns?|firearms?|handguns?|weapons?)\s)\bpossession\b(?!\s+of\s+(?:a\s+)?(?:guns?|firearms?|weapons?))|\bdrug(?:\/narcotic)?\s+(?:offenses?|violations?)\b|\bdrugs?\b|\bnarcotics?\b`) },
  // P32: "sexual assaults" is asked about like "sex offenses" (which sex offenses), never read as aggravated assault.
  // Not "sexual assault kits" or "sex offender registrations" (Codex P32 review 01.2): those aren't offenses.
  { concept: "measure", value: () => "sex_offense", pattern: R(String.raw`\b(?:all\s+)?(?:forcible\s+)?sex(?:ual)?\s+(?:offenses?|crimes?|assaults?)\b(?!\s+(?:kits?|evidence|exams?|nurses?|forensic|registr\w*|backlogs?))`) },
  // "Crimes against persons" is the NIBRS category (Jeff 2026-12-03), counted by victim; never "against" as a comparison.
  { concept: "measure", value: () => "person_crimes", pattern: R(String.raw`\b(?:all\s+)?(?:nibrs\s+)?(?:crimes?|offen[cs]es?)\s+against\s+(?:persons?|people)\b`) },
  { concept: "measure", value: () => "violent_crime", pattern: R(String.raw`\b(?:total\s+)?violent(?:\s+(?:crimes?|offenses?))?\b`) },
  { concept: "measure", value: () => "property_crime", pattern: R(String.raw`\b(?:total\s+)?property(?:\s+(?:crimes?|offenses?))\b`) },
  { concept: "measure", value: () => "all_crime", pattern: R(String.raw`\b(?:total|all|overall)\s+(?:crimes?|offenses?)\b`) },
  // P10 (Jeff 2026-11-16): "all homicides" adds justifiable homicide (09C) beside murder and negligent manslaughter.
  { concept: "measure", value: () => "homicide_all", pattern: R(String.raw`\ball\s+(?:homicides?|homicide\s+types)\b`) },
  // P163 (Jeff 2026-11-19): justifiable homicide is its own measure (a felon killed by a private citizen or by police), never murder.
  { concept: "measure", value: () => "justifiable_homicide", pattern: R(String.raw`\bjustifiable\s+(?:homicides?|killings?)\b`) },
  { concept: "measure", value: () => "homicide", pattern: R(String.raw`\bhomicides?\b`) },
  { concept: "measure", value: () => "murder", pattern: R(String.raw`\bmurders?\b|\bkillings?\b`) },
  { concept: "measure", value: () => "rape", pattern: R(String.raw`\brapes?\b`) },
  { concept: "measure", value: () => "robbery", pattern: R(String.raw`\brobber(?:y|ies)\b`) },
  { concept: "measure", value: () => "aggravated_assault", pattern: R(String.raw`\baggravated\s+assaults?\b`) },
  { concept: "measure", value: () => "simple_assault", pattern: R(String.raw`\bsimple\s+assaults?\b`) },
  // A bare "assault" names no kind (coordinator 2026-11-06): NIBRS asks which (aggravated, simple, intimidation or all);
  // Crime Index and Current Trends hold aggravated assault only and answer it, named. "All assaults" and "assault
  // offenses" are the three together; "intimidation" is its own.
  { concept: "measure", value: () => "assault_offenses", pattern: R(String.raw`\ball\s+assaults?\b|\bassault\s+offen[cs]es\b`) },
  { concept: "measure", value: () => "intimidation", pattern: R(String.raw`\bintimidations?\b`) },
  { concept: "measure", value: () => "kidnapping", pattern: R(String.raw`\bkidnap(?:ping|pings|ped)?s?\b`) },
  { concept: "measure", value: () => "assault", pattern: R(String.raw`(?<!\b(?:aggravated|simple|sexual|sex|agg\.?|felony)\s)\bassaults?\b(?!\s+(?:on|against|of)\s+(?:police|officers?|law))(?![\s-]+(?:rifles?|weapons?|guns?|pistols?|style|offen[cs]es)\b)`) },
  { concept: "measure", value: () => "shoplifting", pattern: R(String.raw`\bshoplifting\b`) },
  { concept: "measure", value: () => "burglary", pattern: R(String.raw`\bburglar(?:y|ies)\b|\bbreak[-\s]?ins?\b`) },
  { concept: "measure", value: () => "theft", pattern: R(String.raw`\blarcen(?:y|ies)\b|\bthefts?\b`) },
  { concept: "measure", value: () => "arson", pattern: R(String.raw`\barsons?\b`) },
];

const RULES: Rule[] = [
  // ---- typed agency codes: ask by name ----
  { concept: "ori", pattern: R(String.raw`\bORI\s*[:#]?\s*[A-Z0-9]{7,9}\b|\b[A-Z]{2}\d{7}\b`, "g"), state: "not-interpreted",
    explanation: declined("I can't look an agency up by its ORI code here; please ask by the agency's name.") },
  // ---- preserved operations ----
  { concept: "peer", value: (m) => `peer:${(/(\d+)/.exec(m[0]) ?? ["", ""])[1]}`, pattern: R(String.raw`\b(?:increase|raise|change|go)\s+(?:it\s+)?to\s+\d+\s+(?:comparable|similar(?:ly)?[-\s]?(?:sized?)?|peer)\s+(?:agencies|departments|cities)\b`) },
  { concept: "peer", value: (m) => `peer:${(/(\d+)/.exec(m[0]) ?? ["", ""])[1]}`, pattern: R(String.raw`\b(?:\d+\s+)?(?:other\s+)?(?:agencies|departments|cities)\s+of\s+(?:similar|comparable)\s+size\b|\b(?:\d+\s+)?(?:(?:similar(?:ly)?[-\s]?(?:sized?)?|comparable)\s+(?:agencies|departments|cities)|peers?)\b`) },
  { concept: "coverage-lookup", value: () => "coverage", pattern: R(String.raw`\bwhat\s+(?:years\s+of\s+)?data\s+(?:do\s+you\s+have|is\s+available|are\s+available|exists?)\b|\bwhat\s+years(?:\s+of\s+data)?(?:\s+do\s+you\s+have)?\b|(?<!\ball\s)\bavailable\s+(?:data|years)\b|\bdata\s+coverage\b|\bcoverage\b`) },  // "all available years" is every year (Codex reader-period review 01)
  { concept: "completeness", value: () => "completeness", pattern: R(String.raw`\b(?:completeness|complete|up\s+to\s+date|finali[sz]ed|final)\b`),
    when: (_m, q) => detectCompletenessQuestion(q) !== null },
  { concept: "cohort", value: () => "consistent-reporters", pattern: R(String.raw`\b(?:for\s+)?(?:consistent(?:ly)?|continuous(?:ly)?)\s+report(?:ers|ing(?:\s+agencies)?)\b|\bagencies\s+that\s+reported\s+every\s+year\b`) },
  { concept: "explain", value: () => "explain", pattern: R(String.raw`\bwhy\b|\bhow\s+come\b|\bwhat\s+explains?\b|\breasons?\s+(?:for|why|behind)\b|\bcauses?\s+(?:of|for|behind)\b|\bexplain(?:s|ed)?\b|\bwhat\s+(?:made|caused|causes|drives?|led\s+to)\b|\bfactors?\s+(?:that\s+)?(?:correlat\w*|drive|affect|influence|explain)\b|\b(?:effects?|impacts?)\s+of\b|\b(?:has|have|had)\s+(?:affected|impacted|influenced)\b|\bevidence\s+(?:for|of)\s+why\b`) },
  // ---- a clearance reason that contains a court word: claimed before the court words ----
  { concept: "clearance-reason", value: () => "clearance:B", pattern: R(String.raw`\b(?:the\s+)?prosecution\s+(?:was\s+|were\s+|being\s+)?declined\b|\bprosecution[-\s]declined\b`) },
  // Option 3 batch 1 (P202): "offense codes", "list of … codes": a question about the codes themselves.
  { concept: "meta-codes", pattern: R(String.raw`\blist\s+of\s+(?:[a-z]+\s+){0,3}codes\b|(?<=\blist\s)of\s+(?:[a-z]+\s+){0,3}codes\b|\b(?:offen[cs]e|ucr|nibrs|crime)\s+codes?\b|\bcodes?\s+(?:list|definitions?)\b`) },
  // ---- not recorded in NIBRS ----
  // Option 3 batch 1 (P078): a per-group crime rate needs population denominators the source does not hold (the established
  // demographic-rate limitation, lib/capability-overrides.ts).
  { concept: "demographic-rate", pattern: R(String.raw`\b(?:people\s+)?commit\s+more\s+crimes?\b|\bproportion(?:al(?:ly)?)?[-\s]?wise\b|\bproportionally\b|\bdisproportionate(?:ly)?\b`), state: "not-recorded", explanation: DEMOGRAPHIC_RATE },
  // Engine 2, rule 3 (Jeff 2026-11-12): what the data doesn't record is declined in plain words, before any place, period
  // or crime is asked. One sentence each, in the style of the court and sub-city refusals above.
  { concept: "no-census-data", pattern: R(String.raw`\b(?:poverty(?:\s+(?:line|rates?|levels?))?|census\s+data|household\s+income|median\s+income|unemployment(?:\s+rates?)?)\b`), state: "not-recorded", explanation: notRecorded("poverty, income or other census population characteristics") },
  { concept: "no-traffic-deaths", pattern: R(String.raw`\b(?:vehicle|traffic|car|auto(?:mobile)?|motor\s+vehicle)\s+(?:deaths?|fatalities|crashes|accidents?|collisions?)\b`), state: "not-recorded", explanation: notRecorded("traffic fatalities or vehicle crashes") },
  { concept: "no-health-data", pattern: R(String.raw`\b(?:(?:public\s+|mental\s+)?health|medical|hospital)\s+(?:data|records?|statistics)\b`), state: "not-recorded", explanation: notRecorded("health data") },
  { concept: "no-suicides", pattern: R(String.raw`\bsuicides?\b`), state: "not-recorded", explanation: notRecorded("suicides") },
  { concept: "no-corrections", pattern: R(String.raw`\b(?:recidivism|recidivists?|re-?offend(?:ing|ers?)|parole|probation|prison\s+(?:population|sentences?|terms?)|jail\s+population)\b`), state: "not-recorded", explanation: notRecorded("corrections or repeat offending (recidivism, prison, probation or parole); it records crimes reported to police, arrests and clearances") },
  { concept: "no-population-by-race", pattern: R(String.raw`\b(?:african[-\s]american|black|white|hispanic|latino|latina|asian|native\s+american)\s+population\b`), state: "not-recorded", explanation: notRecorded("population by race or ethnicity, so places can't be ranked or grouped by it") },
  { concept: "no-documents", pattern: R(String.raw`\b(?:flow\s*charts?|strategy\s+diagrams?|road\s*maps?|fact\s*sheets?|vcrr)\b`), state: "not-recorded", explanation: notRecorded("program documents, strategy diagrams or fact sheets") },
  { concept: "no-evidence-records", pattern: R(String.raw`\b(?:dna|video|surveillance|body[-\s]?cam(?:era)?s?|cctv|fingerprints?|forensic)\s+(?:evid\w+|footage|recordings?)\b`), state: "not-recorded", explanation: notRecorded("investigative evidence such as DNA or video") },
  { concept: "no-gun-discharge", pattern: R(String.raw`\b(?:the\s+)?discharg(?:e|ed|es|ing)(?:\s+use)?(?:\s+of)?(?:\s+(?:a|the))?\b`), state: "not-recorded", explanation: notRecorded("whether a firearm was fired; it records that a firearm was involved") },
  { concept: "no-firearms-trafficking", pattern: R(String.raw`(?<!\b(?:human|sex|labor|drug|narcotics?)\s+)\btraffick(?:ing|ers?)\b`), state: "not-recorded", explanation: notRecorded("firearms trafficking as its own measure") },
  { concept: "no-fines-fees", pattern: R(String.raw`\bfines?\s+(?:or|and)\s+fees\b|\b(?:court|criminal|legal)\s+(?:fines?|fees)\b|\bfines\b`), state: "not-recorded", explanation: notRecorded("court fines or fees; it records crimes reported to police, arrests and clearances") },
  { concept: "no-housing-type", pattern: R(String.raw`\b(?:multi[-\s]?family|single[-\s]?family)(?:\s+(?:apartment|complexes|buildings?|properties|homes?|houses?|residences?|dwellings?|units?))*\b`), state: "not-recorded", explanation: notRecorded("single-family versus multifamily housing or individual apartment complexes; the data stops at the agency level") },
  { concept: "no-metro-areas", pattern: R(String.raw`\bmetro(?:politan)?\s+areas?\b|\bmsas?\b|\bcbsas?\b`), state: "not-recorded", explanation: notRecorded("metropolitan areas; places here are agencies, counties, states or the nation") },
  // Police-involved domestic violence (an offender who is a police officer): occupation is not recorded, so the question is declined, never answered as all domestic violence.
  { concept: "no-police-involved", pattern: R(String.raw`\b(?:police|officer|law[-\s]enforcement)[-\s]involved\b`), state: "not-recorded", explanation: notRecorded("whether an offender is a police officer or any other occupation") },
  { concept: "no-police-killings", pattern: R(String.raw`\b(?:killed|deaths?|fatalities)\s+(?:by|from|at\s+the\s+hands\s+of)\s+(?:the\s+)?(?:police|law\s+enforcement(?:\s+officers?)?|cops|officers|sheriffs?|deput(?:y|ies))\b`), state: "not-recorded", explanation: notRecorded("deaths caused by law enforcement; it does not count them comprehensively") },
  // Option 3 batch 1 (P367): "or distribution of", "sales of drugs": not a separate NIBRS measure.
  { concept: "drug-activity", pattern: R(String.raw`\b(?:or|and)\s+(?:distribution|distributing|dealing|sales?|selling|trafficking)(?:\s+of)?\b|\b(?:distribution|dealing|sales?|selling|trafficking)\s+of\s+(?:drugs?|narcotics?)\b`), state: "not-recorded", explanation: DRUG_ACTIVITY },
  // Option 3 batch 1 (P341): what people said, or how they got a weapon, is not recorded.
  { concept: "statements", pattern: R(String.raw`\bclaim(?:s|ed)?\s+(?:in\s+(?:an\s+)?interviews?\s+)?(?:to\s+have|that\s+they\s+had)\s+(?:unrestricted\s+)?access\s+to\s+(?:the\s+|a\s+)?(?:guns?|firearms?|weapons?)\b`), state: "not-recorded", explanation: STATEMENTS },
  // Option 3 batch 1 (P159): shootings, longest phrase first so "shooting victimizations" is one part.
  { concept: "shooting", pattern: R(String.raw`\b(?:shooting\s+(?:victims?|victimizations?|incidents?)|people\s+(?:who\s+(?:were|got)\s+)?shot|gunshot\s+(?:victims?|wounds?)|shootings?)\b`), state: "not-recorded", explanation: SHOOTING },
  // Option 3 batch 1 (2026-10-21, carried from the reverted #36): overdose deaths and immigration/citizenship status
  // are not recorded, so they are refused by name rather than as unread words. Claimed early, before the drug and place words.
  { concept: "overdose-deaths", pattern: R(String.raw`\b(?:(?:drug|opioid|opiate|fentanyl|heroin)\s+)?overdos(?:e|es|ed|ing)(?:\s+(?:deaths?|fatalities|victims?))?\b`), state: "not-recorded", explanation: OVERDOSE },
  // A country outside the United States (redesign test 2026-11-04: "robberies in Paris, France in 2025" had been "I
  // didn't understand 'France'"): declined plainly. Never a U.S. place (Codex follow-up-rewrites re-check 01): not after
  // "New" ("New Mexico", any spacing), and not when the next word continues a place name ("Mexico Missouri", "Brazil,
  // Indiana", "China Grove, Texas"); only a country standing alone, followed by the end, punctuation or a plain word
  // ("in 2024", "since", "and"). City names shared with U.S. cities (Toronto, Vancouver) are not listed.
  { concept: "outside-us", pattern: R(String.raw`\b(?:canada|mexico|france|england|britain|united\s+kingdom|scotland|ireland|germany|italy|spain|portugal|netherlands|sweden|norway|japan|china|india|pakistan|brazil|argentina|australia|new\s+zealand|russia|ukraine|israel|nigeria|south\s+africa|haiti|philippines|el\s+salvador|honduras|guatemala|colombia|venezuela|london,?\s+(?:england|uk)|paris,?\s+france)\b`), state: "not-recorded",
    when: (m, q) => !/\bnew\s*$/i.test(q.slice(0, m.index))
      && !/^\s*,?\s*(?!(?:in|during|from|since|for|by|and|or|vs\.?|versus|compared|between|over|per|to|through|of|with|at|on|the|last|this|over|before|after|between|year|years|month|months)\b)[a-z]/i.test(q.slice(m.index + m[0].length)),
    explanation: declined("the data covers U.S. law enforcement agencies only.") },
  // Officers as victims: "murders of police", "assaults on King County sheriffs", "officers killed", "police deaths",
  // "killed in the line of duty". Not "killed by police" (people killed by officers) nor an agency's name.
  { concept: "officer-victims", pattern: R([
    String.raw`\b(?:murders?|homicides?|killings?|deaths?|fatalities|(?:aggravated\s+)?assaults?|shootings?|attacks?|ambush(?:es)?)\s+(?:of|on|against)\s+(?:the\s+)?${OFFICER_PLACE}${OFFICERS}\b`,
    String.raw`\b(?:police|officer|cop|deputy|trooper|sheriff)s?\s+(?:deaths|fatalities|victims?)\b`,
    // "with sheriffs as victims", "victims who were officers" (Codex officer review 01).
    String.raw`\b${OFFICERS}\s+as\s+(?:the\s+)?victims?\b|\bvictims?\s+(?:who\s+)?(?:were|are|was|is)\s+(?:a\s+|an\s+)?${OFFICERS}\b`,
    // Officers who were killed, not officers who killed someone ("officers killed 10 people"). With officers as the
    // subject, "killed by" and "killed with" are still the officers' deaths ("sheriffs killed with firearms").
    String.raw`\b${OFFICERS}\s+(?:who\s+)?(?:were\s+|was\s+|being\s+|got\s+)?(?:killed|murdered|assaulted|injured|ambushed|attacked)\b${OFFICER_OBJECT}`,
    String.raw`\b(?:officers?|police|cops?|deput(?:y|ies)|troopers?)\s+(?:(?:were|was|being|got)\s+)?shot\b(?:\s+(?:dead|and\s+killed))?${OFFICER_OBJECT}`,
    String.raw`\bkilled\s+in\s+(?:the\s+)?(?:line\s+of\s+duty|action)\b|\bleoka\b`,
  ].join("|")), state: "not-recorded", explanation: OFFICER_VICTIMS },
  // One phrase for "red states vs blue states" (each side alone would name the limit twice).
  { concept: "election", pattern: R(String.raw`\b${ELECTION_GROUP}(?:\s+(?:vs\.?|versus|and|or|compared\s+(?:to|with))\s+${ELECTION_GROUP})?`), state: "not-recorded", explanation: ELECTION },
  { concept: "immigration-status", pattern: R(String.raw`\b(?:(?:legal|illegal|undocumented|documented|unauthorized|recent|new)\s+)*(?:(?:u\.?s\.?|american|naturali[sz]ed|native[-\s]born)\s+citizens?|(?<=\b(?:by|among)\s+(?:the\s+)?)citizens\b|citizen\s+status|immigrants?|migrants?|immigration(?:[-\s]status)?|citizenship(?:[-\s]status)?|residency\s+status|non[-\s]?citizens?|noncitizens?|illegal\s+aliens?|undocumented(?:\s+(?:people|persons|individuals|residents))?|refugees?|asylum[-\s]seekers?|foreign[-\s](?:born|nationals?)|deportees?|visa\s+holders?|green[-\s]card\s+holders?)\b`), state: "not-recorded", explanation: IMMIGRATION },
  { concept: "court", pattern: R(String.raw`\bconvict(?:ions?|ed|s)?\b|\bsentenc(?:es?|ed|ing)\b|\bprosecutions?\b|\bprosecutors?\b|\bprosecuted\b|\bdefendants?\b|\bcourts?\b|\bprobation\b|\bparole\b`), state: "not-recorded", explanation: COURT },
  // Never the District of Columbia ("murders in the District of Columbia", "for the District": bad-decline audit,
  // 2026-11-06, had declined DC as a district).
  { concept: "sub-city", pattern: R(String.raw`\bzip\s*codes?\b|\bzip\b|\bneighbou?rhoods?\b|\bdistricts?\b(?!\s+of\s+columbia)|\bprecincts?\b|\bwards?\b|\bbeats?\b|\bcensus\s+tracts?\b`), state: "not-recorded", explanation: SUBCITY,
    when: (m, q) => !(m[0] === "District" && /\bthe\s+$/i.test(q.slice(0, m.index))) },
  { concept: "daily", pattern: R(String.raw`\bby\s+(?:the\s+)?day\b|\bper\s+day\b|\beach\s+day\b|\bdaily\b|\bday[-\s]by[-\s]day\b`), state: "not-recorded", explanation: DAILY },
  { concept: "two-way-rank", pattern: R(String.raw`\b(?:(?:what|which)\s+)?(?:crime|offen[cs]e)(?:\s+type)?\s+and\s+(?:where|which\s+(?:state|city|agency))\b`), state: "not-interpreted",
    explanation: declined("that asks for two rankings at once (which offense and which place); ask for one ranking at a time.") },
  { concept: "phase-unsupported", pattern: R(String.raw`\b(?:early|mid|late)[-\s]?(?:(?:19|20)\d0'?s|${YEAR}s?)\b|\b(?:the\s+)?(?:19|20)\d0'?s\b`), state: "not-interpreted",
    explanation: declined("I can't turn that into specific years; please give the years (for example \"from 2020 to 2023\").") },
  // ---- rolling windows and months (before the year rules) ----
  // r2: "rolling 12-month violent crime totals" -- "totals" after the measure is the rolling sum (Codex extra-5/6).
  { concept: "rolling", value: () => "rolling12", pattern: R(String.raw`\btotals\b`), when: (m, q) => /\b(?:rolling|trailing)\s+(?:12|twelve)[-\s]?months?\b/i.test(q.slice(0, m.index)) },
  // Rolling windows of any length the question names (Jeff 2026-11-05: "rolling shouldn't just be 12 months"), as a
  // total or, named so, an average (Jeff: "Answer the average"): "rolling over 6 months", "12 months rolling", "rolling
  // 12m", "12m rolling", "on a rolling 3 month basis", "3-month rolling average", "rolling 2-year". A window in days or
  // weeks is not read. No length named ("rolling average", "rolling sum"): asked (Jeff: "Ask which length"). The value
  // stays "rolling12" for the 12-month total (the live tab's binding reads it); "rolling:N", "rolling-avg:N" otherwise,
  // with "?" for no length.
  { concept: "rolling", value: (m) => rollingValue(m[0]), pattern: R(String.raw`${ROLLING_WINDOW}`) },
  { concept: "rolling", value: (m) => rollingValue(m[0]), pattern: R(String.raw`\b(?:rolling|moving|trailing)\s+(?:averages?|avg|means?|sums?|totals?|counts?|basis)\b|\brolling\b(?!\s+(?:back|out|stone|thunder|in\b))`),
    when: (m, q) => !new RegExp(ROLLING_WINDOW, "i").test(q) },
  ...MONTH_PERIODS,
  // ---- periods (the accepted Historical forms) ----
  { concept: "period", value: (m) => `range:${m[1]}:${m[2]}`, pattern: R(String.raw`\bfrom[.,:]?\s+(${YEAR})\s*(?:-|–|—|to|through|thru|until|till)\s*(${YEAR})\b`) },
  { concept: "period", value: (m) => `years:${m[1]}:${m[2]}`, pattern: R(String.raw`\b(?:for|in)\s+(${YEAR})\s+and\s+(${YEAR})\b`) },
  // Three or more years named one by one ("in 2020, 2021, and 2022"): the same separate-years period, every year kept.
  { concept: "period", value: (m) => `years:${m[0].match(/(?:19|20)\d{2}/g)!.join(":")}`, pattern: R(String.raw`\b(?:for|in)\s+${YEAR}(?:\s*,\s*${YEAR})+\s*,?\s*(?:and|or)\s+${YEAR}\b`) },
  { concept: "period", value: (m) => `between:${m[1]}:${m[2]}`, pattern: R(String.raw`\bbetween\s+(${YEAR})\s+and\s+(${YEAR})\b`) },
  // Reader cluster 3 (2026-11-05): a year to the latest the source has, in the query log's words ("2018 to present",
  // "from 2014 to today", "to the most recent data", "through the most recent month", "to most current"): since that year.
  { concept: "period", value: (m) => `since:${m[1]}`, pattern: R(String.raw`\b(?:(?:since|starting(?:\s+in)?|beginning(?:\s+in)?|from)\s+)?(${YEAR})\s*(?:-|–|—|to|through|thru|until|till)\s*(?:the\s+)?(?:present(?:\s+day)?|now|today|date|current(?:\s+(?:year|data))?|most\s+(?:recent|current)(?:\s+(?:data|year|month|available(?:\s+data)?))?|latest(?:\s+(?:data|year|month))?)\b`) },
  { concept: "period", value: (m) => `since:${m[1]}`, pattern: R(String.raw`\b(?:since|starting(?:\s+in)?|beginning(?:\s+in)?|from)\s+(${YEAR})(?:\s*(?:-|–|to|through|until)\s*(?:the\s+)?(?:present|now|today|current(?:\s+year)?)|\s+on(?:wards?)?)?\b`) },
  // "a 5-year history": the last 5 years.
  { concept: "period", value: (m) => `last:${m[1]}`, pattern: R(String.raw`\b(?:an?\s+)?(\d{1,2})[-\s]year\s+history\b`) },
  // Every year the source has (D5, Jeff 2026-11-04: "show every year we have"): "as far back as you can", "for as many
  // years as possible", "all available years", "the full history of", "historical(ly)", "from the beginning of the data".
  { concept: "grain", value: () => "year", pattern: R(String.raw`\b(?:from\s+)?as\s+far\s+back\s+as\s+(?:you\s+can|possible|available|(?:there\s+is|we\s+have)\s+data|(?:the\s+)?data\s+(?:goes|exists|allows)|it\s+goes)\b|\bfor\s+as\s+many\s+years\s+as\s+(?:possible|available|you\s+(?:can|have))\b|\b(?:for\s+)?all\s+(?:available\s+)?years\b|\bevery\s+year\s+available\b|\b(?:from\s+)?(?:the\s+)?beginning\s+of\s+(?:the\s+)?(?:data|records)(?:\s+(?:until|to|through)\s+(?:the\s+)?present)?\b|\b(?:the\s+)?full\s+history(?:\s+of)?\b|\bhistorical(?:ly)?\b|\bsince\s+(?:records|data)\s+(?:began|start(?:ed)?)\b`) },
  { concept: "period", value: (m) => `range:${m[1]}:${m[2]}`, pattern: R(String.raw`\b(${YEAR})\s*(?:-|–|—|to|through|thru)\s*(${YEAR})\b`) },
  { concept: "period", value: (m) => `last:${numberToken(m[1])}`, pattern: R(String.raw`\b(?:over\s+|in\s+|for\s+|during\s+)?(?:the\s+)?(?:last|past|previous|prior)\s+(${NUMBER})\s+(?:(?:full|complete|calendar)\s+)?years\b`) },
  // "going back at least 15 years" (Jeff 2026-12-03): the last 15 complete years; "at least" asks for no more than that here.
  { concept: "period", value: (m) => `last:${numberToken(m[1])}`, pattern: R(String.raw`\b(?:going|looking|reaching)\s+back\s+(?:at\s+least\s+|about\s+|around\s+|over\s+)?(${NUMBER})\s+(?:(?:full|complete|calendar)\s+)?years\b`) },
  { concept: "period", value: () => "lastyear", pattern: R(String.raw`\b(?:in\s+)?last\s+year\b`) },
  // "the current murder trend": Current Trends' recent months (Jeff 2026-11-05: "current trends" is Current Trends').
  // Read as its own part; the answer fills the months from the release (lib/nibrs-shadow/answer.ts).
  { concept: "recent", value: () => "recent", pattern: R(String.raw`\bcurrent(?:ly)?\b(?=\s+(?:[a-z]+\s+){0,2}trends?\b)|\bcurrent(?:ly)?\b(?=\s+trending\b)`) },
  { concept: "period", value: () => "latest", pattern: R(String.raw`\b(?:in\s+|for\s+)?(?:the\s+)?(?:latest|most\s+recent)\s+(?:year|data)(?:\s+available)?\b`) },
  { concept: "period", value: (m) => `year:${m[1]}`, pattern: R(String.raw`\b(?:in|for|during|using|of)\s+(${YEAR})(?:\s+data)?\b`) },
  { concept: "period", value: (m) => `year:${m[1]}`, pattern: R(String.raw`\b(${YEAR})\b`) },
  // ---- population thresholds (accepted Historical forms) ----
  { concept: "threshold", value: (m) => thresholdValue(m[0]), pattern: R(String.raw`\(?\b(?:(?:with|having)\s+)?(?:an?\s+)?(?:(?:populations?|pop\.?)\s+(?:of\s+)?)?(?:at\s+least|over|above|more\s+than|greater\s+than|exceeding|under|below|less\s+than|fewer\s+than|at\s+most|min(?:imum)?(?:\s+of)?|max(?:imum)?(?:\s+of)?)\s+\d[\d,]*(?:\.\d+)?(?:\s*(?:k\b|thousand\b|m\b|million\b))?(?:\s*\+)?(?:\s+${POP_WORD})?(?:\s+or\s+(?:more|larger|greater))?\)?`),
    // A bare "over 50,000" right after a place-type word ("Texas cities over 50,000") is a population floor too (capability state-city-list);
    // only for a floor word and a figure of 1,000 or more, so "cities with over 5 murders" is still not read as one.
    when: (m, q) => /(?:population|pop\b|pop\.|people|residents|persons|inhabitants|\d\s*k\b|thousand|million|\bmin\b|\bmin(?:imum)?\b)/i.test(m[0])
      || (/^(?:at\s+least|over|above|more\s+than|greater\s+than|exceeding)\s+\d/i.test(m[0]) && Number(m[0].replace(/^\D+/, "").replace(/,/g, "").match(/^\d+/)?.[0] ?? 0) >= 1000
        && /\b(?:cit(?:y|ies)|towns?|agencies|departments|jurisdictions)\s+$/i.test(q.slice(0, m.index))) },
  { concept: "threshold", value: (m) => thresholdValue(m[0]), pattern: R(String.raw`\b(?:of\s+)?\d[\d,]*\s*(?:k|thousand|million)?\s*(?:${POP_WORD}\s+)?(?:or\s+(?:more|larger|greater)|\+)(?:\s+${POP_WORD})?`),
    when: (m) => /(?:population|people|residents|persons|inhabitants|\d\s*k\b|thousand|million)/i.test(m[0]) },
  // ---- shares (the structure is read by the types from where the words sit) ----
  { concept: "share", value: () => "share", pattern: R(String.raw`\b(?:what|which)\s+(?:share|percent(?:age)?|proportion|portion)\s+of\b|\b(?:the\s+)?(?:share|percent(?:age)?|proportion|portion)\s+of\b|\bas\s+a\s+(?:share|percent(?:age)?|proportion)\s+of\b|\bshares?\b|\bpercent(?:age)?\b|\bproportion\b`) },
  // ---- clearance words ----
  { concept: "clearance", value: () => "rate", pattern: R(String.raw`\bclearance\s+rates?\b`) },
  { concept: "clearance", value: () => "clearances", pattern: R(String.raw`\bclearances?\b(?!\s+(?:type|status|category)\b)`) },
  { concept: "clearance", value: () => "cleared", pattern: R(String.raw`\b(?:were\s+|was\s+)?cleared(?:\s+because)?\b`) },
  ...BREAKDOWNS,
  { concept: "filter", value: () => "clearance:arrest", pattern: R(String.raw`\bby\s+arrest\b`), when: (_m, q) => /\bclear/i.test(q) },
  ...FILTERS,
  // ---- value statistics (property families) ----
  { concept: "statistic", value: () => "average_value", pattern: R(String.raw`\baverage\s+(?:dollar\s+)?value(?:\s+of)?\b`) },
  { concept: "statistic", value: () => "total_value", pattern: R(String.raw`\b(?:total\s+)?(?:dollar\s+)?value(?:\s+of)?\b|\bworth\b`) },
  // ---- rate and count statistics ----
  { concept: "statistic", value: () => "per100k", pattern: R(String.raw`\bper\s+100(?:,?000|\s*k|\s+thousand)(?:\s+${POP_WORD})?\b`) },
  { concept: "statistic", value: (m) => `scale:${m[1]}`, pattern: R(String.raw`\bper\s+(\d[\d,]*(?:\s*k\b)?|ten\s+thousand|million|one\s+million|thousand)(?:\s+${POP_WORD})?\b`) },
  // "on 1000 persons" is the same ask as "per 1,000 people" (Jeff 2026-11-24): the fixed per-100,000 decline.
  { concept: "statistic", value: (m) => `scale:${m[1]}`, pattern: R(String.raw`\bon\s+(1,?000|100|10,?000)\s+(?:people|persons|residents)\b`) },
  { concept: "statistic", value: () => "percapita", pattern: R(String.raw`\bper[-\s]capita\b`) },
  { concept: "statistic", value: () => "rate", pattern: R(String.raw`\b(?:incident\s+)?rates?\b`) },
  { concept: "statistic", value: () => "count", pattern: R(String.raw`\bhow\s+many\b|\b(?:total\s+)?(?:annual\s+)?(?:numbers?|counts?)(?:\s+of)?\b`) },
  // ---- ranking ----
  { concept: "rank", value: (m) => `${/bottom/i.test(m[1]) ? "bottom" : "top"}:${numberToken(m[2])}`, pattern: R(String.raw`\b(top|bottom)[\s-]+(${NUMBER})\b`) },
  { concept: "rank", value: (m) => `${/lowest|fewest|least|smallest/i.test(m[0]) ? "bottom" : "top"}:`, pattern: R(String.raw`\b(?<!\bat\s)(?:the\s+)?(?:highest|lowest|most|fewest|least|largest|smallest|greatest|biggest)\b`) },
  { concept: "rank", value: () => "rank:", pattern: R(String.raw`\b(?:rank(?:ed|ing|ings)?|top)\b`) },
  // "Where does Houston stand on murder rate in 2024" is where it ranks (Jeff 2026-11-17, P132): the same rank word, so the same answer or ask.
  { concept: "rank", value: () => "rank:", pattern: R(String.raw`\bstands?\s+(?:on|in|for)\b`) },
  // ---- change and comparison ----
  { concept: "change", value: (m) => `change:${changeDirection(m[0])}`, pattern: R(String.raw`\b(?:percent(?:age)?\s+change|%\s*change|difference(?=\s+between\b)|change[sd]?|changing|increase[sd]?|increasing|decrease[sd]?|decreasing|rise|rose|risen|rising|fall(?:en)?|fell|falling|drop(?:ped|s)?|declin(?:e|ed|es|ing)|grew|grow(?:n|th)?|went\s+(?:up|down))\b`) },
  { concept: "versus", value: () => "versus", pattern: R(String.raw`\b(?:vs\.?|versus|compared\s+(?:to|with)|against)(?=\s|$)`) },
  { concept: "compare", state: "context", pattern: R(String.raw`\bcompar(?:e[ds]?|ing|ison)\b|\bside\s+by\s+side\b`) },
  // ---- lists and grain ----
  { concept: "list", value: (m) => `list:${listKey(m[1])}`, pattern: R(String.raw`\b(?:broken\s+down\s+by|by|per|for\s+each|for\s+every|each|every|across)\s+(state|count(?:y|ies)|cit(?:y|ies)|agenc(?:y|ies)|departments?)(?:\s+and\s+(?:by\s+)?year)?\b`) },
  { concept: "grain", value: () => "month", pattern: R(String.raw`\b(?:by|per|each|every|for\s+each)\s+month\b|\bmonthly\b|\bmonth[-\s]by[-\s]month\b`) },
  { concept: "grain", value: () => "year", pattern: R(String.raw`\b(?:by|per|each|every|for\s+each)\s+year\b|\byearly\b|\bannual(?:ly)?\b|\byear[-\s](?:by|over)[-\s]year\b|\bover\s+time\b|\btrend(?:s|ed|ing)?(?:\s+(?:up|down|upwards?|downwards?|higher|lower))?\b`) },
  // ---- counting units (after the families so "DV arrests" keeps both parts) ----
  { concept: "unit", value: () => "victims", pattern: R(String.raw`\bvictims?\b|\bvictimi[sz]ations?\b`) },
  { concept: "unit", value: () => "offenders", pattern: R(String.raw`\boffenders?\b|\bsuspects?\b|\bperpetrators?\b`) },
  { concept: "unit", value: () => "arrests", pattern: R(String.raw`\barrest(?:s|ees?)?\b|\barrested\b`) },
  { concept: "unit", value: () => "incidents", pattern: R(String.raw`\bincidents?\b`) },
  // "Sex offenses" is a crime, not the counting unit (Codex P32 review 01.4: "forcible sex offenses" was unread); so are
  // "drug offenses" ("drug offenses in Ohio" had left "drug" unread: bad-decline audit, 2026-11-06).
  { concept: "unit", value: () => "offenses", pattern: R(String.raw`(?<!\b(?:sex(?:ual)?|drug|narcotics?|assault)\s)\boffen[cs]es\b`) },
  ...MEASURES,
  { concept: "measure", value: () => "unspecified", pattern: R(String.raw`\bcrimes?\b|\boffen[cs]es?\b|\bcases\b`) },
  // ---- combine ----
  { concept: "combine", value: () => "combine", pattern: R(String.raw`\b(?:combined|altogether|all\s+together|in\s+total|in\s+all(?!\s+(?:[a-z.]+\s+){0,2}(?:cities|towns|agencies|departments|jurisdictions)\b)|summed|sum\s+of|together)\b`) },
  { concept: "combine", value: () => "combine", pattern: R(String.raw`\btotal\b`) },
  // ---- national and entity words ----
  { concept: "place", value: () => "national", pattern: R(String.raw`(?<![A-Za-z.])(?:U\.S(?:\.(?=[\s,])|\.A\.?(?=[\s,]))?|USA|US)(?![A-Za-z])`, "g") },
  { concept: "place", value: () => "national", pattern: R(String.raw`\b(?:(?:in\s+)?the\s+)?(?:national(?:ly)?|nationwide|countrywide|united\s+states|america|(?:the\s+)?(?:nation|country))\b`) },
  { concept: "entity", value: (m) => listKey(m[0]), pattern: R(String.raw`\b(?:county\s+(?:agenc(?:y|ies)|sheriffs?(?:['’]\s*offices)?)|sheriffs?(?:['’]\s*offices)?|police\s+(?:departments?|agencies)|cities|city|towns?|counties|agencies|agency|departments|states|state)\b`) },
  // ---- presentation, connectors and share/filter linking words ----
  // "this year's SFPD ..." : the possessive on a period word adds nothing (Jeff 2026-12-03).
  // (The period words are cut from the question first, so the "'s" is left alone, after a space.)
  { concept: "possessive", state: "context", pattern: R(String.raw`(?<=\b(?:year|month|quarter|week)|\b(?:19|20)\d{2}|\s|^)['’]s\b`) },
  // "Break out X by ..." asks for the breakdown the "by" part names; the words themselves add nothing (Jeff 2026-12-03).
  { concept: "presentation", state: "context", pattern: R(String.raw`\bbreak(?:ing)?\s+(?:it\s+|them\s+)?(?:out|down)\b`) },
  { concept: "presentation", state: "context", pattern: R(String.raw`\b(?:(?:in|as)\s+(?:a\s+)?)?(?:nibrs|fbi|crime\s+data|data|stats|statistics|info(?:rmation)?|chart|graph|table|plot|figures|numbers|breakdown|summary|list|results?|series|bars?)\b`) },
  { concept: "connector", state: "context", pattern: R(String.raw`(?:^|\s)(?:and|&|,)(?=\s|$)`) },
  { concept: "connector", state: "context", pattern: R(String.raw`\b(?:that|who|which)\s+(?:were|was|involved)\b|\binvolv(?:ed|ing)\b|\bkilled\s+with\b|\bcommitted\s+by\b|\breported\s+by\b|\bwith\b(?=\s+(?:a\s+)?(?:handgun|rifle|shotgun|knife|gun|firearm))`) },
  { concept: "connector", state: "context", pattern: R(String.raw`\bbetween\b(?=\s+(?:the\s+)?(?:city\s+of\s+)?[A-Z])`, "g") },
  { concept: "connector", state: "context", pattern: R(String.raw`\b(?:now\s+)?what\s+about\b|\b(?:only|just)\s+(?:those|the\s+ones|the)\b|\bthat['’]s\b|\bthat\s+is\b|\bsaw\s+the\b`) },
];

function listKey(raw: string): string {
  const t = raw.toLowerCase();
  if (/county|sheriff/.test(t)) return "county";
  if (/cit(?:y|ies)|town/.test(t)) return "city";
  if (/agenc|department|police/.test(t)) return "agency";
  if (/state/.test(t)) return "state";
  return t;
}

const STATE_CODES: Record<string, string> = { texas: "TX", ohio: "OH", illinois: "IL", california: "CA", maryland: "MD", "new mexico": "NM", louisiana: "LA", mississippi: "MS", minnesota: "MN", "new york": "NY", pennsylvania: "PA" };
/** "<Name> County Sheriff's Office[, <State>]": one county agency place (the geo resolver reads "<Name>" as a city). */
function recordCountySheriffs(ledger: RequestLedger): void {
  const re = /\b((?:[A-Z][a-z]+\s+){1,3})County\s+Sheriff(?:['’]s)?(?:\s+(?:Office|Department))?(?:,\s*(Texas|Ohio|Illinois|California|Maryland|New Mexico|Louisiana|Mississippi|Minnesota|New York|Pennsylvania|[A-Z]{2})\b)?/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ledger.question))) {
    const name = m[1].trim();
    const st = m[2] ? (m[2].length === 2 ? m[2] : STATE_CODES[m[2].toLowerCase()]) : "";
    ledger.record({ concept: "place", value: `county:${name}:${st}`, span: [m.index, m.index + m[0].length], rule: "place:county-sheriff" });
  }
}

/**
 * "<Name> County[, <State>]" and "<Name> Parish" after a place word ("in tarrant county, texas"): one county place. The
 * shared geo resolver knows few counties and reads "Tarrant" as Tarrant, Alabama (coordinator 2026-11-05). The name is
 * the one to three words between the place word and "County"; the shadow engine finds it in its own place index, and a
 * county it doesn't have is declined by name there.
 */
const COUNTY_STATES = Object.keys(STATE_NAME_TO_ABBR as Record<string, string>).filter((n) => n.toLowerCase() !== "united states").sort((a, b) => b.length - a.length);
const COUNTY_CODES = Object.values(STATE_NAME_TO_ABBR as Record<string, string>).filter((c) => c !== "US");
const NOT_A_COUNTY_NAME = /^(?:the|each|every|which|what|any|all|a|an|one|per|my|our|your|their|its|this|that|same|other|another|by|and|or|of|in|for|at|from|to|with|largest|biggest|smallest|most|least|top|home|whole|entire|neighboring|surrounding|adjacent|nearby|rural|urban|suburban|local|large|small)$/i;
function recordCounties(ledger: RequestLedger): void {
  // Groups: the name's words, County or Parish, "Sheriff's Office", "in <State>", ", <State or code>", "Sheriff's Office".
  // "Sheriffs" only before "Office": "murders of King County sheriffs" are people (Codex place review 04).
  const SHERIFF = String.raw`(\s+sheriff(?:s\s+(?:office|department)|['’]s(?:\s+(?:office|department))?|\s+(?:office|department))?(?![A-Za-z]))?`;
  const re = new RegExp(String.raw`(?:^|\b(?:in|for|of|at|from|and|vs\.?|versus|between|across|within|to)\s+)(?:the\s+)?((?:[A-Za-z][A-Za-z.'’-]*\s+){1,3}?)(County|Parish)\b${SHERIFF}(?:\s+in\s+(?:the\s+state\s+of\s+)?(${COUNTY_STATES.join("|")})\b|\s*,?\s*(${COUNTY_STATES.join("|")}|${COUNTY_CODES.join("|")})\b)?${SHERIFF}`, "gi");
  let m: RegExpExecArray | null;
  while ((m = re.exec(ledger.question))) {
    // The name is the words after the last that can't be one ("in Ohio and Tarrant County": Tarrant; "in each county": none).
    const all = m[1].trim().split(/\s+/);
    const words = all.slice(all.reduce((k, w, i) => (NOT_A_COUNTY_NAME.test(w) ? i + 1 : k), 0));
    if (!words.length) { re.lastIndex = m.index + m[0].length; continue; }
    const name = words.map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
    const kind = /^parish$/i.test(m[2]) ? "Parish" : "County";
    const stWord = m[4] ?? m[5] ?? "";
    // A two-letter code that is also a word ("in", "or", "me", "hi", "ok") only in capitals: "in Orange County in 2024"
    // and "Montgomery County, in 2024" are not Indiana (Codex place review 01); "harris county tx" is Texas, "Mecklenburg
    // county in North Carolina" North Carolina.
    const code = stWord.length === 2 ? ((stWord === stWord.toUpperCase() || !/^(?:in|or|me|hi|ok)$/i.test(stWord)) ? stWord.toUpperCase() : "") : stWord ? (STATE_NAME_TO_ABBR as Record<string, string>)[COUNTY_STATES.find((n) => n.toLowerCase() === stWord.toLowerCase())!] : "";
    const m1 = m.index + m[0].indexOf(m[1]);
    const start = m1 + [...m[1].matchAll(/\S+/g)][all.length - words.length].index!;
    const end = code ? m.index + m[0].length : m1 + m[1].length + m[2].length + (m[3]?.length ?? 0);
    ledger.record({ concept: "place", value: `county:${name} ${kind}:${code}`, span: [start, end], rule: "place:county" });
    re.lastIndex = end;
  }
}

/**
 * Virginia counties named without the word "County" and with the state ("Arlington, VA", "Loudoun, Virginia"): the county, not
 * the same-named city of another state the geo resolver prefers (Arlington, Texas) with the state left unread (Engine 2.0 2026-11-24).
 * Only counties with no city of the name in Virginia; "Fairfax, VA" and "Richmond, VA" stay with the city rule.
 */
function recordShortVirginiaCounties(ledger: RequestLedger): void {
  const re = /\b(Arlington|Loudoun|Prince\s+William|Henrico|Chesterfield)\s*,\s*(?:VA|Virginia)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ledger.question))) {
    const name = m[1].replace(/\s+/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
    ledger.record({ concept: "place", value: `county:${name} County:VA`, span: [m.index, m.index + m[0].length], rule: "place:county" });
  }
}

/**
 * A season before a year ("Spring 2024", "summer of 2023") is never a place: "Spring" had answered Spring Township,
 * Pennsylvania (coordinator 2026-11-05). The reader has no season periods, so the word is named as not understood.
 */
function recordSeasons(ledger: RequestLedger): void {
  // Only after a time word or at the start: "Big Spring 2024" is the city (Codex place review 01).
  const re = /(?<=^|\b(?:in|during|for|of|the|from|to|through|until|since|between|and|vs|versus|this|last|next|each|every|over)\s+|,\s*)(?:spring|summer|fall|autumn|winter)(?=\s+(?:of\s+)?(?:19|20)\d\d\b)/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ledger.question))) {
    const span: Span = [m.index, m.index + m[0].length];
    ledger.record({ concept: "unrecognized", span, rule: "season", state: "not-interpreted", explanation: couldNotInterpret(m[0]) });
  }
}

/** Which-words opening a ranking or list ("which cities had the most"). Context only beside an entity. */
function recordWhich(ledger: RequestLedger): void {
  const re = /\b(?:which|what)\b/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(ledger.question))) {
    const rest = ledger.question.slice(m.index + m[0].length);
    if (/^\s+(?:\d+\s+)?(?:cities|city|states?|counties|county|agencies|agency|departments?|towns?|police)\b/i.test(rest) || /^\s+(?:violent\s+|property\s+)?(?:crimes?|offen[cs]es?)\b/i.test(rest)) {
      ledger.record({ concept: "which", span: [m.index, m.index + m[0].length], rule: "which", state: "context" });
    }
  }
}

/** NIBRS filler beyond the shared between-filler words: verbs and articles that never restrict. */
const NIBRS_FILLER = /^(?:had|have|has|were|was|is|are|there|been|the|a|an|in|of|for|with|by|from|at|on|to|me|do|does|did|i|you|see|can|could|show|give|find|get|list|what|which|many|much|data|people|reported|recorded|occurred|it|its|their|lot|all|every|entire|complete|any|each|per|year|years|over|about|use|using|please|just|also|now|then|those|these|this|that|same|other|than|level|levels|numbers?|crime|police|nationally|happened|provide|one|bar|reflected|where|when|did|occur|committed|by|use|metrics)$/i;

/**
 * Stage 3b (GC-089, plan r1.3): conversational phrases that never restrict, recorded as context before the word filler:
 * a leading "OK", "(just) do it" (a follow-up's verb), a complaint about the last answer ("this is not even close"),
 * and "broken down" right before "by" (read as "by").
 */
const NIBRS_PHRASE_FILLER = [/^\s*ok(?:ay)?\b[,.]?/i, /^\s*summari[sz]e\b/i, /\b(?:just\s+)?do\s+it\b/i, /\b(?:this|that)\s+is\s+(?:not|n't)\s+(?:even\s+)?(?:close|right)\b[,.]?/i, /\bbroken\s+down(?=\s+by\b)/i];
function recordNibrsPhraseFiller(ledger: RequestLedger): void {
  // "Where do most robberies occur - residences, streets, or commercial buildings?": the verb and the list of example places never restrict.
  const whereMost = WHERE_MOST_ONCE.test(ledger.question) ? [new RegExp(String.raw`\b(?:occur|occurs|happen|happens|take\s+place|committed)\b`, "i"), /\s[-–—:]\s*[a-z][a-z,\s]*?(?=\s*\??\s*$)/i] : [];
  for (const re of [...NIBRS_PHRASE_FILLER, ...whereMost]) {
    const m = re.exec(ledger.question);
    if (!m) continue;
    const span: Span = [m.index, m.index + m[0].length];
    if (ledger.parts.some((p) => p.span[0] < span[1] && span[0] < p.span[1])) continue;
    ledger.record({ concept: "filler", span, rule: "nibrs-phrase-filler", state: "context" });  }
}

// "in all Texas cities over 50,000" / "show the complete list of": all, every, entire and complete link words too (capability state-city-list; the rank answer reads them for "show every row").
const MULTI_WORD_FILLER = /^(?:you|have|has|had|me|the|a|an|do|does|did|i|can|could|see|show|give|get|find|list|please|metrics|in|for|is|are|was|were|there|all|every|entire|complete)$/i;
function recordNibrsFiller(ledger: RequestLedger): void {
  recordNibrsPhraseFiller(ledger);
  recordBetweenFiller(ledger);
  const q = ledger.question;
  const recorded = [...ledger.parts].sort((a, b) => a.span[0] - b.span[0]);
  // A run of consecutive residue words ("you have", "metrics in") is filler when every word is and the run's two edges touch recorded parts.
  const runs: { text: string; span: Span }[][] = [];
  for (const piece of ledger.residue()) {
    const run = runs[runs.length - 1];
    if (run && /^\s*$/.test(q.slice(run[run.length - 1].span[1], piece.span[0]))) run.push(piece); else runs.push([piece]);
  }
  for (const run of runs) {
    if (!run.every((piece) => NIBRS_FILLER.test(piece.text))) continue;
    // A run of several words is only linking words: "where a firearm was stolen" keeps its "where" (it restricts), as before.
    if (run.length > 1 && !run.every((piece) => MULTI_WORD_FILLER.test(piece.text))) continue;
    // "do you have shootings data" (no place) asks about the data itself; "do you have carjacking data for New Orleans by month" asks for figures.
    if (/^you have$/i.test(run.map((piece) => piece.text).join(" ")) && !ledger.parts.some((p) => p.concept === "place")) continue;
    const start = run[0].span[0], end = run[run.length - 1].span[1];
    const before = /^\s*$/.test(q.slice(0, start)) || recorded.some((p) => p.span[1] <= start && /^[\s,]*$/.test(q.slice(p.span[1], start)));
    const after = recorded.some((p) => p.span[0] >= end && /^[\s,]*$/.test(q.slice(end, p.span[0]))) || /^[\s?.!]*$/.test(q.slice(end));
    if (before && after) for (const piece of run) ledger.record({ concept: "filler", span: piece.span, rule: "nibrs-filler", state: "context" });
  }
}

/**
 * Engine 2, rule 1 (policy D03, Jeff 2026-11-12): a rate for a group of people (a race, a sex, an age range) needs population
 * figures the FBI data does not hold, so it is declined in plain words before any place, crime or "victim or offender" is
 * asked; counts and shares by group still answer. A rate word with a group the reader found (a race, sex or age filter or
 * breakdown) or, failing that, group words it left unread ("year olds", "gender", "race"). Never from a place's own name.
 */
const GROUP_WORDS = R(String.raw`\b(?:race|racial|ethnicity|ethnic|gender|year[-\s]?olds?|adults?|youths?|teens?|teenagers?|seniors?|elderly|demographics?)\b|\b(?:by|for|of|and|per|across|among|each)\s+(?:sex|ages?|aged)\b`, "i");
/** "Not rates", "instead of rates": a rate word the question turns away is not a rate asked for. */
export const negatedBefore = (q: string, at: number) => /\b(?:not|no|without|instead\s+of|rather\s+than|except)\s+(?:the\s+|any\s+)?$/i.test(q.slice(Math.max(0, at - 20), at));
function recordDemographicRate(ledger: RequestLedger): void {
  const rated = ledger.parts.some((p) => p.clause === 0 && p.state === "recognized" && p.concept === "statistic" && /^(?:rate|per100k|percapita|scale:)/.test(p.value ?? "") && !negatedBefore(ledger.question, p.span[0]));
  if (!rated) return;
  const group = ledger.parts.find((p) => p.clause === 0 && p.state === "recognized"
    && ((p.concept === "breakdown" && /^(?:race|sex|age|ethnicity|gender)$/.test(p.value ?? "")) || (p.concept === "filter" && /^(?:race|sex|age|ethnicity):/.test(p.value ?? ""))));
  if (group) {
    group.concept = "demographic-rate"; group.state = "not-recorded"; group.value = null; group.explanation = DEMOGRAPHIC_RATE(group.text);
    return;
  }
  // Unread words next to each other are one phrase ("year olds"), as the ledger names them at the end.
  const pieces = ledger.residue().filter((x) => !/^[\p{P}\p{S}]+$/u.test(x.text));
  for (let i = 0; i < pieces.length;) {
    let j = i;
    while (j + 1 < pieces.length && /^\s+$/.test(ledger.question.slice(pieces[j].span[1], pieces[j + 1].span[0]))) j += 1;
    const span: [number, number] = [pieces[i].span[0], pieces[j].span[1]];
    const text = ledger.question.slice(span[0], span[1]);
    if (GROUP_WORDS.test(text)) { ledger.record({ concept: "demographic-rate", span, rule: "demographic-rate-words", state: "not-recorded", explanation: DEMOGRAPHIC_RATE(text) }); return; }
    i = j + 1;
  }
}

/* ------------------------------------------------------------------------------ entry point --------------------- */

/**
 * The NIBRS ledger for one request. Finalized: every character is a part. Clause 1 holds an explanation request when the
 * same turn also asks for a number ("how many robberies ... and why?"), so the number is answered and the explanation
 * named (L7).
 */
/** The reader asks for the same long text's ledger many times in one answer; place resolution makes each build slow, so the last few are kept and a copy is handed out. */
const LEDGERS = new Map<string, RequestLedger>();
const LEDGERS_KEPT = 8;
export function accountNibrsRequest(question: string): RequestLedger {
  const have = LEDGERS.get(question);
  if (have) return have.clone();
  const built = buildNibrsLedger(question);
  if (LEDGERS.size >= LEDGERS_KEPT) LEDGERS.delete(LEDGERS.keys().next().value as string);
  LEDGERS.set(question, built.clone());
  return built;
}

function buildNibrsLedger(question: string): RequestLedger {
  const ledger = new RequestLedger(question);
  recordContext(ledger);
  // Before places: codes, decade words, rolling windows, months ("May 2025" is not a place), refused topics and the
  // peer/cohort operations (whose words contain place-like nouns).
  const early = RULES.filter((r) => EARLY_CONCEPTS.has(r.concept) || MONTH_PERIODS.includes(r) || (r.concept === "measure" && /\\s\+against\\s\+/.test(r.pattern.source)));
  for (const rule of early) recordAll(ledger, rule);
  // The county rule first: it reads any state after "Sheriff's Office" (Codex place review 02).
  recordSeasons(ledger);
  recordCounties(ledger);
  recordShortVirginiaCounties(ledger);
  recordCountySheriffs(ledger);
  recordPlaces(ledger);
  recordAll(ledger, { concept: "possessive", state: "context", pattern: /['’]s\b/g, when: (pm) => ledger.parts.some((p) => p.concept === "place" && p.span[1] >= pm.index - 1 && p.span[1] <= pm.index) });
  // "and excluding 2026": the last N complete years already leave out an unfinished year, and the answer says so (Jeff 2026-12-03). Before the bare-year rule reads "2026" as a second period.
  recordAll(ledger, { concept: "filler", state: "context", pattern: /\b(?:and\s+)?(?:excluding|except(?:\s+for)?|without)\s+(?:the\s+year\s+)?(?:19|20)\d{2}\b/gi });
  for (const rule of RULES.filter((r) => !early.includes(r))) recordAll(ledger, rule);
  recordDemographicRate(ledger);
  recordWhich(ledger);
  recordNibrsFiller(ledger);
  recordNibrsFiller(ledger);
  const explainParts = ledger.parts.filter((p) => p.concept === "explain");
  const numericAsk = hasExplicitNumericAsk(ledger.parts);
  for (const p of explainParts) p.clause = explainParts.length > 0 && numericAsk ? 1 : 0;
  // Adjacent unknown words are ONE phrase the reader typed, named once.
  const pieces = ledger.residue().filter((piece) => !/^[\p{P}\p{S}]+$/u.test(piece.text));
  for (let i = 0; i < pieces.length;) {
    let j = i;
    while (j + 1 < pieces.length && /^\s+$/.test(question.slice(pieces[j].span[1], pieces[j + 1].span[0]))) j += 1;
    if (j > i) {
      const span: Span = [pieces[i].span[0], pieces[j].span[1]];
      ledger.record({ concept: "unrecognized", span, rule: "residue-run", state: "not-interpreted", explanation: couldNotInterpret(question.slice(span[0], span[1])) });
    }
    i = j + 1;
  }
  ledger.finalize(() => 0);
  return ledger;
}

/** Recognition-time refusals: not-recorded topics and not-interpreted words, in written order. */
export function nibrsRecognitionRefusal(ledger: RequestLedger): { parts: Part[]; explanation: string } | null {
  const parts = ledger.refusedAtRecognition();
  if (parts.length === 0) return null;
  return { parts, explanation: refusalSentences(parts).join(" ") };
}

/** The NIBRS response-cache namespace (plan §6): no entry cached before 2b -- a model statement -- can be served. */
export const NIBRS_CACHE_TAB = "nibrs:request-accounting-2b";

/** The reply when the model wrote a statement on the NIBRS tab: it never runs (plan §6). */
export const NIBRS_MODEL_SQL_DECLINE =
  `${NIBRS_CAN_ANSWER} I couldn't match this question to one of the question types I answer, so I haven't run a query for it.`;

/**
 * An EXPLICIT numeric ask: a statistic, a share, a rank, a threshold, a clearance word, a rolling window, or an explicit
 * year, month or range. The same definition decides text vs numeric and the clause of an explanation request.
 */
export function hasExplicitNumericAsk(parts: Part[]): boolean {
  return parts.some((p) => p.state !== "context" && (
    p.concept === "statistic" || p.concept === "rank" || p.concept === "threshold" || p.concept === "share" || p.concept === "rolling"
    || (p.concept === "clearance" && p.value === "rate")
    || (p.concept === "period" && /^(?:year|range|between|since|month|monthrange|years):/.test(p.value ?? ""))));
}

const NUMERIC_CONCEPTS = new Set(["measure", "statistic", "rank", "threshold", "share", "clearance", "change", "combine", "list", "grain", "period", "versus", "unit", "filter", "breakdown", "rolling"]);
// Option 3 batch 1: the not-recorded topics added on 10-21 (shooting, overdose deaths, immigration status) make a request numeric, like the others.
const REFUSED_CONCEPTS = new Set(["ori", "court", "sub-city", "daily", "two-way-rank", "phase-unsupported", "fentanyl", "shooting", "overdose-deaths", "immigration-status", "demographic-rate", "statements", "drug-activity",
  "no-census-data", "no-traffic-deaths", "no-health-data", "no-suicides", "no-corrections", "no-population-by-race", "no-documents", "no-evidence-records",
  "no-gun-discharge", "no-firearms-trafficking", "no-fines-fees", "no-housing-type", "no-metro-areas", "no-police-killings"]);
const OPERATIONS = ["peer", "coverage-lookup", "completeness", "cohort", "meta-codes"];

/**
 * How the request is handled, decided from the turn AS TYPED (r1.1 R1), before any resolver replaces it:
 *   - `text`: an explanation request with no explicit numeric ask, or a turn with no numeric wording at all;
 *   - `numeric`: everything else. Recognition refusals apply; only a fixed path or a supported type may answer.
 */
export function nibrsRequestKind(ledger: RequestLedger): "text" | "numeric" {
  const explain = ledger.parts.some((p) => p.concept === "explain");
  if (explain && !hasExplicitNumericAsk(ledger.parts)) return "text";
  const anyNumeric = ledger.parts.some((p) => NUMERIC_CONCEPTS.has(p.concept) || REFUSED_CONCEPTS.has(p.concept));
  const operation = ledger.parts.some((p) => OPERATIONS.includes(p.concept));
  if (!anyNumeric && !operation && !explain) return ledger.parts.some((p) => p.concept === "place") ? "numeric" : "text";
  return "numeric";
}

/** The K2 key of a part: a filter is keyed by its DIMENSION (r1.1 R1), so a new age filter replaces only an age filter. */
export function followupKey(p: Part): string {
  // A clearance reason is a value of the clearance dimension, whichever rule recorded it ("by exception" is a filter,
  // "prosecution declined" a clearance-reason), so the two replace each other.
  if (p.concept === "filter" || p.concept === "clearance-reason") return `filter:${(p.value ?? "").split(":")[0]}`;
  return p.concept;
}

/**
 * K2 for NIBRS (r1.1 R1): a follow-up is answered only when the effective question (from ANY resolver) carries every
 * restriction of a COMPLETE earlier question, or replaces it with a value this turn states, compared value by value per
 * key. Filters are keyed per dimension.
 */
/**
 * Stage 3b (plan r1.3, GC-089): a turn that names a measure and is fully recognized stands on its own when the earlier
 * question was refused at recognition -- there is no complete earlier question to carry from, so nothing is carried and
 * K2 does not apply to it. K2 is unchanged for every real follow-up.
 */
export function nibrsStandaloneTurn(turn: string, priorUserTurns: string[]): boolean {
  const prev = priorUserTurns[priorUserTurns.length - 1];
  if (!prev) return false;
  if (nibrsRecognitionRefusal(accountNibrsRequest(prev)) === null) return false;
  const ledger = accountNibrsRequest(turn);
  return nibrsRecognitionRefusal(ledger) === null && ledger.parts.some((p) => p.concept === "measure" && p.state !== "context");
}

/**
 * Stage 3b (plan r1.3, GC-089): "(OK,) (just) do it for <year>" rebuilt from the previous USER question with its single
 * year replaced (or added). Any other period form in the previous question is not this resolver's (null). K2 then checks
 * the rebuilt question exactly as for every resolver.
 */
export function resolveNibrsPeriodReplacement(question: string, priorUserTurns: string[]): { refinedQuestion: string } | null {
  // Round 1 W21: also a year range ("show it from 2020 to 2024") and "since <year>". The earlier question's own single
  // period is replaced; an earlier question with any other year wording is left alone (null), and K2 still checks the rest.
  const lead = String.raw`^(?:ok(?:ay)?[,\s]+)?(?:(?:now|then)\s+)?(?:just\s+)?(?:do|run|show|make)\s+(?:it|this|that|them|the\s+same)\s+`;
  const Y = String.raw`((?:19|20)\d{2})`;
  const one = new RegExp(`${lead}for\\s+${Y}[\\s,.?!]*$`, "i").exec(question.trim());
  const range = new RegExp(`${lead}(?:from|for)\\s+${Y}\\s*(?:-|–|to|through|thru)\\s*${Y}[\\s,.?!]*$`, "i").exec(question.trim());
  const since = new RegExp(`${lead}(?:since|starting\\s+in|from)\\s+${Y}[\\s,.?!]*$`, "i").exec(question.trim());
  const period = one ? `in ${one[1]}` : range ? `from ${range[1]} to ${range[2]}` : since ? `since ${since[1]}` : null;
  if (!period) return null;
  const prev = priorUserTurns[priorUserTurns.length - 1];
  if (!prev) return null;
  const stripped = prev
    .replace(/\s+(?:from|between)\s+(?:19|20)\d{2}\s*(?:-|–|to|through|thru|and)\s*(?:19|20)\d{2}\b/gi, "")
    .replace(/\s+(?:in|for|during|since)\s+(?:19|20)\d{2}\b/gi, "");
  if (/\b(?:19|20)\d{2}\b/.test(stripped)) return null;
  return { refinedQuestion: `${stripped.replace(/[\s?.!]+$/, "")} ${period}` };
}

export function nibrsFollowupCheck(opts: {
  question: string;
  effective: string | null;
  previousUserTurns: string[];
  isFollowUp: (q: string) => boolean;
  /** r2: TEXT turns rebuilt by a resolver: only the earlier question's restrictions are required. */
  earlierOnly?: boolean;
}): { explanation: string } | null {
  const COMPLETE = "Please ask it as a complete question (the place, what to count and the period).";
  const previous = opts.previousUserTurns[opts.previousUserTurns.length - 1];
  if (!previous) return null;
  // Stage 3b (r1.3): a previous turn that stood on its own (nibrsStandaloneTurn) is a complete question, not a follow-up.
  if (opts.isFollowUp(previous) && !nibrsStandaloneTurn(previous, opts.previousUserTurns.slice(0, -1))) return { explanation: `This builds on an earlier follow-up, so I can't be sure which conditions from before still apply. ${COMPLETE}` };
  if (!opts.effective) return { explanation: `I couldn't rebuild this follow-up together with your earlier question here. ${COMPLETE}` };
  const prev = accountNibrsRequest(previous);
  const turn = accountNibrsRequest(opts.question);
  const rec = accountNibrsRequest(opts.effective);
  const meaningful = (l: RequestLedger) => l.parts.filter((p) => p.state !== "context" && p.concept !== "explain");
  const val = (p: Part) => p.value ?? p.text.toLowerCase().replace(/\s+/g, " ").trim();
  const values = (l: RequestLedger, key: string) => new Set(meaningful(l).filter((p) => followupKey(p) === key).map(val));
  const keys = new Set([...meaningful(prev), ...(opts.earlierOnly ? [] : meaningful(turn))].map(followupKey));
  for (const key of keys) {
    const fromPrev = values(prev, key);
    const fromTurn = opts.earlierOnly ? new Set<string>() : values(turn, key);
    const inRec = values(rec, key);
    const required = fromTurn.size ? fromTurn : fromPrev;
    const missing = [...required].filter((v) => !inRec.has(v));
    if (missing.length) {
      const source = fromTurn.size ? turn : prev;
      const texts = meaningful(source).filter((p) => followupKey(p) === key && missing.includes(val(p))).map((p) => `"${p.text.trim()}"`);
      return { explanation: `I couldn't carry ${texts.join(" and ")} from your ${fromTurn.size ? "follow-up" : "earlier question"} into this answer, so I haven't answered with a number that leaves it out. ${COMPLETE}` };
    }
  }
  return null;
}
