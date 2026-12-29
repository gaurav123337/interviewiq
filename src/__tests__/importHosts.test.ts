/* Supported import host policy — shared by the import-job edge function and
   the browser import service. Pure checks, exercised in the vitest suite. */

import { describe, expect, it } from "vitest";
import { EXACT_REVIEW_HOSTS, isGatedPortalHost, isGenericImportDestination, isSupportedImportHost, isSupportedImportUrl } from "../../supabase/functions/_shared/importHosts";

describe("supported import hosts", () => {
  it("accepts public ATS and curated board hosts", () => {
    for (const host of [
      "boards.greenhouse.io", "job-boards.greenhouse.io", "www.jobs.lever.co", "jobs.eu.lever.co",
      "jobs.ashbyhq.com", "remoteok.com", "weworkremotely.com", "himalayas.app", "workatastartup.com"
    ]) expect(isSupportedImportHost(host)).toBe(true);
  });

  it("accepts Workday employer tenant hosts only in the wd<n> pattern", () => {
    expect(isSupportedImportHost("company.wd1.myworkdayjobs.com")).toBe(true);
    expect(isSupportedImportHost("my-company.wd103.myworkdayjobs.com")).toBe(true);
    expect(isSupportedImportHost("wd1.myworkdayjobs.com")).toBe(false);
    expect(isSupportedImportHost("company.wd1.myworkdayjobs.com.evil.example")).toBe(false);
    expect(isSupportedImportHost("company.notwd1.myworkdayjobs.com")).toBe(false);
  });

  it("rejects arbitrary sites, localhost, IP literals and lookalike suffixes", () => {
    for (const host of [
      "", "localhost", "127.0.0.1", "192.168.1.5", "acme.com", "careers.employer.com",
      "boards.greenhouse.io.evil.example", "evil-boards.greenhouse.io", "greenhouse.io", "linkedin.com", "www.naukri.com"
    ]) expect(isSupportedImportHost(host)).toBe(false);
  });

  it("enforces https, no credentials and the default port", () => {
    expect(isSupportedImportUrl("https://boards.greenhouse.io/example/jobs/42")).toBe(true);
    expect(isSupportedImportUrl("http://boards.greenhouse.io/example/jobs/42")).toBe(false);
    expect(isSupportedImportUrl("https://user:pass@boards.greenhouse.io/example/jobs/42")).toBe(false);
    expect(isSupportedImportUrl("https://boards.greenhouse.io:8443/example/jobs/42")).toBe(false);
    expect(isSupportedImportUrl("https://boards.greenhouse.io:443/example/jobs/42")).toBe(true);
    expect(isSupportedImportUrl("not a url")).toBe(false);
  });

  it("keeps exact-review and gated portals out of the generic fetch destination", () => {
    for (const host of EXACT_REVIEW_HOSTS) {
      expect(isGenericImportDestination(new URL(`https://${host}/jobs/example/42`))).toBe(false);
    }
    expect(isGenericImportDestination(new URL("https://boards.greenhouse.io/example/jobs/42"))).toBe(true);
    expect(isGatedPortalHost("www.linkedin.com")).toBe(true);
    expect(isGatedPortalHost("naukri.com")).toBe(true);
    expect(isGatedPortalHost("boards.greenhouse.io")).toBe(false);
  });
});
