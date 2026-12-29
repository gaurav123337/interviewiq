/* Fixture tests for the pure collector; no browser, live boards or credentials. */
import { describe, expect, it } from "vitest";
import {
  validateTarget, loadTargets, extractJob, jobIdentity, dedupeJobs,
  buildJobsUpsertSql, buildReport, buildReportSql, normalizeUrl, parseRelativeDate, sqlStr,
  httpDiagnostic, reportConfirmed, summarizeRun
} from "../../scripts/jobs-playwright-lib.js";
import targetsJson from "../../content/job-playwright-targets.json";

const okTarget = {
  id: "himalayas", kind: "html-listing", url: "https://himalayas.app/jobs",
  selectors: { item: "a.job", title: "h2", company: ".co" }
};

describe("validateTarget", () => {
  it("accepts a valid target and applies safe defaults", () => {
    const v = validateTarget(okTarget);
    expect(v.ok).toBe(true);
    if (v.ok) {
      expect(v.target).toMatchObject({
        id: "himalayas", kind: "html-listing", host: "himalayas.app",
        maxItems: 25, delayMs: 1200, enabled: true, company: null
      });
    }
  });

  it("rejects missing selectors, bad kinds and non-absolute urls", () => {
    expect(validateTarget({}).ok).toBe(false);
    expect(validateTarget({ ...okTarget, kind: "nosuch" }).ok).toBe(false);
    expect(validateTarget({ ...okTarget, url: "not-a-url" }).ok).toBe(false);
    const noCompany = validateTarget({ id: "x", kind: "html-listing", url: "https://a.b/j", selectors: { item: "i", title: "t" } });
    expect(noCompany.ok).toBe(false);
  });

  it("honours target.company and clamps caps", () => {
    const v = validateTarget({ ...okTarget, company: "Acme", maxItems: 500, delayMs: -5 });
    expect(v.ok).toBe(true);
    if (v.ok) expect(v.target).toMatchObject({ company: "Acme", maxItems: 100, delayMs: 0 });
  });
});

describe("loadTargets", () => {
  it("skips invalid targets without throwing and drops disabled ones", () => {
    const { targets, skipped } = loadTargets({
      targets: [
        okTarget,
        { id: "broken" },
        { ...okTarget, id: "dup" },
        { ...okTarget, id: "dup" },
        { ...okTarget, id: "off", enabled: false }
      ]
    });
    expect(targets.map(t => t.id)).toEqual(["himalayas", "dup"]); /* first dup is valid + kept */
    expect(skipped.map(s => s.id)).toEqual(["broken", "dup"]); /* second dup skipped */
  });
});

describe("extractJob (fixture DOM)", () => {
  const target = validateTarget({
    ...okTarget,
    selectors: { item: "a.job", title: "h2", company: ".co", location: ".loc", link: "a", description: ".desc", postedAt: ".when" }
  }).ok ? validateTarget({
    ...okTarget,
    selectors: { item: "a.job", title: "h2", company: ".co", location: ".loc", link: "a", description: ".desc", postedAt: ".when" }
  }).target : null;

  it("maps selectors to a posting", () => {
    const node = {
      textContent: "",
      $$: {},
      query: (css: string) => {
        const map: Record<string, { textContent: string; getAttribute: (a: string) => string | null }> = {
          "h2": { textContent: "  Senior   React Dev ", getAttribute: () => null },
          ".co": { textContent: " Acme Corp ", getAttribute: () => null },
          ".loc": { textContent: " Remote — EU ", getAttribute: () => null },
          "a": { textContent: "", getAttribute: (a: string) => (a === "href" ? "/jobs/123?utm_source=x#top" : null) },
          ".desc": { textContent: " Build things. ".repeat(200), getAttribute: () => null },
          ".when": { textContent: "2d ago", getAttribute: () => null }
        };
        return map[css] ?? null;
      }
    };
    const job = extractJob(node, target!, (n: any, css: string) => n.query(css));
    expect(job).not.toBeNull();
    expect(job!.title).toBe("Senior React Dev");
    expect(job!.company).toBe("Acme Corp");
    expect(job!.location).toBe("Remote — EU");
    expect(job!.url).toContain("https://himalayas.app/jobs/123");
    expect(job!.url).not.toContain("utm_");
    expect(job!.description.length).toBeLessThanOrEqual(2000);
    expect(job!.postedAt).toBeTruthy();
  });

  it("returns null when title or company are missing", () => {
    const empty = { query: () => null };
    expect(extractJob(empty, target!, (n: any, css: string) => n.query(css))).toBeNull();
  });

  it("falls back to the item anchor's own href when selectors.link is null", () => {
    const t = validateTarget({
      ...okTarget,
      id: "yc-cards",
      selectors: { item: "a[href^='/jobs/']", title: "h3 span", company: "p.font-semibold", link: null }
    });
    const node = { getAttribute: (a: string) => (a === "href" ? "/jobs/13302" : null) };
    const q = (_n: any, css: string) => {
      const map: Record<string, { textContent: string }> = {
        "h3 span": { textContent: "Software Engineer" },
        "p.font-semibold": { textContent: "Mason" }
      };
      return map[css] ?? null;
    };
    const job = extractJob(node, t.ok ? t.target! : null!, q);
    expect(job).not.toBeNull();
    expect(job!.title).toBe("Software Engineer");
    expect(job!.company).toBe("Mason");
    expect(job!.url).toBe("https://himalayas.app/jobs/13302");
  });

  it("pins the sync q contract: a Promise-returning lookup extracts nothing", () => {
    /* regression guard for the first live run's silent failure — Playwright
       handles are async, so the scraper must adapt them to sync views */
    const node = { textContent: "", getAttribute: () => null };
    const asyncQ = (_n: unknown, _css: string) => Promise.resolve({ textContent: "Async Title", getAttribute: () => null });
    expect(extractJob(node, target!, asyncQ as any)).toBeNull();
  });
});

describe("jobIdentity / dedupeJobs", () => {
  const mk = (title: string, url: string) => {
    const j = { title, company: "Acme", url, location: null, description: "", postedAt: null, targetId: "t1", host: "boards.example" };
    return { ...j, ...jobIdentity(j.host, j.targetId, j) };
  };

  it("mints stable playwright identities (host in external_id, source exact)", () => {
    const j = mk("React Dev", "https://boards.example/j/1?utm_campaign=x");
    expect(j.source).toBe("playwright");
    expect(j.externalId).toContain("boards.example/j/1");
    expect(j.externalId).not.toContain("utm_campaign");
    const again = mk("React Dev", "https://boards.example/j/1");
    expect(again.externalId).toBe(j.externalId); /* stable across runs */
  });

  it("dedupes by external_id and enforces per-target + total caps", () => {
    const a = mk("Job A", "https://x.example/1");
    const b = mk("Job B", "https://x.example/2");
    const a2 = mk("Job A", "https://x.example/1");
    const capped = dedupeJobs([a, a2, b], 1, 10);
    expect(capped.map((j: { title: string }) => j.title)).toEqual(["Job A"]);
    const many = Array.from({ length: 30 }, (_, i) => mk(`J${i}`, `https://x.example/${i}`));
    expect(dedupeJobs(many, 25, 80)).toHaveLength(25);
    expect(dedupeJobs(many, 25, 5)).toHaveLength(5);
  });
});

describe("SQL builders", () => {
  const base = {
    title: "Backend Eng", company: "O'Reilly & Co", location: "Pune", url: "https://j.example/1",
    description: "It's a job", postedAt: "2026-09-01T00:00:00.000Z", skills: ["node"],
    host: "j.example", extractedAt: "2026-09-22T00:00:00.000Z"
  };
  const job = { ...base, ...jobIdentity("j.example", "t1", base) };

  it("upsert is idempotent on (source, external_id) and escapes quotes", () => {
    const sql = buildJobsUpsertSql([job]);
    expect(sql).toContain("insert into public.jobs (source, external_id, title, company, location, remote, url, description, skills, posted_at, meta)");
    expect(sql).toContain("'playwright'");
    expect(sql).toContain("on conflict (source, external_id) do update");
    expect(sql).toContain("O''Reilly & Co"); /* sqlStr escaping */
    expect(sql).toContain("It''s a job");
    expect(sql).toContain("\"targetId\":\"t1\"");
  });

  it("returns empty sql for an empty batch", () => {
    expect(buildJobsUpsertSql([])).toBe("");
  });

  it("report row carries per-target detail and error strings only", () => {
    const r = buildReport([
      { targetId: "a", host: "a.x", found: 3, added: 3 },
      { targetId: "b", host: "b.x", found: 0, added: 0, error: "0 postings matched the selectors" },
      { targetId: "c", host: "c.x", found: 10, added: 1 }
    ], Date.parse("2026-09-22T00:00:00Z"));
    expect(r.added).toBe(4);
    expect(r.total).toBe(13); /* total = seen (classic-feed semantics), added = new */
    expect(r.errors).toEqual({ b: "0 postings matched the selectors" });
    const sql = buildReportSql(r, Date.parse("2026-09-22T00:00:00Z"));
    expect(sql).toContain("insert into public.jobs_fetch_reports");
    expect(sql).toContain("\"targetId\":\"a\"");
  });
});

describe("helpers", () => {
  it("normalizeUrl resolves relative hrefs and strips tracking params", () => {
    expect(normalizeUrl("/j/1?utm_source=n&keep=1#frag", "https://a.example/list"))
      .toBe("https://a.example/j/1?keep=1");
    expect(normalizeUrl("j/1", "https://a.example/list/")).toBe("https://a.example/list/j/1");
    expect(typeof normalizeUrl("not a url", "https://a.example")).toBe("string"); /* graceful */
  });

  it("parseRelativeDate handles board-style dates", () => {
    const now = Date.now();
    const out = parseRelativeDate("2d ago");
    expect(out).toBeTruthy();
    expect(Math.abs(Date.parse(out!) - (now - 2 * 86_400_000))).toBeLessThan(5000);
    expect(parseRelativeDate("3 hours ago")).toBeTruthy();
    expect(parseRelativeDate("2026-09-01")).toBe("2026-09-01T00:00:00.000Z");
    expect(parseRelativeDate("whenever")).toBeNull();
    expect(parseRelativeDate("")).toBeNull();
  });

  it("sqlStr escapes backslashes and quotes", () => {
    expect(sqlStr("it's \\ fine")).toBe("'it''s \\\\ fine'");
  });

  it("shipped targets file validates and keeps ≥1 enabled target", () => {
    const raw = targetsJson as { targets: Record<string, unknown>[] };
    const { targets, skipped } = loadTargets(raw);
    expect(skipped).toEqual([]);
    expect(targets.length).toBeGreaterThanOrEqual(1);
    expect(targets.some((t: { id: string }) => t.id === "yc-work-at-a-startup")).toBe(true);
    expect(targets.every((t: { enabled: boolean }) => t.enabled)).toBe(true);
  });
});

describe("collector diagnostics", () => {
  it("httpDiagnostic reports 401 as an actionable, secret-free token problem", () => {
    /* Build the token-shaped fixture at runtime so the literal is never
       committed (secret scanners flag it in the diff). */
    const token = ["sbp", "fixturetoken0000000000"].join("_");
    const jwt = ["eyJ", "fixturepayload0000000000000000"].join("");
    const line = httpDiagnostic(401, { message: `Invalid token: ${token}`, authorization: `Bearer ${jwt}` });
    expect(line).toContain("HTTP 401");
    expect(line).toContain("SUPABASE_ACCESS_TOKEN");
    expect(line).toContain("nothing was saved");
    expect(line).not.toContain(token);
    expect(line).not.toContain(jwt);
  });

  it("httpDiagnostic distinguishes rate limits, server errors and unreachable hosts", () => {
    expect(httpDiagnostic(429, "")).toContain("rate-limited");
    expect(httpDiagnostic(503, "upstream")).toContain("unavailable");
    expect(httpDiagnostic(0, "fetch failed")).toContain("Could not reach");
    expect(httpDiagnostic(400, "bad sql")).toContain("HTTP 400");
  });

  it("reportConfirmed requires rows returned by the database", () => {
    expect(reportConfirmed([])).toBe(false);
    expect(reportConfirmed(null)).toBe(false);
    expect(reportConfirmed({})).toBe(false);
    expect(reportConfirmed([{}])).toBe(false);
    expect(reportConfirmed([{ external_id: "himalayas.app/jobs/1" }])).toBe(true);
    expect(reportConfirmed([{ id: 12 }])).toBe(true);
  });

  it("summarizeRun never calls a 0-persisted run a success", () => {
    const failed = summarizeRun({ targets: 3, extracted: 34, persisted: 0, targetErrors: 0, reportSaved: true, writeFailed: true, writeError: "HTTP 401" });
    expect(failed.ok).toBe(false);
    expect(failed.exitCode).toBe(1);
    expect(failed.lines.join(" ")).toContain("0 persisted / 34 extracted");
    expect(failed.lines.join(" ")).toContain("upsert failed");
    expect(failed.lines.join(" ")).not.toMatch(/^✓/m);
  });

  it("summarizeRun counts partial persistence and missing report rows as failures", () => {
    const partial = summarizeRun({ targets: 2, extracted: 10, persisted: 4, reportSaved: true });
    expect(partial.ok).toBe(false);
    expect(partial.problems.join(" ")).toContain("only 4 of 10");
    const noReport = summarizeRun({ targets: 2, extracted: 10, persisted: 10, reportSaved: false, reportError: "HTTP 500" });
    expect(noReport.ok).toBe(false);
    expect(noReport.problems.join(" ")).toContain("run report not saved");
  });

  it("summarizeRun flags empty and all-failed runs, and passes a clean run", () => {
    expect(summarizeRun({ targets: 2, extracted: 0, persisted: 0, reportSaved: true }).ok).toBe(false);
    expect(summarizeRun({ targets: 2, extracted: 5, persisted: 5, targetErrors: 2, reportSaved: true }).ok).toBe(false);
    const clean = summarizeRun({ targets: 2, extracted: 5, persisted: 5, targetErrors: 0, reportSaved: true });
    expect(clean.ok).toBe(true);
    expect(clean.exitCode).toBe(0);
    expect(clean.lines.join(" ")).toContain("5 persisted / 5 extracted across 2 target(s)");
  });

  it("upsert SQL returns the saved rows so persistence can be verified", () => {
    const job = { title: "Backend Eng", company: "Acme", location: "Pune", url: "https://j.example/1", description: "It's a job", postedAt: null, host: "j.example", extractedAt: "2026-09-22T00:00:00.000Z" };
    const identified = { ...job, ...jobIdentity("j.example", "t1", job) };
    expect(buildJobsUpsertSql([identified])).toContain("returning external_id");
    expect(buildReportSql(buildReport([], Date.parse("2026-09-22T00:00:00Z")), Date.parse("2026-09-22T00:00:00Z"))).toContain("returning id");
  });
});
