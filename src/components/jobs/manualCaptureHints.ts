/* Local-only hints for private manual captures. Naukri and LinkedIn posting
   links often carry the title, employer and city in the URL slug; we read them
   purely to pre-fill editable fields on this device. Nothing is fetched, no
   date/country/requirement is invented, and ambiguity leaves the field blank
   or the whole slug in the title so the user can split it themselves. */

import { parseManualCaptureUrl, type ManualCapturePortal } from "../../../supabase/functions/_shared/manualCaptureUrl";

export interface ManualCaptureHints {
  title: string;
  employer: string;
  location: string;
  /** e.g. "12 to 16 years" — offered as optional text, never a requirement. */
  experience: string;
}

export const EMPTY_HINTS: ManualCaptureHints = { title: "", employer: "", location: "", experience: "" };

const ROLE_WORDS = new Set([
  "engineer", "developer", "programmer", "analyst", "manager", "lead", "senior", "junior", "technical", "tech",
  "software", "frontend", "front", "backend", "back", "fullstack", "full", "stack", "react", "reactjs", "angular",
  "vue", "node", "nodejs", "next", "nextjs", "python", "java", "javascript", "typescript", "js", "ts", "php", "sql",
  "devops", "sre", "cloud", "aws", "azure", "gcp", "security", "mobile", "android", "ios", "swift", "kotlin",
  "flutter", "designer", "design", "architect", "consultant", "specialist", "associate", "intern", "internship",
  "scientist", "researcher", "writer", "editor", "strategist", "representative", "executive", "officer", "coordinator",
  "administrator", "admin", "director", "head", "principal", "staff", "product", "project", "program", "programme",
  "marketing", "sales", "operations", "finance", "accountant", "recruiter", "hr", "human", "resources", "business",
  "growth", "content", "ui", "ux", "qa", "sdet", "test", "tester", "tester", "automation", "data", "machine",
  "learning", "ml", "ai", "database", "dba", "network", "systems", "system", "web", "site", "reliability", "support",
  "customer", "implementation", "solution", "solutions", "integration", "platform", "infrastructure", "services",
  "service", "application", "applications", "functional", "digital", "ecommerce", "dev", "development", "testing",
  "dotnet", "golang", "ruby", "rails", "rust", "deltanet"
]);

const SPECIAL_CASE: Record<string, string> = {
  js: "JS", ts: "TS", qa: "QA", ui: "UI", ux: "UX", sql: "SQL", api: "API", aws: "AWS", css: "CSS", html: "HTML",
  ai: "AI", ml: "ML", hr: "HR", ios: "iOS", php: "PHP", sdet: "SDET", dba: "DBA", sre: "SRE", gcp: "GCP",
  devops: "DevOps", reactjs: "ReactJS", nextjs: "NextJS", nodejs: "NodeJS", golang: "Golang", dotnet: ".NET",
  "c#": "C#", "c++": "C++"
};

const CITIES: Record<string, string> = {
  bengaluru: "Bengaluru", bangalore: "Bangalore", "new delhi": "New Delhi", delhi: "Delhi", pune: "Pune",
  mumbai: "Mumbai", hyderabad: "Hyderabad", chennai: "Chennai", kolkata: "Kolkata", gurgaon: "Gurgaon",
  gurugram: "Gurugram", noida: "Noida", ahmedabad: "Ahmedabad", jaipur: "Jaipur", chandigarh: "Chandigarh",
  coimbatore: "Coimbatore", kochi: "Kochi", indore: "Indore", lucknow: "Lucknow", nagpur: "Nagpur",
  surat: "Surat", vadodara: "Vadodara", thane: "Thane", "navi mumbai": "Navi Mumbai", visakhapatnam: "Visakhapatnam",
  bhubaneswar: "Bhubaneswar", mysore: "Mysore", mysuru: "Mysuru", dehradun: "Dehradun", "salt lake city": "Salt Lake City",
  london: "London", "new york": "New York", "san francisco": "San Francisco", "san jose": "San Jose", seattle: "Seattle",
  austin: "Austin", boston: "Boston", chicago: "Chicago", toronto: "Toronto", vancouver: "Vancouver", berlin: "Berlin",
  amsterdam: "Amsterdam", dublin: "Dublin", singapore: "Singapore", dubai: "Dubai", sydney: "Sydney", melbourne: "Melbourne"
};

function titleWord(word: string): string {
  const lower = word.toLowerCase();
  if (SPECIAL_CASE[lower]) return SPECIAL_CASE[lower];
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function words(value: string): string[] {
  return value.split("-").filter(Boolean);
}

function titleize(tokens: string[]): string {
  return tokens.map(titleWord).join(" ");
}

function stripId(slug: string): string {
  return slug.replace(/-?[0-9]{6,}$/, "");
}

/** Removes a trailing "<n> to <m> years" / "<n> years" range, leaving the
 *  rest of the slug untouched. Returns the experience text separately. */
function splitExperience(slug: string): { rest: string; experience: string } {
  const range = /-([0-9]{1,2})-to-([0-9]{1,2})-years?$/i.exec(slug);
  if (range) {
    return { rest: slug.slice(0, range.index), experience: `${range[1]} to ${range[2]} years` };
  }
  const single = /-([0-9]{1,2})-years?$/i.exec(slug);
  if (single) return { rest: slug.slice(0, single.index), experience: `${single[1]} years` };
  return { rest: slug, experience: "" };
}

/** Matches the longest known city at the end of the token list. */
function splitCity(tokens: string[]): { rest: string[]; city: string } {
  for (const size of [3, 2, 1]) {
    if (tokens.length <= size) continue;
    const candidate = tokens.slice(-size).join(" ").toLowerCase();
    const city = CITIES[candidate];
    if (city) return { rest: tokens.slice(0, -size), city };
  }
  return { rest: tokens, city: "" };
}

/** Splits a slug into title and employer using the known role vocabulary.
 *  Only a title-like prefix followed by a leftover employer is split; an
 *  unrecognised slug stays in the title field for the user to correct. */
function splitTitleEmployer(tokens: string[]): { title: string; employer: string } {
  const at = tokens.findIndex((token, index) => index > 0 && token.toLowerCase() === "at");
  if (at > 0 && at < tokens.length - 1) {
    return { title: titleize(tokens.slice(0, at)), employer: titleize(tokens.slice(at + 1)) };
  }
  let prefix = 0;
  while (prefix < tokens.length && ROLE_WORDS.has(tokens[prefix].toLowerCase())) prefix++;
  if (prefix === 0 || prefix === tokens.length) return { title: titleize(tokens), employer: "" };
  return { title: titleize(tokens.slice(0, prefix)), employer: titleize(tokens.slice(prefix)) };
}

function naukriHints(rawUrl: string): { slug: string; portal: ManualCapturePortal } | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  const match = /^\/job-listings-([a-z0-9][a-z0-9-]*-[0-9]{8,20})\/?$/i.exec(url.pathname);
  if (!match) return null;
  return { slug: match[1], portal: "naukri" };
}

function linkedinHints(rawUrl: string): string | null {
  let url: URL;
  try { url = new URL(rawUrl); } catch { return null; }
  const match = /^\/jobs\/view\/(?:[a-z0-9][a-z0-9-]*-)?([0-9]{1,20})\/?$/i.exec(url.pathname);
  if (!match) return null;
  const path = url.pathname.replace(/\/$/, "");
  const segment = path.slice("/jobs/view/".length);
  const slug = segment.replace(/-?[0-9]{1,20}$/, "");
  return slug || null;
}

export function suggestManualCaptureFields(rawUrl: string): ManualCaptureHints {
  if (!rawUrl.trim()) return { ...EMPTY_HINTS };
  const target = parseManualCaptureUrl(rawUrl);
  if (!target) return { ...EMPTY_HINTS };
  if (target.portal === "naukri") {
    const parsed = naukriHints(rawUrl);
    if (!parsed) return { ...EMPTY_HINTS };
    // Naukri puts the numeric ID last, after the experience segment.
    const withoutId = stripId(parsed.slug);
    const { rest: slugRest, experience } = splitExperience(withoutId);
    const { rest: withoutCity, city } = splitCity(words(slugRest));
    const { title, employer } = splitTitleEmployer(withoutCity);
    return { title, employer, location: city, experience };
  }
  const slug = linkedinHints(rawUrl);
  if (!slug) return { ...EMPTY_HINTS };
  const withExperience = splitExperience(slug);
  const { rest: themeless, experience } = withExperience;
  const { rest: withoutCity, city } = splitCity(words(themeless));
  const { title, employer } = splitTitleEmployer(withoutCity);
  return { title, employer, location: city, experience };
}
