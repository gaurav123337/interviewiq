/* Résumé-context draft suggestions for the verified application profile.
   Reads the exact résumé text the user is about to confirm and proposes a few
   clearly-labelled suggestions with the line they came from. Nothing here is
   confirmed: the user chooses each suggestion explicitly, and legal answers,
   work authorization and sponsorship are never inferred. */

import { extractSkillNames } from "../../services/resume";

export type DraftField = "skills" | "yearsExperience" | "role";

export interface ContextSuggestion {
  field: DraftField;
  label: string;
  value: string;
  /** Short quote from the résumé that supports the suggestion. */
  evidence: string;
}

const MAX_EVIDENCE = 120;

function lines(text: string): string[] {
  return text.split(/\r?\n/).map(line => line.replace(/\s+/g, " ").trim()).filter(line => line.length > 0);
}

function shorten(value: string): string {
  return value.length <= MAX_EVIDENCE ? value : `${value.slice(0, MAX_EVIDENCE - 1).trimEnd()}…`;
}

/** Explicit total-experience statements only, e.g. "8 years of experience",
 *  "6+ yrs in software". A per-skill or per-employer span is not a total. */
const TOTAL_YEARS = /\b(\d{1,2})\s*\+?\s*(?:years|yrs)\b/i;
const TOTAL_YEARS_CONTEXT = /\b(?:total|overall|professional|industry|work|software|it)\s+(?:experience|exp)\b|\bexperience\s*[:\-]/i;

export function suggestionLines(resumeText: string): ContextSuggestion[] {
  if (!resumeText || !resumeText.trim()) return [];
  const rows = lines(resumeText);
  const out: ContextSuggestion[] = [];

  const skills = extractSkillNames(resumeText).slice(0, 8);
  if (skills.length) {
    const first = rows.find(line => skills.some(skill => line.toLowerCase().includes(skill.toLowerCase().split(/[^a-z0-9+#]+/)[0]))) ?? rows[0];
    out.push({ field: "skills", label: "Skills mentioned in your résumé", value: skills.join(", "), evidence: shorten(first) });
  }

  for (const row of rows) {
    const years = TOTAL_YEARS.exec(row);
    if (years && TOTAL_YEARS_CONTEXT.test(row)) {
      out.push({ field: "yearsExperience", label: "Total experience stated in your résumé", value: String(Number(years[1])), evidence: shorten(row) });
      break;
    }
  }

  const roleLine = rows.find(row => row.length <= 80 && /\b(?:engineer|developer|analyst|manager|designer|architect|scientist|consultant|lead|intern)\b/i.test(row) && !/@|https?:|www\./i.test(row));
  if (roleLine) out.push({ field: "role", label: "Current role from your résumé heading", value: roleLine, evidence: shorten(roleLine) });

  return out;
}

/** Applies one chosen suggestion to the current form values. Skills merge with
 *  what is already typed; other fields fill only the given value. */
export function applySuggestion(field: DraftField, value: string, current: { skills: string; yearsExperience: string; role: string }): Partial<typeof current> {
  if (field === "skills") {
    const merged = [...new Set([...current.skills.split(/[,;]/).map(s => s.trim()).filter(Boolean), ...value.split(/,\s*/).map(s => s.trim()).filter(Boolean)])];
    return { skills: merged.join(", ") };
  }
  if (field === "yearsExperience") return { yearsExperience: value };
  if (field === "role") return { role: value };
  return {};
}
