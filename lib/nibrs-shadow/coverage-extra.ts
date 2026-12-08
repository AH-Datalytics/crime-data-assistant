/**
 * Questions about the data's own codes and abilities (2026-12-03, the 34 text ids): lists of NIBRS offense codes, "does NIBRS have race / use of force /
 * marijuana / location codes / age", and short explanations of terms (relationships, "argument", how drug possession is counted). None of them names a
 * place, so none may ask for one. Code lists come from the FBI's own table (offense-table.ts, mirrored from scripts/fixtures/cde/NIBRS_OFFENSE_TYPE.csv).
 */
import { LOCATION_TYPES, RACE_CODES, ETHNICITY_CODES } from "../nibrs-codes";
import { NIBRS_OFFENSE_TABLE, FEDERAL_TRIBAL_ONLY } from "./offense-table";
import { SHR_FIRST_YEAR } from "./shr";

export type CodeFilter = { against?: "Person" | "Property" | "Society"; group?: "A" | "B"; prefix?: string; name?: string };
export type ExtraSpec =
  | { kind: "codes"; filter: CodeFilter }
  | { kind: "capability"; topic: "race" | "force" | "marijuana" | "location" | "urbanrural" | "age"; offense?: [string, string] }
  | { kind: "explain"; topic: "relationships" | "drugpossession" | "violentchange" | "argument" | "dvtimeframe" | "percapitamurder" | "clearancedef" | "trendslibrary" | "monthlymurder" | "shrcontents" | "cybercrime" | "hatezero" | "rtciunit" | "ucrdefs" | "propertyinfo" | "datasource" | "datanotes" | "dataaccuracy" | "monthlydata" | "hierarchy" | "estimates" | "narratives" | "geography" | "placesource"; asks?: { arrests?: boolean; robbery?: boolean; clearance?: boolean }; place?: string; state?: string };
export type ExtraAnswer = { title: string; columns: string[]; rows: string[][]; text: string[] };

const LEAD = /^\s*(?:does|do|can|could|is|are|has|have)\b/i;
const NUMBERISH = /\bhow\s+many\b|\bnumber\s+of\b|\brates?\b|\bpercent\w*\b/i;
const SOURCE = "Source: FBI NIBRS.";

/** The offense name a "code for ..." question asks about, stemmed so "trespassing" finds "Trespass of Real Property". */
function nameTerm(t: string): string | null {
  const m = /\bcode\s+for\s+(.+?)[?.!\s]*$/i.exec(t);
  if (!m) return null;
  let w = m[1].toLowerCase().replace(/\b(?:the|an?|offenses?|crimes?|of)\b/g, " ").replace(/\s+/g, " ").trim();
  if (w.length > 5) w = w.replace(/(?:ing|es|s)$/, "");
  return w || null;
}

export function readExtra(question: string, hasPlace: boolean): ExtraSpec | null {
  const t = question.trim();
  const words = t.split(/\s+/).length;
  // "Does NIBRS data have location codes ... number of robberies by year": the yes/no about the data's fields is answered; the count is not asked for here.
  const locQ = LEAD.test(t) && /\blocation\s+codes\b/i.test(t) && words <= 40 && !/\b(?:19|20)\d{2}\b/.test(t);
  if (locQ) return { kind: "capability", topic: "location", ...(/\brobber/i.test(t) ? { offense: ["robbery", "120"] as [string, string] } : {}) };
  // A yes/no about what the data holds is answered whatever place word the reader found in it ("use of force" after a nationwide question).
  if (LEAD.test(t) && words <= 25 && !/\b(?:19|20)\d{2}\b/.test(t) && /\buse[\s-]of[\s-]force\b/i.test(t)) return { kind: "capability", topic: "force" };
  // Engine 2.0 (QL-ct-6a30f05b05, QL-hist-9745b45647): what one figure counts in Current Trends; whether the FBI's robbery and clearance definitions changed. Read before the "rate" gate below.
  if (words <= 20 && !/\b(?:19|20)\d{2}\b/.test(t) && /\bunit\s+of\s+(?:crime|count\w*|measure\w*)\b/i.test(t)) return { kind: "explain", topic: "rtciunit", asks: { arrests: /\b(?:arrests?|convict\w*)\b/i.test(t) } };
  if (words <= 25 && !/\b(?:19|20)\d{2}\b/.test(t) && /\b(?:change|changed|changes|redefin\w*|history|historic\w*)\b/i.test(t) && /\bdefinitions?\b/i.test(t) && /\brobbery\b|\bclearance\b/i.test(t)) return { kind: "explain", topic: "ucrdefs", asks: { robbery: /\brobbery\b/i.test(t), clearance: /\bclearance\b/i.test(t) } };
  // QL-hist-8b77b9a57e (Coordinator 12-04): what a per capita murder rate is, a definition; read before the "rate" gate.
  if (!hasPlace && /^\s*what\s+is\s+(?:the\s+)?per\s+capita\s+murder\s+rate\s*\??\s*$/i.test(t)) return { kind: "explain", topic: "percapitamurder" };
  // QL-shr-49348383f2: what a clearance rate is, a definition.
  if (!hasPlace && /^\s*what\s+is\s+(?:a\s+|the\s+)?clearance\s+rate\s*\??\s*$/i.test(t)) return { kind: "explain", topic: "clearancedef" };
  // QL-ct-6f9c721a39: what the Current Trends library holds, a data-availability answer.
  if (!hasPlace && words <= 12 && /\btrends\s+data\s+library\b/i.test(t)) return { kind: "explain", topic: "trendslibrary" };
  // QL-hist-b0a2c60dde: monthly murder data back to 2000, a data-availability answer.
  if (!hasPlace && words <= 20 && LEAD.test(t) && /\bmonthly\b/i.test(t) && /\bmurders?\b/i.test(t) && /\b2000\b/.test(t) && /\b2020\b/.test(t)) return { kind: "explain", topic: "monthlymurder" };
  // Jeff 2026-11-29 (hate crime zero reporters = blank): the hate crime file holds incident rows only, so agencies reporting zero cannot be counted. Read before the "how many" gate.
  if (!hasPlace && /\bhow\s+many\s+agen\w*\b[^?]*\b(?:zero|no|0)\s+hate\s+crimes?\b/i.test(t) && words <= 20) return { kind: "explain", topic: "hatezero" };
  // Jeff 2026-12-04: "is the data from new mexico or albuquerque specifically" / "source for City of Miami data": what the figures for a named agency are; the agency's place is in the question.
  const title = (s: string) => s.trim().replace(/\b[a-z]/g, (c) => c.toUpperCase());
  const geo = /\bfrom\s+([a-z][a-z .'-]*?)\s+or\s+([a-z][a-z .'-]*?)\s+specifically\b/i.exec(t);
  if (geo && words <= 20) return { kind: "explain", topic: "geography", place: title(geo[2]), state: title(geo[1]) };
  const src = /\bsource\s+for\s+(?:the\s+)?(?:city\s+of\s+)?([a-z][a-z .'-]*?)\s+data\b/i.exec(t);
  if (src && words <= 10 && !/^(?:this|the|your|that|these|our)$/i.test(src[1].trim())) return { kind: "explain", topic: "placesource", place: title(src[1]) };
  // The method questions name no place whatever word the reader took for one ("does this data use the hierarchy rule").
  if (words <= 20 && !/\b(?:19|20)\d{2}\b/.test(t)) {
    if (/\bhierarchy\s+rule\b/i.test(t)) return { kind: "explain", topic: "hierarchy" };
    if (/\bnational\s+estimates\b/i.test(t) && /\bunweighted\b/i.test(t)) return { kind: "explain", topic: "estimates" };
  }
  // Jeff 2026-12-04 (label-only ids): questions about the data itself get a plain answer, whatever the tab and with no place needed. Read before the "rate" gate.
  if (!hasPlace && words <= 20 && !/\b(?:19|20)\d{2}\b/.test(t)) {
    if (/\bsource\s+(?:for|of)\s+(?:this|the|your)\s+data\b/i.test(t) || /\bwhere\s+can\s+i\s+find\s+more\s+data\b/i.test(t)) return { kind: "explain", topic: "datasource" };
    if (/\bthings\s+(?:i\s+)?should\s+know\s+about\s+(?:this|the)\s+data\b/i.test(t)) return { kind: "explain", topic: "datanotes" };
    if (/\bdata\b[^?]*\bmore\s+accurate\s+over\s+time\b/i.test(t)) return { kind: "explain", topic: "dataaccuracy" };
    if (/^\s*do\s+you\s+have\s+monthly\s+data\s*\??\s*$/i.test(t)) return { kind: "explain", topic: "monthlydata" };
    if (/\bhierarchy\s+rule\b/i.test(t)) return { kind: "explain", topic: "hierarchy" };
    if (/\bnational\s+estimates\b/i.test(t) && /\bunweighted\b/i.test(t)) return { kind: "explain", topic: "estimates" };
    if (/\bnarratives?\b/i.test(t) && /\b(?:dv|ipv|domestic\s+violence|intimate\s+partner)\b/i.test(t)) return { kind: "explain", topic: "narratives" };
  }
  if (hasPlace || NUMBERISH.test(t) &&!/\bhow\s+many\s+years\b/i.test(t)) return null;
  // Offense code lists and lookups.
  const dataAsk = /\b(?:19|20)\d{2}\b|\bzip\b|\binstead\s+of\b|\bby\s+(?:year|age|month|state|agency)\b|\bcontinuously\b|\barrests?\b|\(\s*(?:nibrs\s+)?code\b|\boffenses\s+for\s+these\b/i.test(t);
  if (!dataAsk && /\bcodes?\b/i.test(t) && !/\b(?:location|weapon|race|ethnicity|relationship|property\s+loss|circumstance|bias)\s+codes?\b/i.test(t) && !/\bdoes\b|\bdo\s+you\b/i.test(t)
    && (/\b(?:list|liat|show|what|which|give|different)\b/i.test(t) || /\bcodes?\s+(?:for|starting|in)\b/i.test(t)) && words <= 22) {
    const filter: CodeFilter = {};
    const prefix = /\b(?:start\w*|begin\w*)\s+with\s+(?:the\s+)?(?:digit\s+|number\s+|letter\s+)?([0-9][0-9A-Za-z]*)\b/i.exec(t);
    const group = /\bgroup\s+([ab])\b/i.exec(t);
    const against = /\b(person|property|society)\b/i.exec(t);
    const name = nameTerm(t);
    if (prefix) filter.prefix = prefix[1].toUpperCase();
    else if (group) filter.group = group[1].toUpperCase() as "A" | "B";
    else if (against) filter.against = (against[1][0].toUpperCase() + against[1].slice(1).toLowerCase()) as CodeFilter["against"];
    else if (name) {
      filter.name = name;
      if (!NIBRS_OFFENSE_TABLE.some((r) => r[1].toLowerCase().includes(name))) return null;
    }
    return { kind: "codes", filter };
  }
  const listed = /^\s*(?:list|show)\b[^?]*\b(person|property|society)\s+offenses\b[^?]*\bnibrs\b/i.exec(t);
  if (listed && words <= 22) return { kind: "codes", filter: { against: (listed[1][0].toUpperCase() + listed[1].slice(1).toLowerCase()) as CodeFilter["against"] } };
  if (/\bwhat\s+information\s+about\s+property\s+offenses\s+is\s+in\s+nibrs\b/i.test(t)) return { kind: "explain", topic: "propertyinfo" };
  const about = /\bwhat\s+information\s+about\s+(person|property|society)\s+offenses\s+is\s+in\s+nibrs\b/i.exec(t);
  if (about) return { kind: "codes", filter: { against: (about[1][0].toUpperCase() + about[1].slice(1).toLowerCase()) as CodeFilter["against"] } };
  // What the data holds: a yes or no.
  if (LEAD.test(t) && words <= 25) {
    if (/\bdata\s+by\s+age\b|\bage\s+data\b/i.test(t)) return { kind: "capability", topic: "age" };
    if (!/\b(?:19|20)\d{2}\b/.test(t)) {
      if (/\buse[\s-]of[\s-]force\b/i.test(t)) return { kind: "capability", topic: "force" };
      if (/\blocation\s+(?:codes?|types?)\b/i.test(t)) return { kind: "capability", topic: "location" };
      if (/\burban\b/i.test(t) && /\brural\b/i.test(t)) return { kind: "capability", topic: "urbanrural" };
      if (/\bmarijuana\b|\bcannabis\b/i.test(t) && /\b(?:nibrs|data)\b/i.test(t)) return { kind: "capability", topic: "marijuana" };
      if (/\brace\b|\bracial\b/i.test(t) && /\b(?:nibrs|data)\b/i.test(t)) return { kind: "capability", topic: "race" };
    }
  }
  // Short explanations.
  if (/\bintimate\s+partner\b/i.test(t) && /\bfamily\b/i.test(t) && /\b(?:categor|classif|defin|distinguish|differ)\w*/i.test(t)) return { kind: "explain", topic: "relationships" };
  if (/\bhow\s+(?:did|do)\s+you\s+(?:produce|calculate|compute|count|get|make)\b[^?]*\bdrug\s+possession\b/i.test(t)) return { kind: "explain", topic: "drugpossession" };
  if (/\bchang\w*\b[^?]*\b(?:crimes?|offenses?)\s+count\s+as\s+violent\b/i.test(t)) return { kind: "explain", topic: "violentchange" };
  if (/\bargument\s+means\b|\bwhat\s+does\s+(?:an\s+)?argument\s+mean\b/i.test(t)) return { kind: "explain", topic: "argument" };
  if (/\btime\s*frame\b/i.test(t) && /\bdv\b|\bdomestic\s+violence\b/i.test(t) && /\bdef[ia]n\w*/i.test(t)) return { kind: "explain", topic: "dvtimeframe" };
  if (/^\s*how\s+is\s+(?:dv|domestic\s+violence)\s+defined\s*\??\s*$/i.test(t)) return { kind: "explain", topic: "dvtimeframe" };
  // Task B, 2026-12-03 (QL-shr-07f5724351, QL-ct-33e0948dac): what the Homicide Reports hold; why cybercrime is left out of "crime".
  if (/\bwhat\b[^?]*\binformation\b[^?]*\b(?:supplementary\s+homicide|shr)\b/i.test(t) && words <= 25) return { kind: "explain", topic: "shrcontents" };
  if (/\bwhy\b[^?]*\bcyber\w*\b[^?]*\bnot\s+(?:included|part|counted)\b/i.test(t) && words <= 25) return { kind: "explain", topic: "cybercrime" };
  return null;
}

const offenseName = (r: readonly [string, string, string, string]) => `${r[1]}${r[2] === "Not a Crime" ? " (Not a Crime)" : ""}${FEDERAL_TRIBAL_ONLY.has(r[0]) ? " [federal/tribal only]" : ""}`;
const codeRows = (rows: readonly (readonly [string, string, string, string])[]) =>
  rows.map((r) => [r[0], offenseName(r), r[2] === "Not a Crime" ? "Not a crime" : r[2], r[3] ? `Group ${r[3]}` : "None"]);
const AGAINST_WORD: Record<string, string> = { Person: "Persons", Property: "Property", Society: "Society", "Not a Crime": "" };
const joinCodes = (c: string[]) => (c.length < 3 ? c.join(" and ") : `${c.slice(0, -1).join(", ")} and ${c[c.length - 1]}`);

const lastFullYear = (lastMonth: string) => (/-12$/.test(lastMonth) ? +lastMonth.slice(0, 4) : +lastMonth.slice(0, 4) - 1);

export function answerExtra(spec: ExtraSpec, firstMonth: string, lastMonth: string, monthName: (m: string) => string): ExtraAnswer {
  if (spec.kind === "codes") {
    const f = spec.filter;
    let rows = NIBRS_OFFENSE_TABLE.filter((r) => (f.against ? r[2] === f.against && !(f.against === "Person" && r[0] === "90F") : true) && (f.group ? r[3] === f.group : true) && (f.prefix ? r[0].startsWith(f.prefix) : true) && (f.name ? r[1].toLowerCase().includes(f.name) : true));
    const what = f.prefix ? `NIBRS Offense Codes Starting With ${f.prefix}` : f.group ? `NIBRS Group ${f.group} Offense Codes` : f.against ? `NIBRS Offense Codes for Crimes Against ${f.against}` : f.name ? "NIBRS Offense Code Lookup" : "NIBRS Offense Codes";
    const columns = ["Code", "Offense", "Crime against", "Group"];
    const text = [what];
    if (!rows.length) {
      text.push(`No NIBRS offense code starts with ${f.prefix}.`, SOURCE);
      return { title: what, columns, rows: [], text };
    }
    const lead = f.group === "B" ? "Group B records arrests rather than a full incident report." : f.against ? `The FBI sorts each NIBRS offense as a crime against persons, property or society; these ${rows.length} are against ${f.against.toLowerCase()}.` : `The FBI's NIBRS table lists ${rows.length} offense code${rows.length === 1 ? "" : "s"}${f.prefix ? ` that start with ${f.prefix}` : ""}.`;
    text.push(lead);
    if (rows.length <= 20) text.push(...rows.map((r) => `${r[0]} = ${offenseName(r)}.`));
    if (rows.some((r) => r[3] === "A") && rows.some((r) => r[3] === "B")) text.push("Group A collects incident and arrest information, whereas Group B collects arrest information only.");
    else if (rows.some((r) => r[3] === "B") && f.group !== "B") text.push("Group B records arrests rather than a full incident report.");
    const fed = rows.filter((r) => FEDERAL_TRIBAL_ONLY.has(r[0])).map((r) => r[0]);
    if (fed.length && rows.length <= 10) {
      const nonFed = rows.filter((r) => !FEDERAL_TRIBAL_ONLY.has(r[0]));
      const by = (rs: typeof rows, isFed: boolean) => [...new Set(rs.map((r) => r[2]))].filter((a) => AGAINST_WORD[a]).map((a) => `${joinCodes(rs.filter((r) => r[2] === a).map((r) => r[0]))} ${rs.filter((r) => r[2] === a).length > 1 ? "are" : "is"} ${isFed ? "federal/tribal-only " : ""}Crimes Against ${AGAINST_WORD[a]}`);
      const parts = [...by(rows.filter((r) => FEDERAL_TRIBAL_ONLY.has(r[0])), true), ...by(nonFed, false)];
      text.push(`${parts[0]}${parts.length > 1 ? `, while ${parts.slice(1).join(" and ")}` : ""}.`);
    } else if (fed.length) text.push(`${joinCodes(fed)} are restricted to federal and tribal agency reporting; they are marked [federal/tribal only].`);
    if (rows.some((r) => r[0].startsWith("90"))) text.push("Historical codes 90A Bad Checks, 90E Drunkenness and 90H Peeping Tom were removed effective January 1, 2021.");
    text.push(SOURCE);
    return { title: what, columns, rows: codeRows(rows), text };
  }
  if (spec.kind === "capability") {
    switch (spec.topic) {
      case "race": {
        const races = "White, Black or African American, American Indian or Alaska Native, Asian, Native Hawaiian or Other Pacific Islander, and Unknown", eth = Object.values(ETHNICITY_CODES).join(", ");
        const s = [`Yes. NIBRS records race for individual victims, offenders and arrestees, allowing race-specific breakdowns of reported data.`, `Race categories include ${races}.`, `Hispanic or Latino origin is collected separately as ethnicity (${eth}).`];
        return { title: "Race in NIBRS", columns: ["Race in NIBRS"], rows: s.map((x) => [x]), text: ["Race in NIBRS", ...s, SOURCE] };
      }
      case "force": {
        const s = ["No. NIBRS has no use-of-force data.", "NIBRS offense weapon, injury and justifiable-homicide fields do not constitute comprehensive police use-of-force reporting.", "The FBI collects use of force by officers in a separate program, the National Use-of-Force Data Collection, which this data does not include."];
        return { title: "Use of Force in NIBRS", columns: ["Use of force in NIBRS"], rows: s.map((x) => [x]), text: ["Use of Force in NIBRS", ...s, SOURCE] };
      }
      case "marijuana": {
        const s = ["Yes. NIBRS identifies marijuana as suspected drug type E in Data Element 20.", "The product identifies marijuana violations through 35A, Drug/Narcotic Violations, with suspected drug type E, excluding 35B, Drug Equipment Violations, from the marijuana-specific filter."];
        return { title: "Marijuana in NIBRS", columns: ["Marijuana in NIBRS"], rows: s.map((x) => [x]), text: ["Marijuana in NIBRS", ...s, SOURCE] };
      }
      case "location": {
        const s = ["Yes. The FBI records Location Type in NIBRS Data Element 9 for each offense, with 51 location codes.", "07 means Convenience Store in the FBI location list. NIBRS has no gambling parlor code; 47 means Gambling Facility/Casino/Race Track.", spec.offense ? `A yearly ${spec.offense[0]}-by-location table filters offense ${spec.offense[1]} and groups the reported offenses by year and Location Type.` : "A yearly offense-by-location table filters that offense's code and groups the reported offenses by year and Location Type."];
        return { title: "Location Codes in NIBRS", columns: ["Code", "Location"], rows: Object.entries(LOCATION_TYPES).map(([c, n]) => [c, c === "47" ? "Gambling Facility/Casino/Race Track" : n]), text: ["Location Codes in NIBRS", ...s, SOURCE] };
      }
      case "urbanrural": {
        const s = ["No. NIBRS has no direct urban or rural field for agencies.", "Agency population and geographic classifications can distinguish city-size groups and metropolitan from nonmetropolitan county or state-police groups.", "Those classifications are proxies rather than a direct urban/rural classification of every area an agency covers."];
        return { title: "Urban and Rural Agencies", columns: ["Urban and rural agencies"], rows: s.map((x) => [x]), text: ["Urban and Rural Agencies", ...s, SOURCE] };
      }
      case "age": {
        const s = [`Yes. NIBRS has victim and offender age, ${monthName(firstMonth)} through ${monthName(lastMonth)}. The most recent months may be incomplete.`, `The Homicide Reports (SHR) have victim and offender age for murders, ${SHR_FIRST_YEAR} to the latest year the FBI has released.`];
        return { title: "Age Data", columns: ["Age data"], rows: s.map((x) => [x]), text: ["Age Data", ...s, "Source: FBI NIBRS and SHR."] };
      }
    }
  }
  // explain
  const E = {
    relationships: { title: "Intimate Partner and Family Relationships in NIBRS", s: [
      "NIBRS records the victim's relationship to each offender with a code.",
      "Intimate partners are NIBRS SE spouse, CS common-law spouse, XS ex-spouse, BG boyfriend/girlfriend, HR same-sex partner and XR ex-boyfriend/ex-girlfriend.",
      "Other NIBRS family relationships are PA parent, CH child, SB sibling, GP grandparent, GC grandchild, IL in-law, SP stepparent, SC stepchild, SS stepsibling, FP foster parent, FC foster child and OF other family.",
      "Domestic violence counts both groups. Intimate partner violence counts only the first." ] },
    drugpossession: { title: "How Drug Possession Is Counted", s: [
      "The product's drug-possession statistics combine 35A Drug/Narcotic Violations and 35B Drug Equipment Violations.",
      "The default measure counts reported offenses, rather than arrests or unique people.",
      "This combined category covers drug and drug-equipment violations beyond possession alone, because NIBRS has no field that separates possession from sale or manufacture." ] },
    violentchange: { title: "What Counts as Violent Crime", s: [
      "Crime Index uses one definition for every year of the data. Its violent-crime set of murder, rape, robbery and aggravated assault is narrower than the wider NIBRS Crimes Against Persons set.",
      "The product's NIBRS violent-crime codes are 09A 09B 100 11A 11B 11C 11D 13A 13B 13C 36A 36B 64A 64B. Robbery (120) is not in that set.",
      `The major revised rape definition began in 2013, before the ten-year window ending in ${lastMonth.slice(0, 4)}.`,
      "The 2025.0 manual definitions recode 11B Sodomy and 11C Sexual Assault With An Object into 11A Rape for FBI reporting, and they remain person offenses." ] },
    propertyinfo: { title: "Property Offense Information in NIBRS", s: [
      "NIBRS provides the property-offense classification, incident date, location and related victim, offender and arrest information through its Group A segments.",
      "Its property segment records property-loss type, property description and value, with recovery information when applicable.",
      "Property offenses include robbery, arson, burglary, larceny/theft, motor vehicle theft, counterfeiting/forgery, fraud, embezzlement, extortion, stolen-property offenses, vandalism and bribery." ] },
    argument: { title: "Argument", s: [
      "Argument is value 01 in FBI NIBRS Data Element 31, Aggravated Assault/Homicide Circumstances.",
      "For aggravated assault, it means the agency recorded an argument or dispute as the circumstance surrounding the assault.",
      "The Homicide Reports (SHR) split it into an argument over money or property and other arguments." ] },
    dvtimeframe: { title: "Domestic Violence and Timeframe", s: [
      "Domestic violence here is selected from offenses by the FBI victim-to-offender relationship codes, including intimate partners and other family members.",
      "The product groups NIBRS SE spouse, CS common-law spouse, XS ex-spouse, BG boyfriend/girlfriend, HR same-sex partner and XR ex-boyfriend/ex-girlfriend as intimate partners.",
      "Other NIBRS family relationships are PA parent, CH child, SB sibling, GP grandparent, GC grandchild, IL in-law, SP stepparent, SC stepchild, SS stepsibling, FP foster parent, FC foster child and OF other family.",
      "The relationship-based domestic-violence measure is not restricted to circumstance code 06.",
      `Covered years run from ${firstMonth.slice(0, 4)} through ${lastFullYear(lastMonth)}, the last full year in the data (NIBRS data runs through ${monthName(lastMonth)}, and the most recent months may be incomplete).` ] },
    shrcontents: { title: "What the Homicide Reports Hold", s: [
      "The Supplementary Homicide Reports (SHR) record one murder or nonnegligent manslaughter victim at a time.",
      "For each victim: age, sex, race and ethnicity, and for the offender the same four fields.",
      "They also record the weapon, the relationship of the victim to the offender, the circumstance, and whether there was one victim or several, one offender or several.",
      "Each record has the agency, state, month and year." ] },
    cybercrime: { title: "Cybercrime and Crime Totals", s: [
      "NIBRS and the Historical Library do not collect data on cybercrime." ] },
    hatezero: { title: "Agencies Reporting Zero Hate Crimes", s: [
      "The hate crime file holds one row for each reported hate crime incident, so an agency that reported zero hate crimes has no row and cannot be counted." ] },
    rtciunit: { title: "What a Current Trends Figure Counts", s: [
      "Here the Current Trends figures are counts of crimes reported by participating police agencies, organized by offense category.",
      ...(spec.kind === "explain" && spec.asks?.arrests ? ["They are reported crimes, not arrests or convictions."] : []) ] },
    percapitamurder: { title: "Per Capita Murder Rate", s: [
      "The per capita murder rate is murder victims divided by U.S. resident population, times 100,000.",
      "Murder victims are SHR victims of type A (murder and nonnegligent manslaughter), excluding the 80 and 81 offense codes, across the 50 states and DC, with each repeated line counted once.",
      "U.S. resident population is the sum of the agencies' population.",
      `The latest complete year is ${lastFullYear(lastMonth)}.` ] },
    clearancedef: { title: "Clearance Rate", s: [
      "A clearance rate is the number of offenses cleared divided by the number of offenses actually reported, times 100.",
      "The FBI counts an offense as cleared in one of two ways: by arrest, or by exceptional means.",
      "A clearance is not a conviction.",
      "A clearance rate can exceed 100%, because the clearances counted in a year can be for offenses reported in earlier years." ] },
    trendslibrary: { title: "The Current Trends Data Library", s: [
      "Yes. Current Trends holds crimes reported by participating police agencies, organized by offense category, month by month.",
      "Ask for a crime, a place and a period to see the figures." ] },
    monthlymurder: { title: "Monthly Murder Data", s: [
      "Yes, for murder victims by month. The Supplementary Homicide Reports (SHR) record the agency, state, month and year of each murder or nonnegligent manslaughter victim, so monthly murder counts for 2000 to 2020 can be built from them.",
      `The Historical Library's FBI Crime Index figures are yearly, and the monthly Current Trends and NIBRS data start in ${firstMonth.slice(0, 4)}.` ] },
    datasource: { title: "Where the Data Comes From", s: [
      "The figures come from the FBI's Uniform Crime Reporting Program, which collects the crimes that law enforcement agencies report.",
      "Four sources are used here: Current Trends, the Historical Library, NIBRS, and SHR. Clearances are in the Historical Library and NIBRS.",
      "The FBI publishes the underlying files on its Crime Data Explorer, at cde.ucr.cjis.gov." ] },
    datanotes: { title: "What to Know About This Data", s: [
      "The figures are crimes that agencies reported to the FBI, not every crime that happened.",
      "Agencies report voluntarily, and which agencies reported changes from year to year, so a change in a total can reflect a change in who reported.",
      "The sources define crimes differently: the Historical Library uses the Crime Index offenses, and NIBRS uses a wider set of offenses.",
      "A clearance is not a conviction.",
      `NIBRS figures here run from ${monthName(firstMonth)} through ${monthName(lastMonth)}. The most recent months may be incomplete.` ] },
    dataaccuracy: { title: "Accuracy of Crime Data Over Time", s: [
      "These figures show what agencies reported to the FBI. They do not measure how accurate those reports are.",
      "Reporting has changed over time: the FBI moved from the summary reporting program behind the Historical Library to NIBRS, which records each offense in an incident rather than only the most serious one.",
      "Which agencies report has also changed, so comparisons across years depend on who reported." ] },
    monthlydata: { title: "Monthly Data", s: [
      `Yes. Current Trends and NIBRS figures are monthly, ${monthName(firstMonth)} through ${monthName(lastMonth)}. The most recent months may be incomplete.`,
      "The Historical Library's figures are yearly. Murder victims in SHR carry the month.",
      "Ask for a crime, a place and a period to see the figures." ] },
    hierarchy: { title: "The Hierarchy Rule", s: [
      "NIBRS does not use the hierarchy rule. It counts every offense in an incident.",
      "The Historical Library counted only the most serious offense in an incident under the hierarchy rule, except for arson." ] },
    estimates: { title: "National Estimates and Unweighted Data", s: [
      "The NIBRS figures are unweighted. They are the counts that agencies reported, not national estimates.",
      "They are not adjusted for agencies that did not report." ] },
    geography: { title: "Which Place the Figures Cover", s: [
      `The figures are for ${spec.kind === "explain" ? spec.place : ""}, as reported by its police agency, not for all of ${spec.kind === "explain" ? spec.state : ""}.` ] },
    placesource: { title: "Source of the Figures", s: [
      `The figures for ${spec.kind === "explain" ? spec.place : ""} are FBI data reported by the ${spec.kind === "explain" ? spec.place : ""} Police Department.` ] },
    narratives: { title: "Narratives and Domestic Violence", s: [
      "NIBRS has no narratives. It records coded fields about each incident, not the written report.",
      "Domestic violence and intimate partner violence are identified from the victim-to-offender relationship codes." ] },
    ucrdefs: { title: "FBI Definitions of Robbery and Clearance", s: [
      ...(spec.kind === "explain" && spec.asks?.robbery === false ? [] : ["Robbery is the taking or attempting to take anything of value from the care, custody, or control of a person or persons by force or threat of force or violence and/or by putting the victim in fear."]),
      ...(spec.kind === "explain" && spec.asks?.clearance === false ? [] : ["A clearance rate is a reporting measure: offenses cleared relative to offenses reported. An offense is cleared by arrest or by exceptional means."]) ] },
  }[spec.topic];
  return { title: E.title, columns: [E.title], rows: E.s.map((x) => [x]), text: [E.title, ...E.s, spec.topic === "cybercrime" || spec.topic === "ucrdefs" || spec.topic === "clearancedef" ? "Source: FBI Historical Library." : spec.topic === "shrcontents" || spec.topic === "percapitamurder" || spec.topic === "monthlymurder" ? "Source: FBI SHR." : spec.topic === "rtciunit" || spec.topic === "trendslibrary" ? "Source: Current Trends." : spec.topic === "datasource" || spec.topic === "datanotes" || spec.topic === "dataaccuracy" || spec.topic === "hierarchy" || spec.topic === "estimates" ? "Source: FBI NIBRS and Historical Library user manuals and the UCR Handbook." : spec.topic === "hatezero" ? "Source: FBI Hate Crime Statistics." : SOURCE] };
}
