/* Résumé-context draft suggestions — pure extraction with quoted evidence and
   explicit, non-automatic application. */

import { describe, expect, it } from "vitest";
import { applySuggestion, suggestionLines } from "../components/jobs/profileSuggestions";

const resume = [
  "Senior Frontend Engineer",
  "8 years of professional experience in software.",
  "Built React and TypeScript applications with Node.js.",
  "Worked with AWS and Docker."
].join("\n");

describe("suggestionLines", () => {
  it("returns skills, total experience and role with short quoted evidence", () => {
    const rows = suggestionLines(resume);
    const byField = Object.fromEntries(rows.map(row => [row.field, row]));
    expect(byField.skills.value).toMatch(/React/i);
    expect(byField.skills.value).toMatch(/TypeScript/i);
    expect(byField.skills.evidence.length).toBeLessThanOrEqual(120);
    expect(byField.yearsExperience.value).toBe("8");
    expect(byField.yearsExperience.evidence).toContain("8 years");
    expect(byField.role.value).toBe("Senior Frontend Engineer");
  });

  it("never infers legal answers, sponsorship or per-skill years", () => {
    const rows = suggestionLines("Work authorization: US citizen\nReact: 5 years\nExpected salary: 100000\nRequires sponsorship: no");
    expect(rows.map(row => row.field)).not.toContain("workAuthorization");
    expect(rows.map(row => row.field)).not.toContain("requiresSponsorship");
    expect(rows.find(row => row.field === "yearsExperience")).toBeUndefined();
  });

  it("returns nothing for an empty résumé", () => {
    expect(suggestionLines("")).toEqual([]);
    expect(suggestionLines("   \n  ")).toEqual([]);
  });

  it("shortens very long evidence lines", () => {
    const rows = suggestionLines(`${"x".repeat(200)} React`);
    expect(rows[0]?.evidence.length).toBeLessThanOrEqual(120);
  });
});

describe("applySuggestion", () => {
  it("merges skills with existing values without duplicates", () => {
    expect(applySuggestion("skills", "React, TypeScript", { skills: "React, Go", yearsExperience: "", role: "" }))
      .toEqual({ skills: "React, Go, TypeScript" });
  });

  it("fills total years and role directly", () => {
    expect(applySuggestion("yearsExperience", "8", { skills: "", yearsExperience: "", role: "" })).toEqual({ yearsExperience: "8" });
    expect(applySuggestion("role", "Senior Frontend Engineer", { skills: "", yearsExperience: "", role: "" })).toEqual({ role: "Senior Frontend Engineer" });
  });
});
