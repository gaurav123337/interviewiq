import { MAX_PIPELINE_RESUME, PROFILE_FACT_KEYS, type PipelineProfile, type VerifiedFact } from "../../services/applyPipeline";

export type FactKey = typeof PROFILE_FACT_KEYS[number];
export const LABELS: Record<FactKey, string> = {
  name: "Full name", firstName: "First name", lastName: "Last name", email: "Email", phone: "Phone",
  skills: "Verified skills (comma separated)", role: "Current role", locations: "Preferred locations (comma separated)",
  location: "Current location", yearsExperience: "Total years of experience", noticePeriod: "Notice period / availability",
  currentSalary: "Current salary", expectedSalary: "Expected salary", salaryCurrency: "Salary currency (ISO code)",
  workAuthorization: "Legally authorized to work in this country", requiresSponsorship: "Requires sponsorship in this country",
  relocation: "Willing to relocate", linkedin: "LinkedIn URL", portfolio: "Portfolio URL",
};
export const BOOLEAN_KEYS = ["workAuthorization", "requiresSponsorship", "relocation"];
export const NUMBER_KEYS = ["yearsExperience", "currentSalary", "expectedSalary"];
const EXPIRY_LABELS: Record<string, string> = {
  noticePeriod: "Notice period", currentSalary: "Current salary", expectedSalary: "Expected salary",
  salaryCurrency: "Salary currency", workAuthorization: "Work authorization", requiresSponsorship: "Sponsorship",
};
export const EXPIRING_KEYS = Object.keys(EXPIRY_LABELS);
export const COUNTRY_KEYS = EXPIRING_KEYS.filter(key => key !== "noticePeriod");
export const GROUPS = [
  { title: "Contact and work details", keys: ["firstName", "lastName", "phone", "linkedin", "portfolio", "role", "location", "locations", "yearsExperience", "relocation"] },
  { title: "Availability and pay", keys: ["noticePeriod", "currentSalary", "expectedSalary", "salaryCurrency"] },
  { title: "Work authorization and sponsorship", keys: ["workAuthorization", "requiresSponsorship"] },
] as const;
export type Fields = Record<string, string>;
export interface PortalRow { scope: string; account: string; expiry: string; approved: boolean }
export type Confirmation = { facts: Record<string, VerifiedFact>; resumeText: string; resumeApproved: boolean };
export const display = (value: VerifiedFact["value"] | undefined) => value === undefined ? "" : Array.isArray(value) ? value.join(", ") : String(value);
const until = (date: string) => `${date}T23:59:59.000Z`;
const controlChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
export function resumeProblem(text: string) {
  if (text.length > MAX_PIPELINE_RESUME) return "Shorten the exact text to 12,000 characters or fewer. Nothing was truncated.";
  if (!text.trim()) return "Choose a file, import your saved resume, or paste its exact text here.";
  if (controlChars.test(text)) return "Paste plain resume text without control characters.";
}
export function portalExpiryProblem(portal: string, date: string, now = Date.now()) {
  const time = Date.parse(until(date));
  if (!Number.isFinite(time) || time <= now || time - now > 30 * 86400000) return `${portal === "naukri" ? "Naukri" : "Instahyre"} approval: choose a future expiry date within 30 days (end of day UTC).`;
}
export function checkSkill(name: string, years: string): Fields {
  if (!/^[a-z0-9+#. /-]{1,80}$/.test(name.trim().toLowerCase())) return { skillName: "Enter an exact skill name (1–80 letters, numbers, spaces, or + # . / -)." };
  if (!years.trim() || !Number.isFinite(Number(years)) || Number(years) < 0 || Number(years) > 100) return { skillYears: "Enter verified years between 0 and 100." };
  return {};
}
export function reviewProfile(profile: PipelineProfile | null, values: Fields, countries: Fields, expires: Fields,
  resumeText: string, resumeApproved: boolean, portals: Record<string, PortalRow>, originalLists: Record<string, string[]>) {
  const errors: Fields = {}, facts: Record<string, VerifiedFact> = {};
  const now = Date.now(), confirmedAt = new Date(now).toISOString();
  if (values.email?.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(values.email.trim())) errors.email = "Enter your email address, including the domain.";
  const list = (raw: string) => [...new Set(raw.split(",").map(s => s.trim()).filter(Boolean))];
  const problem = resumeProblem(resumeText);
  if (problem && (resumeApproved || resumeText.trim() || resumeText.length > MAX_PIPELINE_RESUME)) errors.resume = problem;
  for (const [key, raw] of Object.entries(values)) {
    if (!raw.trim() || (!PROFILE_FACT_KEYS.some(k => k === key) && !key.startsWith("skillYears:"))) continue;
    let value: VerifiedFact["value"] = raw.trim();
    if (controlChars.test(raw)) errors[key] = "Remove control characters from this field.";
    if (["skills", "locations"].includes(key)) {
      // A saved or imported place like “Portland, OR” is one fact, not two guesses.
      value = originalLists[key] && display(originalLists[key]) === raw ? originalLists[key] : list(raw);
      if (!value.length || value.length > 100 || value.some(s => s.length > 200)) errors[key] = "Enter 1–100 comma-separated items, each at most 200 characters.";
    } else if (BOOLEAN_KEYS.includes(key)) {
      if (raw !== "true" && raw !== "false") errors[key] = "Choose Yes, No, or Unknown.";
      value = raw === "true";
    } else if (NUMBER_KEYS.includes(key) || key.startsWith("skillYears:")) {
      value = Number(raw);
      const years = key === "yearsExperience" || key.startsWith("skillYears:");
      if (!Number.isFinite(value) || value < 0 || (years && value > 100)) errors[key] = years ? "Enter verified years between 0 and 100." : "Enter a nonnegative salary amount.";
    } else if (key === "salaryCurrency") {
      value = value.toUpperCase();
      if (!/^[A-Z]{3}$/.test(value)) errors[key] = "Enter the three-letter currency code, such as USD.";
    } else if (["linkedin", "portfolio"].includes(key)) {
      try {
        const url = new URL(value);
        if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) errors[key] = "Use an http or https URL without login details.";
      } catch { errors[key] = "Enter a full URL, including https:// or http://."; }
    }
    if (["currentSalary", "expectedSalary"].includes(key) && !values.salaryCurrency?.trim()) errors.salaryCurrency = "Enter the three-letter currency code for this salary.";
    const scope = { ...profile?.facts[key]?.scope };
    if (COUNTRY_KEYS.includes(key)) {
      const country = countries[key]?.trim().toUpperCase();
      if (country) scope.country = country; else delete scope.country;
      if ((country || key !== "salaryCurrency") && !/^[A-Z]{2}$/.test(country ?? "")) errors[`${key}-country`] = "Enter the two-letter country code this answer applies to.";
    }
    const savedExpiry = profile?.facts[key]?.validUntil;
    let validUntil = savedExpiry;
    if (EXPIRING_KEYS.includes(key) && expires[key] !== savedExpiry?.slice(0, 10)) validUntil = expires[key] ? until(expires[key]) : undefined;
    if (EXPIRING_KEYS.includes(key) && validUntil && !(Date.parse(validUntil) > now)) errors[`${key}-expiry`] = `${EXPIRY_LABELS[key]}: choose a future expiry date, or clear the date.`;
    if (!EXPIRING_KEYS.includes(key) && validUntil && !(Date.parse(validUntil) > now)) errors[key] = "This saved fact has expired. Clear it rather than confirming an expired answer.";
    facts[key] = { value, source: "user", confirmedAt, ...(Object.keys(scope).length ? { scope } : {}), ...(validUntil ? { validUntil } : {}) };
  }
  for (const [portal, row] of Object.entries(portals)) {
    if (!row.approved) continue;
    const problem = portalExpiryProblem(portal, row.expiry, now);
    if (problem) errors[`${portal}-expiry`] = problem;
    if (!row.account.trim()) errors[`${portal}-account`] = "Enter the account identity you checked on the portal.";
    const meta = { source: "user" as const, confirmedAt, scope: { portal: row.scope }, validUntil: until(row.expiry) };
    facts[`portalProfileApproved:${portal}`] = { ...meta, value: true };
    facts[`portalAccountIdentity:${portal}`] = { ...meta, value: row.account.trim() };
    facts[`portalResumeText:${portal}`] = { ...meta, value: resumeText };
  }
  if (!Object.keys(facts).length) errors.name = "Enter at least one fact you can verify, such as your name.";
  return { errors, input: { facts, resumeText, resumeApproved } };
}
