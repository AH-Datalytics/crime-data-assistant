/**
 * Plain-words labels for explain mode. A rule name is a code position (`function.KIND.WORDS`); this table says in plain English what that part of
 * the engine does, so the report never shows a bare code name. scripts/check-explain-labels.js fails when a rule name's function has no label here.
 * Nothing here is read by the answering code.
 */
/** What each function (the first part of a rule name) is for. Keyed by the exact prefix before the first "." or ":" of the name, with any "answer:" stripped. */
export const FUNCTION_LABELS: Record<string, string> = {
  agencyListQuestion: "Question asking for a list of agencies",
  allBlankMonthly: "Monthly figures that are all blank",
  answerAsked: "Question about a data-source topic (gang, FBI data, chart wording, vague assaults)",
  answerSameMonths: "Same months of each year",
  cityListAnswer: "List of cities",
  clarifyInstead: "Ask instead of answering",
  coverageOf: "Accuracy or coverage of the data",
  DEFAULT_EVERY_YEAR: "Every-year default (a question with no period asks for every year)",
  deferHeavy: "Heavy question held for later",
  everyBreakdown: "Every breakdown at once",
  finalWording: "Final wording of a decline",
  fixReason: "Reason sentence rewritten before declining",
  fromLedger: "Main reply builder (after the question is read)",
  "fromLedger->answerClearanceShare": "Share-cleared answer",
  "fromLedger->answerClearanceTypePlaces": "Clearance by type for several places",
  "fromLedger->answerPlaces": "Several places side by side",
  "fromLedger->answerStateClearanceRanking": "State clearance ranking",
  "fromLedger->answerStateMulti": "Several states, several crimes",
  "fromLedger->answerStateSet": "Set of states",
  "fromLedger->answerStateSum": "Total across states",
  hateOutcome: "Hate crime questions",
  kingsCountyAsk: "Kings County asked (Brooklyn or California)",
  nibrsHasNoReports: "No NIBRS reports from the place or year",
  notYet: "Not built yet",
  populationOnlyCitiesAsk: "Population question that names only cities",
  populationQuestion: "Population question",
  READ_PEOPLE_CUT: "Words about people cut before reading",
  reconcileCityState: "City and state put together",
  scorecardOf: "Scorecard for a place",
  shadowAnswerCore: "Core answer path",
  shadowAnswerOuter: "Outer answer path",
  shadowAnswerOuterBase0: "First checks before reading the question",
  shadowFollowUpCore: "Follow-up question, core path",
  shadowFollowUpOuter: "Follow-up question, outer path",
  shrCityRanking: "Homicide city ranking",
  shrOutcome: "Homicide report outcome",
  spanChoices: "Choice of time span",
  staffingQuestion: "Police staffing question",
  staffTerms: "Staffing terms",
  stateCitiesClearanceAsk: "State's cities asked for clearance",
  toolQuestion: "Question about the tool itself (downloads, chart, earlier question)",
  unsolvedStateAsk: "State clearance asked",
  VICTIMS_OR_OFFENDERS_ASK: "Victims or offenders asked",
  whySeasonDecline: "Why or season question",
  withNextStep: "Reply with a next step offered",
  answerStateClearanceRanking: "State clearance ranking",
  answerStateClearanceSeries: "State clearance over the years",
  answerCurrentClearance: "Clearance for the current year",
  answerClearanceTypePlaces: "Clearance by type for several places",
  answerClearanceShare: "Share of crimes cleared",
  answerCoverage: "How much of the data a place reports (coverage)",
  answerCurrent: "Current-year trend figure (Crime Index)",
  answerCurrentRanking: "Current-year ranking of places",
  answerCurrentSeveral: "Current-year figures for several crimes or places",
  answerCurrentSeveralRate: "Current-year rates for several crimes or places",
  answerCurrentRolling: "Current-year rolling twelve months",
  answerHistorical: "Historical (FBI UCR) figure",
  answerBeside: "Two places or crimes side by side",
  answerHistoricalRanking: "Historical ranking",
  answerHistoricalStatesByYear: "Historical figures for each state by year",
  answerHistoricalSet: "Historical figures for a set of places",
  answerHistoricalRegion: "Historical figures for a region",
  answerCountywide: "Countywide figures",
  answerHistoricalPosition: "Where a place ranks historically",
  done: "Places answer built",
  answerPopulation: "Population figure",
  answerCityPopulation: "City population figure",
  answerAgencyList: "List of agencies",
  previewOf: "Preview of an answer",
  answerShr: "Homicide report (SHR) figure",
  answerShrRanking: "Homicide report ranking",
  answerShrRolling: "Homicide report rolling figure",
  answerSrs: "Summary reporting (SRS) figure",
  answerSrsPeak: "Summary reporting peak year",
  answerSrsStreak: "Summary reporting streak of years",
  answerSrsSeveral: "Summary reporting figures for several crimes or places",
  answerStaffing: "Police staffing figure",
  answerStateMulti: "Several states, several crimes",
  answerStateSet: "Set of states",
  answerStateSum: "Total across states",
};
/** What the kind of reply means. */
export const REASON_LABELS: Record<string, string> = {
  forecast: "asks for a forecast",
  not_recorded_in_nibrs: "the data does not record it",
  outside_release_coverage: "outside the years or places the data covers",
  unsupported_capability: "something the tool does not do",
  unresolved_place: "the place could not be found",
  explanation_requested: "asks why, which the data cannot say",
  below_agency_level: "below the agency level",
  rate_by_group: "a rate for a group the data cannot give",
  court_outcome: "court outcome, which is not in the data",
  incident_detail: "incident detail the data does not hold",
  coverage_below_threshold: "the place reports too little to answer",
  reader: "the reader could not tell what was meant",
};
const KIND_LABELS: Record<string, string> = {
  CLARIFY: "asked a question back", ANSWER: "answered", DELIVER_SRS: "delivered a summary-reporting answer", DELIVER_HISTORICAL: "delivered a historical answer",
  DELIVER_CURRENT: "delivered a current-year answer", DELIVER_SHR: "delivered a homicide-report answer", DELIVER_COVERAGE: "delivered a coverage answer", DELIVER_ROUTE: "sent to another tab",
  NOT_YET: "not built yet",
};
const sentenceCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
/** The plain-words label for a rule name, or null when its function has no entry (the check script fails on that). */
export function plainRule(name: string): string | null {
  const n = name.replace(/^answer:/, "");
  const head = /^(.+?)(?:\.|$)/.exec(n)?.[1] ?? n;
  const fn = head.includes(":") ? head.slice(head.indexOf(":") + 1) : head;
  const where = FUNCTION_LABELS[fn];
  if (!where) return null;
  const rest = n.slice(head.length + 1);
  const parts = rest.split(".");
  const kindKey = parts[0].replace(/_\d+$/, "");
  const reason = REASON_LABELS[kindKey.toLowerCase()];
  if (reason) return `${where}: declined, ${reason}`;
  if (kindKey === "REASON_DYNAMIC") return `${where}: declined, reason chosen at run time`;
  const deliver = /^DELIVER_[A-Z]+/.exec(kindKey);
  if (deliver) return `${where}: ${KIND_LABELS[deliver[0]] ?? "delivered an answer"}${/_[A-Z_]+$/.test(kindKey.slice(deliver[0].length)) ? " (" + sentenceCase(kindKey.slice(deliver[0].length + 1).replace(/_/g, " ")) + ")" : ""}`;
  if (KIND_LABELS[kindKey]) return `${where}: ${KIND_LABELS[kindKey]}`;
  return where;
}
