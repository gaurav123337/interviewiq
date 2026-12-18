/* Resolve a posting country only from Greenhouse's own board data.
   A city is never converted by a gazetteer: the posting location must match
   exactly one board office, and that office must attest a country directly or
   through its verified parent chain. Missing, ambiguous or contradictory
   evidence stays unknown rather than guessing. */

const ISO_REGIONS = `AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE VG VI VN VU WF WS YE YT ZA ZM ZW`.split(" ");
const REGION_CODES = new Set(ISO_REGIONS);

/* Common variants that are not the exact English display name. */
const ALIASES: Record<string, string> = {
  "uk": "GB", "u k": "GB", "great britain": "GB", "britain": "GB",
  "usa": "US", "u s a": "US", "u s": "US", "us": "US", "united states of america": "US",
  "uae": "AE", "u a e": "AE",
  "south korea": "KR", "korea south": "KR", "north korea": "KP",
  "russia": "RU", "vietnam": "VN", "czech republic": "CZ",
  "turkey": "TR", "turkiye": "TR", "ivory coast": "CI", "cote d ivoire": "CI",
  "burma": "MM", "swaziland": "SZ", "macedonia": "MK",
  "cape verde": "CV", "cabo verde": "CV", "hong kong": "HK",
  "macau": "MO", "macao": "MO", "taiwan": "TW", "palestine": "PS",
  "vatican city": "VA", "u s virgin islands": "VI",
  "bolivia": "BO", "venezuela": "VE", "tanzania": "TZ", "moldova": "MD",
  "laos": "LA", "brunei": "BN", "syria": "SY", "iran": "IR",
};

function normalize(value: string): string {
  return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, " ").trim();
}

const COUNTRY_BY_NAME = new Map<string, string>();
try {
  const names = new Intl.DisplayNames(["en"], { type: "region" });
  for (const code of ISO_REGIONS) {
    const name = names.of(code);
    if (name && normalize(name) !== "unknown region") COUNTRY_BY_NAME.set(normalize(name), code);
  }
} catch { /* fall through to the explicit aliases below */ }
for (const [name, code] of Object.entries(ALIASES)) COUNTRY_BY_NAME.set(normalize(name), code);

/** Returns an ISO 3166-1 alpha-2 code only for a recognized country name/code.
 *  Georgia is also a common subnational name, so a bare office label needs an
 *  explicit provider country field before it can pass a country filter. */
export function greenhouseCountry(value: unknown, allowAmbiguous = false): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 100) return null;
  const code = trimmed.toUpperCase();
  if (REGION_CODES.has(code)) return code;
  const normalized = normalize(trimmed);
  if (!allowAmbiguous && normalized === "georgia") return null;
  return COUNTRY_BY_NAME.get(normalized) ?? null;
}

export interface GreenhouseOffice {
  id: number; name: string; locationName: string | null; parentId: number | null; childIds: number[];
}

function positiveId(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function parseGreenhouseOffice(value: unknown): GreenhouseOffice | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = positiveId(raw.id);
  const name = typeof raw.name === "string" ? raw.name.trim() : "";
  if (id === null || !name || name.length > 200) return null;
  const location = raw.location && typeof raw.location === "object" && !Array.isArray(raw.location)
    ? (raw.location as Record<string, unknown>).name : null;
  const parentId = raw.parent_id === null || raw.parent_id === undefined ? null : positiveId(raw.parent_id);
  const childIds = Array.isArray(raw.child_ids)
    ? raw.child_ids.slice(0, 500).map(positiveId).filter((child): child is number => child !== null) : [];
  return {
    id, name,
    locationName: typeof location === "string" && location.trim() ? location.trim().slice(0, 200) : null,
    parentId, childIds,
  };
}

/**
 * Resolve only when the posting location names exactly one office and every
 * parent step is both fetched from the fixed board API and attested by the
 * parent's child_ids. A failed or ambiguous step returns null.
 */
export async function resolveGreenhouseCountry(
  locationName: string,
  rawOffices: unknown,
  readOffice: (officeId: number) => Promise<unknown>,
): Promise<string | null> {
  const location = normalize(locationName);
  if (!location) return null;
  if (!Array.isArray(rawOffices)) return null;
  const offices = rawOffices.slice(0, 200).map(parseGreenhouseOffice)
    .filter((office): office is GreenhouseOffice => office !== null);
  const matches = offices.filter(office => normalize(office.name) === location);
  if (matches.length !== 1) return null;
  let office = matches[0];
  const direct = greenhouseCountry(office.locationName) ?? greenhouseCountry(office.name);
  if (direct) return direct;
  for (let depth = 0; depth < 3 && office.parentId !== null; depth++) {
    let raw: unknown;
    try { raw = await readOffice(office.parentId); } catch { return null; }
    const parent = parseGreenhouseOffice(raw);
    if (!parent || parent.id !== office.parentId || !parent.childIds.includes(office.id)) return null;
    const country = greenhouseCountry(parent.locationName) ?? greenhouseCountry(parent.name);
    if (country) return country;
    office = parent;
  }
  return null;
}
