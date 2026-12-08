export const UCR_CODES: Record<string, string> = {
  "09A": "Murder/Nonnegligent Manslaughter",
  "09B": "Negligent Manslaughter",
  "09C": "Justifiable Homicide",
  "100": "Kidnapping/Abduction",
  "11A": "Forcible Rape",
  "11B": "Forcible Sodomy",
  "11C": "Sexual Assault With Object",
  "11D": "Forcible Fondling",
  "120": "Robbery",
  "13A": "Aggravated Assault",
  "13B": "Simple Assault",
  "13C": "Intimidation",
  "200": "Arson",
  "220": "Burglary/Breaking & Entering",
  "23A": "Pocket-picking",
  "23B": "Purse-snatching",
  "23C": "Shoplifting",
  "23D": "Theft From Building",
  "23E": "Theft From Coin-Operated Machine",
  "23F": "Theft From Motor Vehicle",
  "23G": "Theft of Motor Vehicle Parts",
  "23H": "All Other Larceny",
  "240": "Motor Vehicle Theft",
  "250": "Counterfeiting/Forgery",
  "26A": "False Pretenses/Swindle",
  "26B": "Credit Card/ATM Fraud",
  "26C": "Impersonation",
  "26D": "Welfare Fraud",
  "26E": "Wire Fraud",
  "26F": "Identity Theft",
  "26G": "Hacking/Computer Invasion",
  "270": "Embezzlement",
  "280": "Stolen Property Offenses",
  "290": "Destruction/Damage/Vandalism",
  "35A": "Drug/Narcotic Violations",
  "35B": "Drug Equipment Violations",
  "36A": "Incest",
  "36B": "Statutory Rape",
  "370": "Pornography/Obscene Material",
  "39A": "Betting/Wagering",
  "39B": "Operating/Promoting Gambling",
  "39C": "Gambling Equipment Violations",
  "39D": "Sports Tampering",
  "40A": "Prostitution",
  "40B": "Assisting/Promoting Prostitution",
  "40C": "Purchasing Prostitution",
  "510": "Bribery",
  "520": "Weapon Law Violations",
  "720": "Animal Cruelty",
  "90A": "Bad Checks",
  "90B": "Curfew/Loitering/Vagrancy",
  "90C": "Disorderly Conduct",
  "90D": "Driving Under the Influence",
  "90E": "Drunkenness",
  "90F": "Family Offenses, Nonviolent",
  "90G": "Liquor Law Violations",
  "90H": "Peeping Tom",
  "90I": "Runaway",
  "90J": "Trespass of Real Property",
  "90Z": "All Other Offenses",
  // Completed from the FBI CDE codebook (scripts/fixtures/cde/).
  "210": "Extortion/Blackmail",
  "64A": "Human Trafficking, Commercial Sex Acts",
  "64B": "Human Trafficking, Involuntary Servitude",
  "58B": "Export Violations",
  "58A": "Import Violations",
  "61A": "Federal Liquor Offenses",
  "61B": "Federal Tobacco Offenses",
  "49C": "Flight to Avoid Deportation",
  "26H": "Money Laundering",
  "49B": "Flight to Avoid Prosecution",
  "49A": "Harboring Escapee/Concealing from Arrest",
  "30A": "Illegal Entry into the United States",
  "30B": "False Citizenship",
  "30C": "Smuggling Aliens",
  "30D": "Re-entry after Deportation",
  "90K": "Failure to Appear",
  "90L": "Federal Resource Violations",
  "90M": "Perjury",
};

export const NIBRS_UCR_VIOLENT_CODES = ["09A", "11A", "11B", "11C", "120", "13A"] as const;
export const NIBRS_UCR_PROPERTY_CODES = [
  "200",
  "220",
  "23A",
  "23B",
  "23C",
  "23D",
  "23E",
  "23F",
  "23G",
  "23H",
  "240",
] as const;

export const NIBRS_UCR_VIOLENT_LABEL =
  "murder/nonnegligent manslaughter, rape, robbery, and aggravated assault";
export const NIBRS_UCR_PROPERTY_LABEL =
  "arson, burglary, larceny/theft, and motor vehicle theft";

export function formatNibrsCodeList(codes: readonly string[]): string {
  return codes.map((code) => `'${code}'`).join(",");
}

export const LOCATION_TYPES: Record<string, string> = {
  "01": "Air/Bus/Train Terminal",
  "02": "Bank/Savings and Loan",
  "03": "Bar/Nightclub",
  "04": "Church/Synagogue/Temple",
  "05": "Commercial/Office Building",
  "06": "Construction Site",
  "07": "Convenience Store",
  "08": "Department/Discount Store",
  "09": "Drug Store/Doctor/Hospital",
  "10": "Field/Woods",
  "11": "Government/Public Building",
  "12": "Grocery/Supermarket",
  "13": "Highway/Road/Alley/Street",
  "14": "Hotel/Motel",
  "15": "Jail/Prison/Corrections",
  "16": "Lake/Waterway/Beach",
  "17": "Liquor Store",
  "18": "Parking Lot/Garage",
  "19": "Rental Storage",
  "20": "Residence/Home",
  "21": "Restaurant",
  "22": "School/College",
  "23": "Service/Gas Station",
  "24": "Specialty Store",
  "25": "Other/Unknown",
  "37": "Abandoned/Condemned Structure",
  "38": "Amusement Park",
  "39": "Arena/Stadium/Fairgrounds",
  "40": "ATM Separate from Bank",
  "41": "Auto Dealership",
  "42": "Camp/Campground",
  "44": "Daycare Facility",
  "45": "Dock/Wharf/Terminal",
  "46": "Farm Facility",
  "47": "Gambling Facility/Casino",
  "48": "Industrial Site",
  "49": "Military Installation",
  "50": "Park/Playground",
  "51": "Rest Area",
  "52": "School — College/University",
  "53": "School — Elementary/Secondary",
  "54": "Shelter/Mission/Homeless",
  "55": "Shopping Mall",
  "56": "Tribal Lands",
  "57": "Community Center",
  "58": "Cyberspace",
};

/**
 * Stage 3b, owner decision (Jeff, 2026-10-11; plan r1.3): "commercial" on NIBRS means robberies (or any offense) at
 * BUSINESS location types -- retail, banking, hospitality, offices and gambling. Venues, terminals, parking and industrial
 * sites are not included. Every answer that applies it names these types.
 */
export const COMMERCIAL_LOCATION_CODES = ["02", "03", "05", "07", "08", "09", "12", "14", "17", "19", "21", "23", "24", "40", "41", "47", "55"];
export const COMMERCIAL_LOCATION_NAMES = COMMERCIAL_LOCATION_CODES.map((c) => LOCATION_TYPES[c]);
/** P36 (Jeff 2026-12-06): "someone they knew" is every victim-offender relationship except stranger (ST), unknown (RU) and victim was offender (VO); a victim with no relationship row stays out. */
export const KNOWN_RELATIONSHIP_CODES = ["AQ", "BE", "BG", "CF", "CH", "CO", "CS", "EE", "ER", "FC", "FP", "FR", "GC", "GP", "HR", "IL", "NE", "OF", "OK", "PA", "SB", "SC", "SE", "SP", "SS", "XR", "XS"];

export const PROPERTY_LOSS_TYPES: Record<string, string> = {
  "1": "None",
  "2": "Burned",
  "3": "Counterfeited/Forged",
  "4": "Destroyed/Damaged/Vandalized",
  "5": "Recovered",
  "6": "Seized",
  "7": "Stolen",
  "8": "Unknown",
};

export const VICTIM_TYPES: Record<string, string> = {
  B: "Business",
  F: "Financial Institution",
  G: "Government",
  I: "Individual",
  L: "Law Enforcement Officer",
  O: "Other",
  R: "Religious Organization",
  S: "Society/Public",
  U: "Unknown",
};

export const WEAPON_TYPES: Record<string, string> = {
  "11": "Firearm (type not stated)",
  "12": "Handgun",
  "13": "Rifle",
  "14": "Shotgun",
  "15": "Other Firearm",
  "20": "Knife/Cutting Instrument",
  "30": "Blunt Object",
  "35": "Motor Vehicle",
  "40": "Personal Weapons",
  "50": "Poison",
  "60": "Explosives",
  "65": "Fire/Incendiary Device",
  "70": "Drugs/Narcotics",
  "85": "Asphyxiation",
  "90": "Other",
  "95": "Unknown",
  "99": "None",
  // Completed from the FBI CDE codebook (scripts/fixtures/cde/).
  "11A": "Firearm (Automatic)",
  "12A": "Handgun (Automatic)",
  "13A": "Rifle (Automatic)",
  "14A": "Shotgun (Automatic)",
  "15A": "Other Firearm (Automatic)",
  "01": "Unarmed",
  "16": "Lethal Cutting Instrument",
  "17": "Club/Blackjack/Brass Knuckles",
  "55": "Pushed or Thrown Out Window",
  "75": "Drowning",
  "80": "Strangulation - Include Hanging",
};

/** Armed (Jeff 2026-11-24): every weapon code except unarmed (01), personal weapons (40), unknown (95) and none (99); other weapon (90) counts. */
export const ARMED_WEAPON_CODES = ["11", "11A", "12", "12A", "13", "13A", "14", "14A", "15", "15A", "16", "17", "20", "30", "35", "50", "55", "60", "65", "70", "75", "80", "85", "90"];

export const RACE_CODES: Record<string, string> = {
  W: "White",
  B: "Black",
  I: "American Indian/Alaska Native",
  A: "Asian",
  P: "Native Hawaiian/Pacific Islander",
  U: "Unknown",
  // Completed from the FBI CDE codebook (scripts/fixtures/cde/).
  M: "Multiple",
};

export const ETHNICITY_CODES: Record<string, string> = {
  H: "Hispanic or Latino",
  N: "Not Hispanic or Latino",
  U: "Unknown",
  // Completed from the FBI CDE codebook (scripts/fixtures/cde/).
  M: "Multiple",
};
