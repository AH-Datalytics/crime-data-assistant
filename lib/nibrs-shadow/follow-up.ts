/**
 * Increment 7b (P69): a follow-up turn is rewritten into one complete standalone question, from the previous turn and
 * the follow-up. The rewritten question is shown above the answer (editable: an edit runs as a new question) and goes
 * through the usual reading, plan and delivery; there is no separate follow-up path. When the rewrite is uncertain the
 * app asks instead of guessing. Edits that only change the presentation (bar or line, labels, colors, sort) keep the
 * data question: the page's chart controls handle them. Only the previous turn is used.
 *
 * The rewriter sits behind an interface (previous question + follow-up -> standalone question, with its confidence) so
 * a model-backed rewriter can serve the live path, with this deterministic one as the tested baseline. The baseline
 * edits the previous question's words for the forms below and asks about everything else: it never returns a partial
 * guess.
 *   presentation  "make it a bar chart", "add labels", "sort by ..."           -> the previous question, unchanged
 *   new question  a follow-up that names its own crime and place               -> the follow-up itself
 *   rate          "make it a rate", "show rates instead of counts"             -> "<crime> rate ..." (P58, P59)
 *   change        "how much did it change?", "percent change"                  -> "(Percent) change in <crime> ... from A to B"
 *   grain         "by month", "by year", "make it quarterly" (P71)            -> the time grouping replaced or added
 *   period        "same for 2023", "2024", "remove 2025"                       -> the year replaced, added, or the range shortened
 *   place         "what about Dallas?" (P23), "compare to X", "add X", "combined"
 *   breakdown     "by offender race", "by ethnicity instead", "now by age"     -> added, or the attribute replaced
 *   pairing       "only the offenders linked to each victim"                  -> P65's wording
 *   sex           "male", "female"                                             -> the sex word replaced
 *   crime         "now murders instead"                                        -> the crime replaced
 *   columns       "add a column for population", "how many agencies reported" (P72)
 */
import { readCoverage } from "./coverage";
import { readQuestion } from "./reading";

/** A rewrite: the standalone question and how sure the rewriter is; or a question back when it is not sure. */
export type Rewrite =
  | { kind: "rewrite" | "new" | "presentation"; question: string; confidence: "certain"; how: string }
  /** P69 amendment (Jeff 2026-10-31): a model's rewrite, shown as "Did you mean ...?"; nothing runs until it is confirmed. */
  | { kind: "propose"; question: string; how: string }
  | { kind: "ask"; why: string; options: { label: string; question: string }[] };
/** `thisYear` (the calendar year now) is injectable so tests never depend on today's date. */
export interface FollowUpRewriter { rewrite(previous: string, followUp: string, thisYear?: number): Rewrite }

const COUNT: Record<number, string> = { 3: "three", 4: "four", 5: "five", 6: "six" };
const YEAR = /\b(19|20)\d{2}\b/;
const lcFirst = (s: string) => s.replace(/^([A-Z])(?=[a-z])/, (c) => c.toLowerCase());
const ucFirst = (s: string) => s.replace(/^([a-z])/, (c) => c.toUpperCase());
const clean = (s: string) => s.replace(/\s{2,}/g, " ").replace(/\s+([,?.!])/g, "$1").trim();
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const ask = (why: string, options: { label: string; question: string }[] = []): Rewrite => ({ kind: "ask", why, options });
/** "Is it getting better?", "Is it getting worse?", "Has it improved?": a follow-up that asks for a verdict, not a figure (Jeff 2026-11-18). */
export const JUDGEMENT = /^\s*(?:(?:and|so|ok|okay|well)[,\s]+)?(?:is|are|was|were|has|have|did|does|will)\s+(?:it|this|that|they|things|crime|violence)\s+(?:(?:been|gotten|getting|got|going|become|becoming)\s+)?(?:any\s+|much\s+|a\s+lot\s+)?(?:better|worse|improv\w+|worsen\w+)(?:\s+or\s+(?:better|worse))?\s*[?.!]*\s*$/i;
export const JUDGEMENT_SENTENCE = "I report figures and don't judge whether they're getting better or worse.";
/**
 * The comparison offered instead: the previous question's one crime and one place, the latest complete year against the year before
 * (or the previous question's own last year when it names years and stops there). Null without exactly one crime and one place.
 */
export function judgementOffer(previous: string, lastCompleteYear: number, firstYear: number): string | null {
  const p = partsOf(previous);
  if (p.measures.length !== 1 || p.places.length !== 1) return null;
  const place = placeWords(previous, p.places)?.text;
  // The crime must be said in the previous question as written: one the reader changed ("fatal shootings" read as murders) is not offered.
  if (!place || !previous.toLowerCase().includes(p.measures[0].text.trim().toLowerCase())) return null;
  const years = (previous.match(/\b(?:19|20)\d{2}\b/g) ?? []).map(Number);
  const open = /\b(?:since|present|now|today|to date|this year|so far|past|last|recent)\b/i.test(previous);
  const end = years.length && !open ? Math.min(lastCompleteYear, Math.max(...years)) : lastCompleteYear;
  if (end - 1 < firstYear) return null;
  const rate = /\brate\b|per (?:capita|100)/i.test(previous);
  return `${ucFirst(p.measures[0].text.trim())}${rate ? " rate" : ""} in ${place} in ${end} compared with ${end - 1}`;
}
/** A follow-up that changes the last question in no way the rules can tell (plain wording, P74). */
export const PLACE_ASK = "I couldn't tell how this changes your last question. Ask the whole question, naming a crime, a place and a timeframe.";

const MONTHS = "january|february|march|april|may|june|july|august|september|october|november|december";
/**
 * The previous question's one period, when it is one whole year ("in 2024"), one month ("in March 2024") or one range
 * of years ("from 2021 to 2025"): its words, where they are, and its first and last year. Anything else (two periods,
 * "since", "this year", "so far") is null, and a period follow-up is asked about.
 */
function onePeriod(q: string): { text: string; at: number; from: number; to: number } | null {
  const forms = [
    new RegExp(`\\bfrom\\s+((?:19|20)\\d{2})\\s+(?:to|through)\\s+((?:19|20)\\d{2})\\b`, "i"),
    new RegExp(`\\b(?:in|during)\\s+(?:(?:${MONTHS})\\s+)?((?:19|20)\\d{2})\\b(?!\\s+(?:to|through|and)\\b)`, "i"),
  ];
  if (/\bsince\b|\b(?:this|last|past)\s+(?:year|month|\d+)|\bso far\b|\byear to date\b/i.test(q)) return null;
  const found = forms.map((r) => r.exec(q)).filter((m): m is RegExpExecArray => !!m);
  const years = q.match(/\b(?:19|20)\d{2}\b/g) ?? [];
  if (found.length !== 1) return null;
  const m = found[0];
  const from = Number(m[1]), to = Number(m[2] ?? m[1]);
  // Every year in the question is this period's: "in 2019 and 2024" or a second date elsewhere is not one period.
  if (years.length !== (m[2] ? 2 : 1)) return null;
  return { text: m[0], at: m.index, from, to };
}
/** The question with its one period replaced by a period's words ("in 2023", "in March 2023", "from 2021 to 2023"). */
const withPeriod = (q: string, p: { text: string; at: number }, words: string) => `${q.slice(0, p.at)}${words}${q.slice(p.at + p.text.length)}`;
const NUMBER: Record<string, number> = { two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };
const ok = (question: string, how: string, kind: "rewrite" | "new" | "presentation" = "rewrite"): Rewrite => ({ kind, question: clean(question), confidence: "certain", how });
/** Filler words a complete question of its own may hold; any other unrecognized word makes it a follow-up to ask about. */
const NEW_FILLER = new Set(["in", "of", "were", "was", "there", "the", "a", "an", "is", "are", "did", "during", "total"]);
/** Presentation-only follow-ups, each the whole follow-up (lower case, lead-ins and final punctuation removed). */
const PRESENTATION = [
  /^(?:(?:make|show|turn|change|switch|display|draw|put)\s+(?:it|this|that|them)?\s*(?:as|into|to|in)?\s*)?(?:(?:a|an)\s+)?(?:(?:bar|line|pie|column|area)\s+(?:chart|graph)|chart|graph)$/,
  /^(?:chart|graph|plot)\s+(?:it|this|that|them)$/,
  /^(?:add|show|remove|hide|include|drop)\s+(?:the\s+)?(?:data\s+|axis\s+)?(?:labels?|legend|gridlines?)$/,
  /^sort(?:ed)?\s+(?:it\s+|them\s+)?(?:by\s+)?(?:value|count|size|name|(?:largest|smallest|highest|lowest)(?:\s+first)?|ascending|descending)$/,
  // A color only ("make the lines quarterly" is not one: Codex 7b-04 re-check 2).
  /^(?:change|make)\s+(?:the\s+)?(?:colou?rs?|bars|lines?|graph|chart)\s+(?:to\s+)?(?:red|orange|yellow|green|blue|purple|pink|brown|black|gr[ae]y|teal|navy|dark|darker|light|lighter)$/,
  // Chart and table commands from the preview (coordinator, 2026-11-01): "as bars", "show as a line", "table only".
  /^(?:(?:show|display|make|put|draw)\s+(?:it\s+|this\s+|that\s+|them\s+)?)?(?:as|in)\s+(?:a\s+)?(?:bars?|lines?|columns?|a\s+table|table|pie)$/,
  /^(?:(?:show|display)\s+(?:the\s+|a\s+)?)?(?:table|chart|graph)(?:\s+only)?$|^(?:just|only)\s+(?:the\s+)?(?:table|chart|graph)$/,
  /^(?:hide|remove|no)\s+(?:the\s+)?(?:chart|graph|table)$/,
  // P157: the same asks worded another way ("create a bar chart", "give me a pie chart", "label the columns on the chart"): all declined with the chart sentence.
  /^(?:(?:create|build|generate|draw|plot|make|give|show)\s+(?:me\s+)?(?:it\s+)?(?:as\s+)?)?(?:(?:a|an)\s+)?(?:(?:stacked|grouped|horizontal|vertical)\s+)?(?:bar|line|pie|column|area|scatter)\s+(?:chart|graph|plot)$/,
  /^(?:label|add\s+labels?\s+to)\s+(?:the\s+)?(?:columns?|bars?|lines?|points?|data|chart|graph)(?:\s+(?:on|in|of)\s+(?:the\s+)?(?:chart|graph))?$/,
];

/** The clause-0 parts the reader finds in a question: measures, places, periods (their words as asked). */
function partsOf(q: string) {
  const parts = readQuestion(q, 2026).ledger.parts.filter((p) => p.clause === 0 && p.state !== "context");
  const of = (c: string) => parts.filter((p) => p.concept === c);
  return { measures: of("measure").filter((p) => p.value !== "unspecified"), places: of("place"), periods: of("period"), all: parts };
}
/** The previous question's period phrase: " in 2024", " from 2021 to 2025", " by year from ...", " since 2019". */
const PERIOD_AT = /\s(?:in|from|since|during)\s+(?:(?:january|february|march|april|may|june|july|august|september|october|november|december)\s+)?(?:19|20)\d{2}\b/i;
/** Insert words before the period phrase (or at the end, before a final "?"). */
function beforePeriod(q: string, words: string): string {
  const m = PERIOD_AT.exec(q);
  if (m) return `${q.slice(0, m.index)} ${words}${q.slice(m.index)}`;
  return q.replace(/\s*\?*\s*$/, "") + ` ${words}`;
}
/** The words naming the previous question's places, from the first place to the last ("Tulsa and Oklahoma City"). */
function placeWords(q: string, places: { text: string }[]): { at: number; text: string } | null {
  if (!places.length) return null;
  const first = q.indexOf(places[0].text), lastP = places[places.length - 1].text, last = q.lastIndexOf(lastP);
  return first < 0 || last < 0 ? null : { at: first, text: q.slice(first, last + lastP.length) };
}

/**
 * Jeff (2026-11-01, testing the preview): "The follow up doesn't work well, it assumes everything is a follow up." A turn
 * is a NEW question unless there is evidence it is a follow-up (real conversations: most later turns are complete new
 * questions). It stands alone when the reader finds a crime and a place in it (the period defaults as a first
 * question's does) and nothing in it points back at the previous answer: no opening such as "same", "and", "also",
 * "instead", "what about", "now", "make it", "show it", "compare", and no "same", "instead", "those", "them", "again",
 * "too", "as well" or "alongside" anywhere. A turn missing the crime or the place (a bare place, year or category) is a
 * follow-up.
 */
// "compare" / "vs" / "versus" are not here: a comparison that names both sides itself ("Compare homicide rates in Tampa, New York City and San
// Francisco since 1980") is a question of its own; COMPARE_WORD below decides by the places it names (follow-up errors, 2026-11-17).
const BACK_LEAD = /^(?:(?:ok(?:ay)?|so|then|please|but)\b[,\s]*)*(?:same|and|also|plus|instead|what about|how about|add|now|make (?:it|this|that)|show (?:it|this|that|them|the same)|do (?:the same|that|it)|for that|by)\b/i;
// A comparison that only points at the previous answer ("compare to Dallas", "compare with that") still leads back.
const COMPARE_LEAD = /^(?:(?:ok(?:ay)?|so|then|please|but)\b[,\s]*)*(?:compare|vs\.?|versus)\s+(?:to|with|against|than)\b/i;
// A comparison anywhere ("How does that compare to shoplifting in Nashville?") relates the turn to the previous answer:
// answered on its own it would drop the comparison (Codex review of the new-question default, 1).
const BACK_WORD = /\b(?:same|instead|those|these|them|that one|previous|above|again|too|as well|also|alongside|side by side|for comparison)\b/i;
// A comparison relates the turn to the previous answer only when the turn doesn't name both sides itself: "How does that
// compare to shoplifting in Nashville?" points back; "Murder rate comparison between Houston and Chicago for 2026" is
// complete (query-log scorecard, follow-up cluster A, 2026-11-05).
const COMPARE_WORD = /\b(?:compar(?:e|ed|es|ing|ison)|vs\.?|versus|against|relative to|than)\b/i;
/** A turn that points back at the previous answer by its opening or its words ("same", "also", "now", "that", "these", "again"...). */
export function pointsBack(turn: string): boolean {
  const t = turn.trim();
  return BACK_LEAD.test(t) || COMPARE_LEAD.test(t) || COMPARE_WORD.test(t) || BACK_WORD.test(t) || /\b(?:that|it|these|those|its)\b|\bthis\b(?!\s+(?:year|month|quarter|week)\b)/i.test(t);
}
export function standsAlone(turn: string): boolean {
  const t = turn.trim();
  // "these cities: Chicago, IL New York City, NY ..." names its places after the colon (not a pointer back), and "for as long as you have
  // them" is the data's span, not the last answer.
  const pointing = t.replace(/\b(?:these|those)\s+(?:\d+\s+)?[\w-]+(?:\s+[\w-]+)?\s*:/gi, " ").replace(/\bas long as you have them\b/gi, " ");
  if (BACK_LEAD.test(t) || COMPARE_LEAD.test(t) || BACK_WORD.test(pointing)) return false;
  const own = partsOf(t);
  const of = (c: string) => own.all.filter((p) => p.concept === c && p.state !== "not-interpreted");
  // A place the reader doesn't know ("murders in Zzyzxville in 2024") is still a place named: the question stands on its
  // own and is answered or declined as a new one, never read as a change to the last (redesign test, 2026-11-04).
  // "How many murders were there in Zzyzxville": the verb before the place is read with it (Codex contract-fixes 01.1).
  // A county the reader leaves unread ("in bexar county tx") is one too.
  const unknownPlace = own.all.some((p) => p.state === "not-interpreted"
    && (/^(?:(?:were|was|are|is|have been|has been|happened|occurred)\s+(?:there\s+)?)?in\s+[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*(?:,\s*[A-Z]{2})?$/.test(p.text.trim())
      || /\b[a-z]+(?:\s+[a-z]+)?\s+(?:county|parish)\b/i.test(p.text)));
  // A ranking or set of places ("Top 10 auto theft rates in 2025", "the 20 most populous cities") is the turn's own scope.
  // The reader takes "the 20 most populous cities" and "big cities" out of its words and flags them (rankings PR A): a set
  // still (job S: 18 follow-ups read as changes to the last question).
  const flagged = readQuestion(t, 2026);
  const placeSet = of("rank").length > 0 || of("entity").length > 0 || !!flagged.largestSet || flagged.largeCities;
  // Unread county names count as places named (Codex follow-up review 01.2: "Bexar County versus Travis County").
  const unreadCounties = new Set(own.all.filter((p) => p.state === "not-interpreted").flatMap((p) => [...p.text.matchAll(/\b([a-z]+(?:\s+[a-z]+)?)\s+(?:county|parish)\b/gi)].map((m) => m[1].toLowerCase())));
  const places = new Set(own.places.map((p) => String(p.value))).size + unreadCounties.size;
  // A comparison points back when it doesn't name both sides, or when it refers to the answer ("How does that compare to
  // robberies in Houston and Dallas?": Codex follow-up review 01.1).
  // "this year", "these months" are periods, not references (Codex follow-up re-check 01).
  // Only "this year", "this month", "this quarter", "this week" name the present on their own; "that year", "this last
  // comparison" point back (Codex follow-up re-check 02).
  const refersBack = /\b(?:that|it|these|those|its)\b|\bthis\b(?!\s+(?:year|month|quarter|week)\b)/i.test(t);
  // A place outside the United States ("Paris, France") is a place named too, declined as a new question; it counts toward
  // a comparison's two sides ("Paris, France vs London, England": Codex follow-up-rewrites re-check 02).
  const foreignCount = own.all.filter((p) => p.concept === "outside-us").length;
  if (COMPARE_WORD.test(t) && ((places + foreignCount < 2 && !placeSet) || refersBack)) return false;
  // The crime may be named as a unit or people ("Victim age breakdown in Texas in 2023") or as shootings.
  // "crime in Portland" names no crime but is a question of its own with a place: answered as a first one would be, which asks
  // "violent, property or both" (D09), not what changed in the last question; so is "Chicago police staffing since 1930".
  const crime = own.measures.length > 0 || of("unit").length > 0 || of("shooting").length > 0
    || (own.all.some((p) => p.concept === "measure" && p.value === "unspecified" && p.state === "recognized") && places > 0)
    || (/\b(?:staffing|headcount|sworn officers|police employees|civilian employees)\b/i.test(t) && places > 0);
  // Population on its own, or a state's agencies, with its own place, is a question of its own too (item 11; Codex
  // population review 01.2).
  // Only population asked on its own (not "... and population", which adds to the last answer), or "agencies" (a
  // state's list; not one "Police Department", which names an agency), and nothing pointing back ("that reporting
  // criteria"): PR #130's scorecard (QL-hist-e8c99584f9, QL-nibrs-6d7c1e8aa9, QL-hist-d14e69e779).
  const ownSubject = !own.measures.length && !refersBack
    && ((/\bpopulations?\b/i.test(t) && !/\band\s+(?:its\s+|the\s+)?populations?\b/i.test(t)) || of("entity").some((p) => p.value === "agency" && /\bagencies\b/i.test(p.text)));
  return (crime || ownSubject) && (places > 0 || unknownPlace || placeSet || foreignCount > 0);
}

/**
 * Whether the previous question names several places. A state written right after its city or county ("Tarrant County,
 * Texas", "Springfield, Missouri") is that place's, not a second place (follow-up cluster B: "show me the same for Dallas
 * county, Texas" had been asked whether it replaced Tarrant County or was added).
 */
function severalPlaces(prev: string, places: { value: string | null; text: string }[]): boolean {
  const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const own = places.filter((p) => !(/^state:/.test(String(p.value)) && places.some((o) => o !== p && /^(?:city|county):/.test(String(o.value))
    && new RegExp(`${esc(o.text.trim())}(?:\\s+(?:county|parish|city))?\\s*,?\\s*${esc(p.text.trim())}`, "i").test(prev))));
  return own.length > 1;
}

/**
 * The query log's wordings of the follow-ups below (follow-up cluster B, 2026-11-05), said the way the forms read them:
 * a verb before "the same for" ("show me the same for Dallas county", "calculate the same for Chicago, IL"), a rate asked
 * for in words ("give it to me as a per capita rate", "give me as a rate"), a grain swapped ("do it per year and not
 * each month"), a period set ("modify so the date range is 1960 through 2024"). Anything else is left as it is.
 */
export function canonicalFollowUp(f: string): string {
  let t = f.trim();
  t = t.replace(/^(?:(?:show|give|get|calculate|compute|run|do|display|pull|let me see|can i see|i want|i'd like)\s+(?:me\s+)?)?(?:the\s+)?same\s+(?:for|in|with)\s+/i, "same for ");
  if (/^(?:(?:give|show|put|have|display|make)\s+(?:it\s+|this\s+|that\s+)?(?:to\s+)?(?:me\s+)?(?:it\s+)?(?:as|in(?:to)?)\s+)?(?:a\s+)?per[\s-]capita(?:\s+rates?)?$/i.test(t)
    || /^(?:give|show|put|have|display)\s+(?:it\s+)?(?:to\s+)?(?:me\s+)?(?:it\s+)?(?:as|in)\s+(?:a\s+)?rates?(?:\s+per\s+100,?000(?:\s+(?:people|residents))?)?$/i.test(t)) return "as a rate";
  const g = /^(?:do|show|make|give|put|break)\s+(?:it|this|that|them)\s+(?:down\s+)?(?:per|by)\s+(year|month)s?(?:\s*(?:,|and)?\s*(?:not|instead of|rather than)\s+(?:each|every|per|by)\s+(?:month|year)s?)?$/i.exec(t);
  if (g) return `by ${g[1].toLowerCase()}`;
  // Setting the date range replaces the period ("same for <period>"), never adds to it.
  t = t.replace(/^(?:modify|change|update|adjust|set)\s+(?:it\s+)?(?:so\s+)?(?:that\s+)?(?:the\s+)?(?:date\s+range|years?|period|time\s*frame)\s+(?:is|are|to|=)\s+/i, "same for ");
  return t;
}

// An age word as a whole follow-up (P120): "just the juveniles", "what about teen victims", "teens only", "how many of the victims were children".
const AGE_WORDS = String.raw`(juveniles?|minors?|youths?|children|child|kids?|teens?|teenagers?|teenage)`;
const PERSON_WORDS = String.raw`(victims?|offenders?|arrestees?|arrests?)`;
const AGE_LEAD = new RegExp(String.raw`^(?:(?:just|only|now|and|add|what about|how about|show me|show|give me)\s+)*(?:the\s+)?${AGE_WORDS}(?:\s+${PERSON_WORDS})?(?:\s+only)?$`, "i");
const AGE_HOW_MANY = new RegExp(String.raw`^how many(?:\s+of\s+(?:them|those|the\s+${PERSON_WORDS}))?\s+(?:were|are|was)\s+(?:the\s+)?${AGE_WORDS}$`, "i");
/** An age already in a question: one age word, or a range or bound written in numbers. */
const AGE_IN_QUESTION = new RegExp(String.raw`\b${AGE_WORDS}\b`, "gi");
const NUMBER_AGE = /\b(?:aged?|ages|under|over|older than|younger than|between)\s+\d|\b\d{1,2}\s*(?:to|-|–)\s*\d{1,2}\s+years?\b|\byoung adults?\b|\bseniors?\b|\belderly\b/i;
const AGE_STOP = new Set(["the", "of", "many", "how", "are", "were", "was", "is", "in", "for", "number", "total", "all", "show", "me", "what", "did", "there", "by", "with", "a", "an", "and", "to", "from", "count", "give"]);
const personOf = (w: string) => (/^arrest/i.test(w) ? "arrestee" : /^offender/i.test(w) ? "offender" : "victim");
const personPlural = (p: string) => (p === "arrestee" ? "arrestees" : `${p}s`);
/** The age word's own sentence form: "teen" for 13 to 19, "juvenile" for under 18. */
const canonAge = (w: string) => (/^teen/i.test(w) ? "teen" : "juvenile");

/**
 * P120 follow-up: the age word goes in front of the previous question's crime and person word ("robbery victims in Houston" +
 * "just the juveniles" -> "juvenile robbery victims in Houston"). The person is the follow-up's, else the previous question's;
 * a previous question naming none is asked about, or takes "with a teen victim" when the follow-up names one. Another age
 * already in the question is replaced only when it is one plain age word; any other is asked about.
 */
function ageFollowUp(prev: string, ageWord: string, personWord: string | null): Rewrite {
  const canon = canonAge(ageWord);
  const base = prev.trim().replace(/[?.!]+$/, "");
  const prevAges = [...base.matchAll(AGE_IN_QUESTION)];
  if (NUMBER_AGE.test(base) || prevAges.length > 1) return ask(`Whether "${ageWord}" replaces the age already in the question.`);
  const persons = [...base.matchAll(new RegExp(String.raw`\b${PERSON_WORDS}\b`, "gi"))];
  const prevPerson = new Set(persons.map((m) => personOf(m[1])));
  const asked = personWord ? personOf(personWord) : null;
  if (prevPerson.size > 1) return ask(`Which of the people counted "${ageWord}" applies to.`);
  const withAge = (b: string) => {
    // Another plain age word in the question is replaced, keeping its plural.
    const old = [...b.matchAll(AGE_IN_QUESTION)][0];
    if (old) return b.replace(old[0], /s$/i.test(old[0]) && !/^(?:child)$/i.test(old[0]) ? `${canon}s` : canon);
    const m = new RegExp(String.raw`\b${PERSON_WORDS}\b`, "i").exec(b)!;
    // The crime words just before the person word start the phrase the age word leads.
    const before = b.slice(0, m.index).split(/(\s+)/);
    let at = before.length;
    for (let n = 0, i = before.length - 1; i >= 0 && n < 3; i--) {
      if (/^\s*$/.test(before[i])) continue;
      if (AGE_STOP.has(before[i].toLowerCase())) break;
      at = i; n++;
    }
    const head = before.slice(0, at).join("");
    return `${head}${canon} ${before.slice(at).join("")}${b.slice(m.index)}`;
  };
  if (!prevPerson.size) {
    if (asked) return ok(`${base} with a ${canon} ${asked}`, "the age added as a person of the question");
    const label: Record<string, string> = { victim: `Count ${canon} victims`, offender: `Count ${canon} offenders`, arrestee: `Count arrests of ${canon}s` };
    return ask(`Do you mean ${canon} victims, offenders or arrestees?`,
      (["victim", "offender", "arrestee"] as const).map((who) => ({ label: label[who], question: `${base} with a ${canon} ${who}` })));
  }
  const [prevP] = [...prevPerson];
  if (asked && asked !== prevP) {
    const swapped = base.replace(new RegExp(String.raw`\b${PERSON_WORDS}\b`, "i"), (m) => (/s$/i.test(m) ? personPlural(asked) : asked));
    return ask(`Do you mean ${canon} ${personPlural(asked)} instead of the ${personPlural(prevP)} counted?`, [
      { label: `Count ${canon} ${personPlural(prevP)}`, question: withAge(base) },
      { label: `Count ${canon} ${personPlural(asked)}`, question: withAge(swapped) }]);
  }
  return ok(withAge(base), "the age added");
}

export const deterministicRewriter: FollowUpRewriter = {
  rewrite(previous: string, followUp: string, thisYear = new Date().getFullYear()): Rewrite {
    const prev = previous.trim();
    const raw = followUp.trim();
    // The follow-up's own words, without lead-ins and "instead". An additive lead-in ("also 2023", "and Nashville") keeps
    // its meaning: the rest is read as "add ...", which only a place or a year completes (Codex 7b-04 re-check 1).
    const unled = raw.replace(/^(?:(?:ok(?:ay)?|now|then|so|please|can you|could you)\b[,;\s]*)+/i, "");
    const additive = /^(?:and|also|plus|as well as)\b[,\s]*/i.exec(unled);
    let f = unled.slice(additive ? additive[0].length : 0).replace(/\s*\binstead\b/i, "").replace(/[?.!\s]+$/, "").trim();
    if (additive) f = `add ${f}`;
    f = canonicalFollowUp(f);
    const fl = f.toLowerCase();
    const prevParts = partsOf(prev);

    // Every form below must take the whole follow-up: a form found inside longer words ("make it a bar chart for 2023")
    // would drop the rest, so it is asked about (Codex 7b-04.1).
    // Presentation only: the same data question (P69); the page's chart controls change the chart.
    if (PRESENTATION.some((r) => r.test(fl))) return ok(prev, "presentation only: the data question is unchanged", "presentation");

    // The previous turn was about the data itself (how many agencies reported, which states are missing, where the numbers come from, where a
    // term is defined): there is no figure to change, so a follow-up is a question of its own. Changing it as a figure ("Carjackings per year" after
    // "how is domestic violence defined?" -> "how is Carjackings defined by year") would build another question about the data.
    {
      const pp = partsOf(prev);
      if (readCoverage(prev, pp.measures.length > 0, pp.places.some((p) => !/^state:|^national/.test(String(p.value)))))
        return ok(raw, "the previous answer is about the data itself: this follow-up is a question of its own", "new");
    }

    // A complete question of its own (its own crime, place and period): asked as it is, nothing inherited. Without its
    // own period ("now murders in Nashville instead") it leans on the previous one, so it is not complete.
    // Every word read: beside what the reader recognizes, only an opener, punctuation or a plain filler word. Anything
    // else ("include", "using the same", "side by side", "for comparison") may relate it to the previous answer, so it is
    // asked about (Codex 7b-04 fourth and fifth passes).
    const own = partsOf(unled);
    const plain = readQuestion(unled, 2026).ledger.parts.filter((p) => p.clause === 0).every((p) => p.state === "recognized" || p.concept === "opener"
      || p.concept === "punctuation" || (p.concept === "filler" && NEW_FILLER.has(p.text.toLowerCase()))
      // "and" or "or" joining the question's own places ("Robberies in Memphis and Nashville by year from 2015 to 2024";
      // coordinator, 2026-11-01): plain words of a complete question, never a lead-in (that is checked below).
      || (p.concept === "connector" && /^(?:and|or)$/i.test(p.text.trim())));
    // A comparative or additive opening ("compare shoplifting in Nashville in 2023") relates it to the previous one.
    if (own.measures.length && own.places.length && own.periods.length && !/\binstead\b/i.test(raw) && plain
      && !/^(?:compare|vs\.?|versus|against|add|and|also|plus|as well as|with)\b/i.test(unled)
      // Words that point back at the previous answer ("alongside that") make it not a question of its own (Codex 7b-04 third pass).
      && !/\b(?:that|this|those|these|it|them|previous|before|above|alongside|compare[ds]?|versus|vs|against|instead|also|too|as well)\b/i.test(unled))
      return ok(raw, "a complete question of its own", "new");

    // Only now, for a follow-up that changes the previous question: that question must be one of its own. A follow-up
    // ("Make it per capita") names no crime or place, and only the turn before it would say what it changes (real
    // conversations, hand check #13). A complete new question, above, does not depend on it.
    if (!prevParts.measures.length && !prevParts.places.length) {
      // The previous turn names nothing to change (a reply such as "Countywide total"), so a follow-up that names its own crime and place
      // ("now compare to violent crime in Oakland since 2008") is read as the question it names (follow-up errors, 2026-11-17).
      const bare = unled.replace(/^(?:compare|vs\.?|versus|add|also|and|plus)\s+(?:to|with|against)?\s*/i, "").trim();
      const bareOwn = partsOf(bare);
      if (bareOwn.measures.length && bareOwn.places.length && !/\b(?:that|this|those|these|it|them|previous|before|above|same|instead)\b/i.test(bare))
        return ok(bare, "a complete question of its own: the previous turn names nothing to change", "new");
      return ask("The previous question was itself a change to an earlier one; ask the full question.");
    }

    // P72: supporting columns, one at a time (both together are not built: Codex 7b-04.4).
    const popCol = /^(?:(?:add|show|include|give)\s+(?:me\s+)?(?:a\s+|the\s+)?(?:column\s+(?:for|with|showing)\s+(?:the\s+)?)?population(?:\s+column)?|(?:with|and)\s+(?:the\s+)?population|what(?:'s| is| was) the population(?: used)?)$/.test(fl);
    const agCol = /^(?:how many agencies (?:reported|report(?:ing|ed)?)|(?:add|show|include)\s+(?:the\s+)?(?:number of\s+)?agencies reporting|(?:with\s+)?(?:the\s+)?number of agencies reporting)$/.test(fl);
    // The reader's own column flag, whatever the punctuation (Codex 7b-04 re-check 4).
    if ((popCol || agCol) && (readQuestion(prev, 2026).ledger as { column?: string | null }).column)
      return ask("The previous answer already has a supporting column; both together are not built (P72).");
    // Engine 2.0 (Jeff 2026-11-26, QL-nibrs-6d7c1e8aa9): "Durham, North Carolina and population" restates the previous question's own place and asks
    // for its population: the previous question with a population column, the scope kept, never a rate.
    const popOfPlace = /^(.+?)\s+(?:and|with)\s+(?:the\s+)?population$/.exec(fl);
    if (popOfPlace && !popCol && prevParts.places.length) {
      const head = popOfPlace[1].split(",")[0].trim();
      if (head && prev.toLowerCase().includes(head)) return ok(`${prev.replace(/[?.]\s*$/, "")}, with a column showing the population of each city`, "P72: the population of the places, scope kept");
    }
    if (popCol)
      return /\brate\b/i.test(prev) ? ok(`${prev.replace(/[?.]\s*$/, "")}, with a column showing the population used to calculate the rate`, "P72: the population used for the rate")
        : ask("A population column goes with a rate (P72); the previous answer has no rate.");
    if (agCol) {
      const geo = prevParts.places.some((p) => p.value === "national" || /^state:/.test(p.value ?? ""));
      return geo ? ok(`${prev.replace(/[?.]\s*$/, "")}, with the number of agencies reporting`, "P72: agencies reporting, for a state or national total")
        : ask("The number of agencies reporting goes with a state or national total (P72).");
    }

    // A county asked for as a whole ("countywide total", "countywide", "for the whole county"): the previous question with "countywide" added,
    // when its place is a county, which P70 declines with the county's own agency offered (Jeff 2026-11-22: P70 wins over P135's old sum).
    // A county named anywhere in the previous question (a comparison of two places has no single span of place words).
    const countyPrev = /\b(?:county|parish)\b/i.test(placeWords(prev, prevParts.places)?.text ?? "") || (prevParts.places.length > 0 && /\b(?:county|parish)\b/i.test(prev));
    if (/^(?:the\s+)?(?:county[-\s]?wide|(?:for\s+)?the\s+(?:whole|entire)\s+county)(?:\s+(?:total|figure|number|count))?(?:\s+only)?$/i.test(f)) {
      if (!countyPrev || /\bcounty[-\s]?wide\b/i.test(prev)) return ask("Which county is meant, or whether it is already the whole county.");
      return ok(`${prev.replace(/[?.!\s]+$/, "")}, countywide`, "P70: a county-wide request, declined with the county's own agency offered");
    }
    // "<a county> as a whole" ("for tarrant county, tx as a whole" after a Fort Worth question): the county in place of the previous place, asked
    // for county-wide, which P70 declines with the county's own agency offered (coordinator 2026-11-22: every gap blocks go-live).
    {
      const whole = /^(.*?\b(?:county|parish)\b.*?)[,\s]+as\s+a\s+whole$/i.exec(f);
      if (whole) {
        const inner = deterministicRewriter.rewrite(prev, whole[1], thisYear);
        if (inner.kind === "rewrite") return ok(`${inner.question.replace(/[?.!\s]+$/, "")}, countywide`, "P70: a county-wide request, declined with the county's own agency offered");
      }
    }

    // A rate in place of a count (P58, P59).
    // Also the wordings of the query log (follow-up errors, 2026-11-17): "use rates", "use crime rates instead of counts" ("instead" is already
    // taken out of `f`), "please change the metric to rates", "give me a rate per 100k". A scale other than 100,000 is not converted: asked.
    if (/^(?:make (?:it|this|that) (?:a |into a )?rates?|(?:show|give)(?: me)? (?:the )?rates?(?: of| instead of counts| rather than counts)?|rates?|per capita|as a rate|per 100,?000(?: residents)?)$/i.test(f.replace(/\s+instead of counts$/i, ""))
      || /^show rates instead of counts$/i.test(raw.replace(/[?.!]+$/, ""))
      || /^(?:(?:use|show|give|switch to)(?: me)?(?: the| a)?|(?:change|switch) the (?:metric|measure) to)\s+(?:crime\s+)?rates?(?:\s+per\s+(?:100,?000|100k))?(?:\s+(?:of counts|rather than counts))?$/i.test(fl)) {
      if (/\brate\b|per (?:capita|100)/i.test(prev)) return ask("The previous answer is already a rate.");
      const m = prevParts.measures[0];
      // A county-wide question stays one whatever is changed in it ("use rates" after "the countywide percent change in violent crimes in Cook
      // County"): it is asked again, and P70 declines it with the county's own agency offered.
      if (/\bcounty[-\s]?wide\b/i.test(prev)) return ok(prev, "P70: still a county-wide request, declined with the county's own agency offered");
      if (!m || prevParts.measures.length !== 1 || prev.indexOf(m.text) < 0) return ask("Which crime's rate is meant.");
      const at = prev.indexOf(m.text) + m.text.length;
      return ok(`${prev.slice(0, at)} rate${prev.slice(at)}`, "a count becomes a rate");
    }

    // Counts in place of a rate.
    if (/^(?:show |give me |make (?:it|this|that) )?(?:the )?(?:raw )?counts?(?: instead| rather than rates?)?$/i.test(f)) {
      const r = /\s+rates?\b(?:\s+per\s+100,?000(?:\s+residents)?)?|\s+per\s+(?:capita|100,?000(?:\s+residents)?)\b/i.exec(prev);
      return r ? ok(prev.replace(r[0], ""), "a rate becomes a count") : ask("The previous answer is already a count.");
    }
    // A change between the first and last periods of the previous answer (P54, P55).
    const chg = /^(?:(?:what(?:'s| is| was) the |the )?(percent(?:age)?|%) change|(?:how much did (?:it|they|that) change|what(?:'s| is| was) the change|(?:the )?change))$/i.exec(f);
    if (chg) {
      const r = /\bfrom\s+((?:19|20)\d{2})\s+(?:to|through)\s+((?:19|20)\d{2})\b/i.exec(prev);
      if (!r) return ask("Which two periods to compare.");
      const body = lcFirst(prev.replace(/\s+by\s+year\b/i, "").replace(/[?.]\s*$/, ""));
      return ok(`${chg[1] ? "Percent change" : "Change"} in ${body}`, "the first and last periods of the previous answer");
    }

    // The time grain: quarters (P71), months, years.
    if (/^(?:(?:make|show|turn|break|split|put)\s+(?:it|this|that|them)\s+(?:down\s+)?(?:by\s+quarters?|quarterly|into\s+quarters|in\s+quarters)|(?:show it\s+|break it down\s+)?(?:by|per|each)\s+quarters?|quarterly|(?:by\s+)?quarters)$/.test(fl)) {
      // The grain is replaced, never stacked ("by year by quarter": Codex 7b-04 re-check 3).
      if (/\bby (?:month|year)\b/i.test(prev)) return ok(prev.replace(/\bby (?:month|year)\b/i, "by quarter"), "P71: quarters as sums of months");
      if (/\bby\s+(?:quarter|day|week)\b|\bmonthly\b|\byearly\b|\bannual(?:ly)?\b/i.test(prev)) return ask("How the quarters relate to the previous answer's time grain.");
      return YEAR.test(prev) ? ok(beforePeriod(prev, "by quarter"), "P71: quarters as sums of months") : ask("Which period to show by quarter.");
    }
    // ("this is annual, show me by month": the log's wording, 2026-11-17.)
    const grain = /^(?:this is (?:annual|yearly|monthly)[,;]?\s*)?(?:(?:show(?: me)?(?: it)? |give me(?: it)? |break it down |split it )?by (month|year)|(monthly|annually|yearly|per month|per year|each month|each year))$/i.exec(f);
    if (grain) {
      const g = /month/i.test(grain[1] ?? grain[2]) ? "month" : "year";
      if (/\bby (?:month|year|quarter)\b/i.test(prev)) return ok(prev.replace(/\bby (?:month|year|quarter)\b/i, `by ${g}`), "the time grain replaced");
      if (/\bper (?:month|year)\b/i.test(prev)) return ok(prev.replace(/\bper (?:month|year)\b/i, `by ${g}`), "the time grain replaced");
      return ok(beforePeriod(prev, `by ${g}`), "the time grain added");
    }

    // "show 10 years", "the seven-year trend", "past 5 years": the last N complete years by year, from the release
    // (the reader reads "over the last N years"); the previous period and time grain are replaced, the rest kept.
    // Only whole-year periods are replaced; months, "since" or relative words are asked about. "go back further" asks.
    const lastN = /^(?:(?:show|give)(?:\s+me)?\s+|(?:(?:how|what)\s+about|now)\s+)?(?:the\s+)?(?:(?:last|past)\s+)?(\d{1,2}|two|three|four|five|six|seven|eight|nine|ten)[\s-]+years?(?:\s+trend)?$/i.exec(f);
    if (lastN) {
      const n = /^\d+$/.test(lastN[1]) ? Number(lastN[1]) : ["two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"].indexOf(lastN[1].toLowerCase()) + 2;
      // A previous question whose period is "over the last M years" takes the new N in its place (QL-ct-f4129a6a05).
      const lastM = [...prev.matchAll(/\b(over|in|for|during)\s+the\s+(?:last|past)\s+(\d{1,2})\s+years?\b/gi)];
      if (lastM.length === 1 && n >= 2 && n <= 20 && /^(?:how|what)\s+about\b|^now\b/i.test(f) && /\b(?:last|past)\b/i.test(f))
        return ok(prev.replace(lastM[0][0], `${lastM[0][1]} the last ${n} years`), "the last N years replaced");
      const period = /\s+(?:from\s+(?:19|20)\d{2}\s+(?:to|through)\s+(?:19|20)\d{2}|in\s+(?:19|20)\d{2})\b/i.exec(prev);
      // The previous period must be exactly the one phrase replaced: one year or one range ("in 2023 and 2024" asks).
      const whole = prevParts.periods.length === 1 && /^(?:year|range):/.test(String(prevParts.periods[0].value));
      if (n < 2 || n > 20 || !period || !whole || /\b(?:january|february|march|april|may|june|july|august|september|october|november|december|since|so far|year to date|this year|last year)\b/i.test(prev))
        return ask(`Which ${n}-year period to show.`);
      const body = prev.replace(period[0], "").replace(/\s+by\s+(?:month|year|quarter)\b/i, "").replace(/[?.]\s*$/, "");
      return ok(`${body} by year over the last ${n} years`, "the last N complete years, by year");
    }
    if (/^(?:can you\s+)?(?:go|show)\s+(?:me\s+)?(?:back\s+)?further(?:\s+back)?(?:\s+in\s+time)?$/i.test(f)) return ask("How far back to go.");

    // "remove 2025": a range shortened at either end (P69's guidance; F4).
    const rm = /^(?:remove|drop|exclude|without|take out|leave out)\s+((?:19|20)\d{2})$/i.exec(f);
    if (rm) {
      const y = Number(rm[1]);
      const r = /\bfrom\s+((?:19|20)\d{2})\s+(to|through)\s+((?:19|20)\d{2})\b/i.exec(prev);
      if (r && Number(r[3]) === y && Number(r[1]) < y) return ok(prev.replace(r[0], `from ${r[1]} ${r[2]} ${y - 1}`), "the range shortened at its end");
      if (r && Number(r[1]) === y && Number(r[3]) > y) return ok(prev.replace(r[0], `from ${y + 1} ${r[2]} ${r[3]}`), "the range shortened at its start");
      return ask(`Removing ${y} from this period.`);
    }

    // "change the start year to 1988", "going back to 1940": the first year of a range or "since" replaced (follow-up errors, 2026-11-17).
    // ("start rolling in 2000", "start in 2000": the same, for a rolling or any question with a first year or none.)
    const startYear = /^(?:(?:change|set|make)\s+(?:the\s+)?(?:start|starting|first)\s+year\s+(?:to|be)|(?:the same data,?\s*)?(?:but\s+)?(?:going\s+)?back\s+(?:to|until|as far as)|start(?:\s+rolling)?\s+(?:in|from|at))\s+((?:19|20)\d{2})$/i.exec(f.replace(/^show me /i, ""));
    if (startYear) {
      const y = startYear[1];
      const toPresent = /\bfrom\s+((?:19|20)\d{2})\s+(?:to|through)\s+(?:present|now|today|the present)\b/i.exec(prev);
      if (toPresent) return ok(prev.replace(/\bfrom\s+(?:19|20)\d{2}/i, `from ${y}`), "the range's first year replaced");
      if (!/\b(?:19|20)\d{2}\b/.test(prev) && /\brolling\b/i.test(prev) && prevParts.periods.length === 0) return ok(`${prev.replace(/[?.!\s]+$/, "")} since ${y}`, "the rolling question takes a first year");
      const fromTo = /\bfrom\s+((?:19|20)\d{2})\s+(to|through)\s+((?:19|20)\d{2})\b/i.exec(prev);
      const sinceM = /\bsince\s+((?:19|20)\d{2})\b/i.exec(prev);
      if (fromTo && Number(y) < Number(fromTo[3])) return ok(prev.replace(fromTo[0], `from ${y} ${fromTo[2]} ${fromTo[3]}`), "the range's first year replaced");
      if (!fromTo && sinceM && prevParts.periods.length === 1) return ok(prev.replace(sinceM[0], `since ${y}`), "the first year replaced");
      return ask(`Which period starts in ${y}.`);
    }

    // Breakdowns: added, or the attribute replaced (keeping whose it is unless the follow-up says).
    const by = /^(?:by|break (?:it )?down by|split by)\s+(?:the\s+)?(offenders?|arrestees?|victims?)?(?:'s|s')?\s*(race|sex|gender|ethnicity|age)(?:\s+groups?)?$/i.exec(f);
    if (by) {
      const attr = by[2].toLowerCase() === "gender" ? "sex" : by[2].toLowerCase();
      const has = /\bby\s+(?:the\s+)?(offender|arrestee|victim)?\s*(race|sex|gender|ethnicity|age)(?:\s+groups?)?\b/i.exec(prev);
      if (has) return ok(prev.replace(has[0], `by ${by[1] ? `${by[1].toLowerCase().replace(/s$/, "")} ` : has[1] ? `${has[1]} ` : ""}${attr}`), "the breakdown's attribute replaced");
      return ok(`${prev.replace(/[?.]\s*$/, "")} by ${by[1] ? `${by[1].toLowerCase().replace(/s$/, "")} ` : ""}${attr}`, "a breakdown added");
    }
    // A hate crime breakdown by bias type (QL-hc-4cef33c1eb): added, or the earlier "by bias type" kept as it is.
    if (/^(?:by|break (?:it )?down by|split by)\s+(?:the\s+)?bias(?:\s+(?:type|motivation|category))?$/i.test(f)) {
      if (/\bby\s+bias\b/i.test(prev)) return ask("The previous answer is already by bias type.");
      // The reader reads "by bias"; a following "type" would be a word left unread.
      return ok(`${prev.replace(/[?.!\s]+$/, "")} by bias`, "a breakdown by bias type added");
    }
    // P65's pairing named by the follow-up.
    if (/^(?:(?:use|show|count)\s+)?only\s+(?:the\s+)?offenders?\s+linked\s+to\s+(?:each|the)\s+victims?$|^(?:use\s+)?(?:only\s+)?(?:the\s+)?linked\s+offenders?(?:\s+only)?$|^(?:by\s+)?(?:the\s+)?(?:offenders?\s+)?who\s+(?:killed|attacked)\s+(?:them|each victim)$/.test(fl)) {
      const has = /\bby\s+offender\s+(race|sex|ethnicity|age)\b/i.exec(prev);
      if (!has) return ask("Which offender breakdown to link to each victim.");
      const verb = /\bmurder|homicide|killed\b/i.test(prev) ? "killed" : "attacked";
      return ok(prev.replace(has[0], `by the ${has[1].toLowerCase()} of the offender who ${verb} them`), "P65's pairing named");
    }
    // The other sex.
    // "now give me male victims", "what about female offenders": the lead-in is dropped; a person named must be one the question names.
    const sxLead = /^(?:(?:now|ok)[,;]?\s+)?(?:(?:give|show)(?:\s+me)?\s+|(?:what|how)\s+about\s+)?(male|female|men|women)(?:\s+(victim|offender|arrestee)s?)?$/i.exec(f);
    const sx = sxLead && (!sxLead[2] || new RegExp(`\\b${sxLead[2]}s?\\b`, "i").test(prev)) ? sxLead : null;
    if (sx) {
      const want = /^(male|men)$/i.test(sx[1]) ? "male" : "female";
      // A named person only picks the sex when the question names that person alone; with victims and offenders both named, which one is meant is asked (Codex row-1 review).
      if (sx[2] && new Set([...prev.matchAll(/\b(victim|offender|arrestee)s?\b/gi)].map((m) => m[1].toLowerCase())).size > 1)
        return ask(`The previous question names more than one person type; which one should be ${want}?`);
      const has = /\b(male|female)\b/i.exec(prev);
      // One sex word only: with two ("female victims with female offenders") which one is meant is asked (Codex 7b-04 seventh pass).
      // Asked with a button for each reading, each a complete question (coordinator, 2026-11-01).
      const sexes = [...prev.matchAll(/\b(?:male|female)\b/gi)];
      if (sexes.length > 1) return ask(`Which "${sexes.map((w) => w[0]).join('" or "')}" should be ${want}?`, sexes.map((w) => {
        const q = `${prev.slice(0, w.index)}${w[0][0] === w[0][0].toUpperCase() ? ucFirst(want) : want}${prev.slice(w.index! + w[0].length)}`;
        return { label: q, question: q };
      }));
      if (!has || (prev.match(/\b(?:men|women|boys|girls)\b/gi) ?? []).length) {
        const base = prev.trim().replace(/[?.!]+$/, "");
        // Each button says what it counts: "with a female offender" counts the female offenders (Codex decline review 01).
        // The shadow offers only the ones the reader reads whole.
        const label = { victim: `Count ${want} victims`, offender: `Count ${want} offenders`, arrestee: `Count arrests of ${want}s` };
        return ask(`Do you mean ${want} victims, offenders or arrestees?`,
          (["victim", "offender", "arrestee"] as const).map((who) => ({ label: label[who], question: `${base} with a ${want} ${who}` })));
      }
      const word = has[1][0] === has[1][0].toUpperCase() ? ucFirst(want) : want;
      return ok(prev.replace(has[0], word), "the sex replaced");
    }

    // An age word (P120): "just the juveniles", "what about teen victims", "how many of the victims were children". The age word goes
    // in front of the previous question's crime and person word; the person is the follow-up's, else the previous question's, else asked
    // (the same shape as the sex follow-up above).
    const ag = AGE_LEAD.exec(fl);
    const agHow = AGE_HOW_MANY.exec(fl);
    if (ag || agHow) return ageFollowUp(prev, ag ? ag[1] : agHow![2], (ag ? ag[2] : agHow![1]) ?? null);

    // "combined": the same places as one total.
    if (/^(?:combined|combine (?:them|those|these)|(?:all )?together|as one total)$/i.test(f)) {
      if (prevParts.places.length < 2) return ask("Which places to combine.");
      return /\bcombined\b/i.test(prev) ? ask("The places are already combined.") : ok(beforePeriod(prev, "combined"), "the same places as one total");
    }

    // A period in place of the previous one (coordinator, 2026-11-01: "show me 2023" is the first follow-up most people
    // try): a year, a range of years or a month, after a lead-in or none; relative periods computed from the previous
    // question's period. The previous question must have one period; otherwise it is asked about.
    // ("make it 2010 to 2025", "do it for 2024", "what's the data on 2026", "since 2019": the query log's wordings, 2026-11-17.)
    const lead = /^(?:(?:show|give)(?: me)?|(?:let'?s|lets) do|(?:what|how) about|(?:the )?same(?: thing)? for|do it for|make it|what(?:'s| is) the data (?:on|for)|do|for|in|during)\s+/i;
    const asPeriod = f.replace(lead, "").trim();
    const pr = onePeriod(prev);
    const range = new RegExp(`^(?:from\\s+)?((?:19|20)\\d{2})\\s*(?:to|through|-|–)\\s*((?:19|20)\\d{2})$`, "i").exec(asPeriod);
    const month = new RegExp(`^(?:in\\s+)?(${MONTHS})\\s+((?:19|20)\\d{2})$`, "i").exec(asPeriod);
    const since = /^since\s+((?:19|20)\d{2})$/i.exec(asPeriod);
    if (range || month || since) {
      if (range && Number(range[1]) >= Number(range[2])) return ask(`Which years "${asPeriod}" means.`);
      const words = range ? `from ${range[1]} to ${range[2]}` : month ? `in ${ucFirst(month[1].toLowerCase())} ${month[2]}` : `since ${since![1]}`;
      // A previous question with no period at all takes this one (real turns: "which city had the steepest decline in
      // total violent crime?", then "from 2015 to 2024"), as a bare year does; one with another period is asked about.
      // "Modify so the date range is 1960 through 2024": the words set the period, so the previous one is replaced even
      // when it is "since 2000" (follow-up cluster B).
      const setsPeriod = /\b(?:date\s+range|years?|period|time\s*frame)\s+(?:is|are|to|=)\b/i.test(raw);
      // Only one period phrase, matched whole (Codex follow-up-rewrites review 01: two periods, or "since 2010 through June
      // 2024", would be replaced in part): otherwise asked.
      const phrases = [...prev.matchAll(/\b(?:since|from|starting(?:\s+in)?)\s+(?:19|20)\d{2}(?:\s*(?:-|–|to|through)\s*(?:the\s+)?(?:present|now|today|(?:19|20)\d{2}))?\b/gi)];
      const prevPhrase = phrases.length === 1 && prevParts.periods.length <= 1
        && !/^\s*(?:-|–|to|through|thru|until|till|and)\b/i.test(prev.slice(phrases[0].index! + phrases[0][0].length)) ? phrases[0] : null;
      if (!pr && setsPeriod && prevPhrase) return ok(prev.replace(prevPhrase[0], words), "the period set by the follow-up replaces the previous one");
      if (!pr) return prevParts.periods.length || YEAR.test(prev) || /\b(?:since|this year|last year|so far|year to date|past|last \d+)\b/i.test(prev)
        ? ask(`Whether ${asPeriod} replaces the whole period or is added to it.`)
        : ok(`${prev.replace(/[?.!\s]+$/, "")} ${words}`, "the previous question takes the period");
      return ok(withPeriod(prev, pr, words), range ? "the period replaced by a range of years" : month ? "the period replaced by a month" : "the period replaced by a start year");
    }
    const rel = asPeriod.toLowerCase().replace(/^the\s+/, "");
    const shift = /^(?:year before|previous year|prior year|year before that)$/.test(rel) ? -1 : /^(?:year after|following year|next year|year after that)$/.test(rel) ? 1 : 0;
    const beforeN = /^(\w+)\s+years\s+(?:before|prior to)\s+(?:that|then)$/.exec(rel);
    if (shift || beforeN || rel === "last year") {
      if (!pr) return ask("Which period is meant: the previous question has more than one, or none.");
      const n = beforeN ? NUMBER[beforeN[1]] ?? Number(beforeN[1]) : 0;
      if (beforeN && !(n >= 2 && n <= 20)) return ask(`Which years "${asPeriod}" means.`);
      if (shift) {
        // A year before or after one year: that year. After a range it could be the one year next to it or the whole
        // range moved by a year: a button for each.
        const y = shift < 0 ? pr.from - 1 : pr.to + 1;
        if (pr.from === pr.to) return ok(withPeriod(prev, pr, `in ${y}`), `the year ${shift < 0 ? "before" : "after"} the previous question's`);
        return ask(`Whether "${asPeriod}" means ${y} alone or the whole period moved by a year.`, [
          { label: String(y), question: clean(withPeriod(prev, pr, `in ${y}`)) },
          { label: `${pr.from + shift} to ${pr.to + shift}`, question: clean(withPeriod(prev, pr, `from ${pr.from + shift} to ${pr.to + shift}`)) }]);
      }
      if (beforeN) {
        // "The three years before that" is the span before the period; "three years before that" is one year, three
        // years back (Codex follow-up review 01.2). An offset from a range is asked about.
        if (/^the\s/i.test(asPeriod)) return ok(withPeriod(prev, pr, `from ${pr.from - n} to ${pr.from - 1}`), `the ${n} years before the previous question's period`);
        if (pr.from === pr.to) return ok(withPeriod(prev, pr, `in ${pr.from - n}`), `${n} years before the previous question's year`);
        return ask(`Which years "${asPeriod}" means.`, [
          { label: String(pr.from - n), question: clean(withPeriod(prev, pr, `in ${pr.from - n}`)) },
          { label: `${pr.from - n} to ${pr.from - 1}`, question: clean(withPeriod(prev, pr, `from ${pr.from - n} to ${pr.from - 1}`)) }]);
      }
      // "Last year" can mean the calendar's last year or the year before the one asked about (after a range, the year
      // before it): a button for each, unless both are the same year (Codex follow-up review 01.3).
      const calendar = thisYear - 1, before = pr.from - 1;
      if (calendar === before) return ok(withPeriod(prev, pr, `in ${calendar}`), "last year: the calendar's last year");
      return ask("Which year \"last year\" means.", [
        { label: String(calendar), question: clean(withPeriod(prev, pr, `in ${calendar}`)) },
        { label: String(before), question: clean(withPeriod(prev, pr, `in ${before}`)) }]);
    }

    // Place and period: "what about Dallas?", "what about Denver in 2023?", "same for 2023", "2024", "compare to X", "add X".
    // A bare year after a lead-in ("show me 2023", "give me 2023") is the year alone, replaced or added below; the
    // lead-ins "show me", "give me" and "in" never route other words to the place and period forms.
    if (asPeriod !== f && /^(?:19|20)\d{2}$/.test(asPeriod)) f = asPeriod;
    // A swap: "exclude Boston but include Baltimore", "remove Boston and add Baltimore", "replace Boston with Baltimore", "swap Boston for Baltimore":
    // one place of the previous question out and another in, in the same spot (Engine 2.0 / coordinator 2026-11-22, QL-ct-0fa509b9b4). Both must be
    // places the reader finds, the one out one of the previous question's places; anything else is asked.
    const swap = /^(?:please\s+)?(?:(?:exclude|remove|drop|take out|leave out|without)\s+(.+?)\s*(?:,\s*)?(?:but|and|then|,)\s+(?:also\s+)?(?:include|add|use|put in)\s+(.+)|(?:replace|swap(?: out)?|change)\s+(.+?)\s+(?:with|for|by|to)\s+(.+))$/i.exec(f.replace(/[?.!\s]+$/, ""));
    if (swap) {
      const out = (swap[1] ?? swap[3]).replace(/^the\s+/i, "").trim(), into = (swap[2] ?? swap[4]).replace(/^the\s+/i, "").trim();
      const one = (name: string) => { const t = partsOf(`Shoplifting in ${name}`); return t.places.length === 1 && t.places[0].text.replace(/^the\s+/i, "").toLowerCase() === name.toLowerCase()
        && t.all.every((p) => ["measure", "place", "filler"].includes(p.concept)) ? t.places[0] : null; };
      const po = one(out), pi = one(into);
      if (!po || !pi) return ask(`What "${f}" changes in the previous question.`);
      const at = prevParts.places.findIndex((p) => p.value === po.value);
      const pw = placeWords(prev, prevParts.places);
      if (at < 0 || !pw || prevParts.places.length < 2) return ask(`Which place to take out: ${out} is not one of the places in the previous question.`);
      if (prevParts.places.some((p) => p.value === pi.value)) return ask(`${into} is already one of the places in the previous question.`);
      if (/\bcombined\b/i.test(prev)) return ask(`Whether ${into} joins the combined total in place of ${out}.`);
      // The place's words in the previous question as typed (the reader's spans are in its own rewritten text).
      const words = prevParts.places[at].text.replace(/^the\s+/i, "").trim();
      const found = new RegExp(`(?<![A-Za-z])${words.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![A-Za-z])`, "i").exec(prev);
      if (!found) return ask(`Which place to take out: ${out} is not written as such in the previous question.`);
      return ok(prev.slice(0, found.index) + into + prev.slice(found.index + found[0].length), "one place replaced by another");
    }
    // Two places side by side ("Chicago vs Memphis", "Memphis and Nashville", "compare Memphis and Nashville"): both
    // replace the previous question's place, and nothing else changes (coordinator 2026-11-02: deterministic, no model).
    const pair = /^(?:compare\s+)?(.+?)\s+(?:vs\.?|versus|and|with)\s+(.+?)$/i.exec(f);
    if (pair) {
      const [a, b] = [pair[1], pair[2]].map((x) => x.replace(/^the\s+/i, "").trim());
      const t = partsOf(`Shoplifting in ${a} and ${b}`);
      const names = t.places.map((p) => p.text.replace(/^the\s+/i, "").toLowerCase());
      if (t.places.length === 2 && names[0] === a.toLowerCase() && names[1] === b.toLowerCase()
        && t.all.every((p) => ["measure", "place", "filler"].includes(p.concept)) && t.measures.every((m) => m.text === "Shoplifting")) {
        const pw = placeWords(prev, prevParts.places);
        if (!pw) return ask("Where to put the new places.");
        if (/\bcombined\b/i.test(prev)) return ask(`Whether ${a} and ${b} are combined or shown side by side.`);
        return ok(`${prev.slice(0, pw.at)}${a} and ${b}${prev.slice(pw.at + pw.text.length)}`, "the place replaced by two places");
      }
    }
    const pp =/^(?:(?:what|how) about|calculate (?:the )?(?:same )?for|(?:show|give)(?: me)?(?: the)? same (?:chart and table |chart |table |data |thing )?for|do it for|(?:the )?same (?:thing )?for|do|(?:show|give)(?!\s+(?:me\s+)?(?:just|only)\b)(?: me)?|(?:and )?for|(compare (?:it |this |that )?(?:to|with)|add|plus|and|vs\.?|versus))\s+(.+)$/i.exec(f);
    // A bare place ("washington state", "minneapolis"), or a place and year, is read as "what about ..." (P23): the
    // follow-up's words must be nothing but that place (and year).
    const bare = (() => {
      if (pp) return null;
      const t = partsOf(`Shoplifting in ${f}`);
      return t.places.length === 1 && t.all.every((p) => ["measure", "place", "period", "filler"].includes(p.concept)) && t.measures.every((m) => m.text === "Shoplifting") ? f : null;
    })();
    // "now do violent crime", "do it for robbery": a lone crime after a do-lead is the crime branch's (the lead is taken off).
    const loneCrime = (s: string) => { const c = partsOf(`${ucFirst(s)} in Memphis in 2024`);
      return c.measures.length === 1 && c.places.length === 1 && c.periods.length <= 1 && !YEAR.test(s) && c.all.every((p) => ["measure", "place", "period", "filler"].includes(p.concept)); };
    if (pp && !pp[1] && /^do(?: it for)?\s/i.test(f) && loneCrime(pp[2]) && partsOf(`Shoplifting in ${pp[2]}`).places.length === 0) f = pp[2];
    const target = pp && f === pp[2] ? null : pp ? pp[2] : /^(?:in\s+)?(?:19|20)\d{2}$/i.test(f) ? f : bare;
    if (target !== null) {
      const adding = !!pp?.[1];
      const t = partsOf(`Shoplifting in ${target}`);
      // FREEZE13 (Jeff 12-07, H3): "the same for arrests", "and property crime?" name a lone crime or arrests, not a place: the previous question's crime is replaced.
      if (t.places.length === 0 && (/^(?:arrests?|arrest\s+rates?)$/i.test(target.trim()) || loneCrime(target.trim()))) {
        const m = prevParts.measures[0];
        const word0 = /^arrest/i.test(target.trim()) ? "arrests" : target.trim();
        if (m && prevParts.measures.length === 1 && prevParts.places.length > 0 && prev.indexOf(m.text) >= 0 && m.text.toLowerCase() !== word0.toLowerCase()) {
          const word = word0;
          return ok(prev.replace(m.text, /^[A-Z]/.test(prev.slice(prev.indexOf(m.text))) ? ucFirst(word) : word), "the crime replaced");
        }
      }
      // Nothing but a place and a year: "what about Nashville by month" would drop "by month" (Codex 7b-04.1).
      if (!t.all.every((p) => ["measure", "place", "period", "filler"].includes(p.concept)) || t.measures.some((m) => m.text !== "Shoplifting") || t.places.length > 1
        || !/^(?:the\s+)?[^\d]*?(?:\s+in\s+(?:19|20)\d{2})?$|^(?:in\s+)?(?:19|20)\d{2}$/i.test(target.trim()))
        return ask(`What "${target}" changes in the previous question.`);
      const yearOnly = /^(?:in\s+)?((?:19|20)\d{2})$/i.exec(target.trim());
      const newPlace = t.places.length ? target.replace(/\s+in\s+(?:19|20)\d{2}$/i, "").replace(/^the\s+/i, "").trim() : null;
      const newYear = yearOnly?.[1] ?? /\bin\s+((?:19|20)\d{2})$/i.exec(target)?.[1] ?? null;
      if (!newPlace && !newYear) return ask(`What "${target}" changes in the previous question.`);
      // The new place is exactly the place the reader found: other words ("combined with Knoxville") would be dropped
      // or misplaced (Codex 7b-04 sixth pass).
      if (newPlace && (t.places.length !== 1 || newPlace.toLowerCase() !== t.places[0].text.replace(/^the\s+/i, "").toLowerCase()))
        return ask(`What "${target}" changes in the previous question.`);
      let q = prev;
      if (newPlace) {
        const pw = placeWords(prev, prevParts.places);
        if (!pw) return ask("Where to put the new place.");
        // Places joined by "and", never commas: "Tulsa, Oklahoma City" reads as Tulsa, Oklahoma and a stray "City".
        const list = pw.text;
        // A place compared with or added to a combined group: one more in the total, or the group against it? Asked
        // (Codex 7b-04 third pass: "compare to Knoxville" must never join a combined total).
        if (adding && /\bcombined\b/i.test(prev)) return ask(`Whether ${newPlace} joins the combined total or is shown beside it.`);
        if (adding) {
          q =`${q.slice(0, pw.at)}${list} and ${newPlace}${q.slice(pw.at + pw.text.length)}`;
        } else if (severalPlaces(prev, prevParts.places) && newYear) {
          // A new place and a new year after several places: the options would have to carry both; asked plainly.
          return ask(`Whether ${newPlace} in ${newYear} replaces ${pw.text} or is added to them, and for which period.`);
        } else if (severalPlaces(prev, prevParts.places)) {
          // Each option's question says exactly what its label says: "separately" never keeps "combined" (Codex 7b-04
          // fourth pass), and a combined group can instead take the new place into its total.
          const n = COUNT[prevParts.places.length + 1] ?? prevParts.places.length + 1;
          const withNew = `${prev.slice(0, pw.at)}${list} and ${newPlace}${prev.slice(pw.at + pw.text.length)}`;
          const combinedPrev = /\s+combined\b/i.test(prev);
          return ask(`Whether ${newPlace} replaces ${pw.text} or is added to them.`, [
            { label: `${newPlace} only`, question: clean(`${prev.slice(0, pw.at)}${newPlace}${prev.slice(pw.at + pw.text.length)}`.replace(/\s+combined\b/i, "")) },
            { label: `Add ${newPlace}; show all ${n} separately`, question: clean(withNew.replace(/\s+combined\b/i, "")) },
            ...(combinedPrev ? [{ label: `Add ${newPlace} to the combined total`, question: clean(withNew) }] : [])]);
        } else if (/^state:/.test(String(t.places[0].value)) && !adding && !/\binstead\b/i.test(raw) && !/^state:|^national/.test(String(prevParts.places[0].value))) {
          // A state after a city, with no "instead" (which replaces, as before; Codex review of the rule fixes, 1): a bare
          // state names an ambiguous city's state (real conversations: "Missouri" answering "which Springfield?"); any
          // other wording ("what about Missouri"), a year, or a city already placed asks which is meant.
          if (bare !== null && /^ambiguous:/.test(String(prevParts.places[0].value)) && !newYear)
            q = `${q.slice(0, pw.at)}${pw.text}, ${newPlace}${q.slice(pw.at + pw.text.length)}`;
          else return ask(`Whether ${newPlace} means the state or ${pw.text} in ${newPlace}.`);
        } else {
          // "King County, Washington State": the word "State" after the county's state goes with the place replaced (QL-ct-36ce0013c3).
          const rest = q.slice(pw.at + pw.text.length);
          q = `${q.slice(0, pw.at)}${newPlace}${pw.text.includes(",") && !/\bstate\s*$/i.test(newPlace) ? rest.replace(/^\s+State\b/, "") : rest}`;
        }
      }
      if (newYear) {
        // Only a period of one whole year ("in 2024") is replaced or added to; a range, a set of years, months or
        // relative words are asked about (Codex 7b-04.2). A question with no period takes the year.
        const one = /\b(in|during)\s+((?:19|20)\d{2})\b(?!\s+(?:to|through|and)\b)/i.exec(q);
        const monthBefore = one && /\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\s*$/i.test(q.slice(0, one.index + one[1].length + 1));
        const otherPeriod = /\bfrom\s+(?:19|20)\d{2}\b|\bsince\b|\band\s+(?:19|20)\d{2}\b|\b(?:january|february|march|april|may|june|july|august|september|october|november|december)\b|\b(?:this|last|past)\s+(?:year|month|\d+)|\bso far\b|\byear to date\b/i.test(q);
        if (otherPeriod || monthBefore || (!one && (YEAR.test(q) || prevParts.periods.length))) return ask(`Whether ${newYear} replaces the whole period or is added to it.`);
        if (adding && newPlace) return ask(`Whether ${newYear} replaces the period for ${newPlace} or is added to it.`);
        if (adding) {
          if (!one) return ask(`Which period ${newYear} is added to.`);
          if (one[2] === newYear) return ask(`${newYear} is already the period asked.`);
          const ys = [one[2], newYear].sort();
          q = q.replace(one[0], `${one[1]} ${ys[0]} and ${ys[1]}`);
        } else q = one ? q.replace(one[0], `${one[1]} ${newYear}`) : `${q.replace(/[?.]\s*$/, "")} in ${newYear}`;
      }
      return ok(q, adding ? (newPlace ? "a place added" : "a year added") : newPlace && newYear ? "the place and year replaced" : newPlace ? "the place replaced" : "the year replaced or added");
    }

    // A crime and a time grain together ("murders per year", "number homicides by year"): the crime replaced, then the grain set, each by its own rule.
    const cg = /^(?:the\s+)?(?:number\s+(?:of\s+)?)?(.+?)\s+(?:per|by|each)\s+(year|month)$/i.exec(f);
    if (cg && loneCrime(cg[1])) {
      const r1 = deterministicRewriter.rewrite(prev, cg[1], thisYear);
      const r2 = r1.kind === "rewrite" ? deterministicRewriter.rewrite(r1.question, `by ${cg[2].toLowerCase()}`, thisYear) : null;
      if (r2 && r2.kind === "rewrite") return ok(r2.question, "the crime replaced and the time grain set");
    }

    // A crime in place of the previous one ("now murders instead").
    // "just vehicle burglaries", "give me just murders": the crime replaced too (follow-up errors, 2026-11-17).
    const justM = /^(?:(?:show|give)(?: me)?\s+)?(?:just|only)\s+(.+)$/i.exec(f);
    const fc = justM ? justM[1] : f;
    const cr = partsOf(`${ucFirst(fc)} in Memphis in 2024`);
    // Nothing else: "murders in Nashville instead" would drop Nashville (Codex 7b-04.1).
    const onlyCrime = cr.measures.length === 1 && cr.places.length === 1 && cr.periods.length <= 1 && !YEAR.test(fc)
      && cr.all.every((p) => ["measure", "place", "period", "filler"].includes(p.concept));
    if (onlyCrime && (/\binstead\b/i.test(raw) || !!justM || fc.split(/\s+/).length <= 3)) {
      const m = prevParts.measures[0];
      // The question named no crime ("victim age breakdown in Detroit in 2023", then the "Another crime" entry): the crime named fills it in.
      if (!prevParts.measures.length) {
        const at = prev.search(/\sin\s/i);
        const base = prev.replace(/[?.]\s*$/, "");
        return ok(at > 0 ? `${base.slice(0, at)} for ${fc}${base.slice(at)}` : `${base} for ${fc}`, "the crime named");
      }
      if (!m || prevParts.measures.length !== 1 || prev.indexOf(m.text) < 0) return ask("Which crime to replace.");
      const word = /^[A-Z]/.test(prev.slice(prev.indexOf(m.text))) ? ucFirst(fc) : fc;
      return ok(prev.replace(m.text, word), "the crime replaced");
    }
    return ask(PLACE_ASK);
  },
};
