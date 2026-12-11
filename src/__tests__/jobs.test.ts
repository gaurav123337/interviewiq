/* Jobs feature (Phase 1) — verdict matcher, career profile persistence,
   feed mapping, and the refresh trigger. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CareerGoal, CareerProfile, JobPosting, SkillProfile } from "../types";
import { STORAGE_KEYS, storageRemove, storageSet } from "../services/storage";
import { canonicalize } from "../data/skillVocab";

const from = vi.hoisted(() => vi.fn());
const rpc = vi.hoisted(() => vi.fn());
const getSession = vi.hoisted(() => vi.fn());

vi.mock("../services/cloud", () => ({
  getCloudState: () => ({ user: { id: "u1", email: "a@b.c" }, configured: true, syncing: false, error: null, oauth: [] }),
  isCloudConfigured: () => true,
  getSupabaseClient: vi.fn().mockResolvedValue({
    from,
    rpc,
    auth: { getSession }
  })
}));

const PROFILE: CareerProfile = {
  headline: "Senior Frontend Engineer",
  years: 6,
  location: "Bengaluru, India",
  remote: true,
  workAuth: "India citizen",
  targetTitles: ["Frontend Engineer", "Full Stack Developer"],
  skills: ["react", "typescript", "node", "css", "graphql"],
  summary: "",
  updatedAt: 1
};

const job = (over: Partial<JobPosting> = {}): JobPosting => ({
  id: "greenhouse:1",
  source: "greenhouse",
  externalId: "1",
  title: "Senior Frontend Engineer",
  company: "Airbnb",
  location: "Remote - US",
  remote: true,
  description: "",
  url: "https://careers.example.com/1",
  skills: ["react", "typescript", "graphql", "kubernetes"],
  level: "senior",
  salary: null,
  companySize: null,
  postedAt: null,
  ...over
});

beforeEach(() => {
  from.mockReset();
  rpc.mockReset();
  getSession.mockReset();
  /* default chain so best-effort cloud writes never throw unhandled */
  from.mockReturnValue({ upsert: vi.fn().mockResolvedValue({ error: null }) });
  Object.values(STORAGE_KEYS).forEach(k => storageRemove(k));
});

afterEach(() => {
  Object.values(STORAGE_KEYS).forEach(k => storageRemove(k));
});

describe("matchJob verdicts", () => {
  it("strong match: most skills covered, title + seniority + remote all align", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(PROFILE, job());
    expect(m.verdict).toBe("strong");
    expect(m.score).toBeGreaterThanOrEqual(75);
    expect(m.matched).toEqual(expect.arrayContaining(["react", "typescript", "graphql"]));
    expect(m.missing).toContain("kubernetes");
    expect(m.blockers).toEqual([]);
  });

  it("stretch: few skills overlap and the role is on-site while the profile prefers remote", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(PROFILE, job({ title: "Backend Engineer (Go)", skills: ["golang", "terraform", "aws"], remote: false, location: "Warsaw" }));
    expect(["stretch", "moderate", "no"]).toContain(m.verdict);
    expect(m.missing).toEqual(expect.arrayContaining(["golang", "terraform"]));
    expect(m.blockers.some(b => /remote/i.test(b))).toBe(true);
    expect(m.score).toBeLessThan(60);
  });

  it("not recommended without a profile — with a clear blocker", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(null, job());
    expect(m.verdict).toBe("no");
    expect(m.score).toBe(0);
    expect(m.blockers[0]).toMatch(/Complete your career profile/i);
  });

  it("no extracted skills on the job → neutral skills score, verdict still computable", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(PROFILE, job({ skills: [] }));
    expect(["strong", "good", "moderate"]).toContain(m.verdict);
    expect(m.matched).toEqual([]);
    expect(m.missing).toEqual([]);
  });

  it("junior job for a senior profile is a stretch, not a blocker", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(PROFILE, job({ title: "Junior Developer", level: "junior" }));
    expect(m.score).toBeLessThan(75);
  });

  it("a role well below seniority caps at moderate — it can't top the rankings", async () => {
    const { matchJob } = await import("../services/jobs");
    /* 12 yrs → principal; a mid-level role with perfect skill overlap used to
       score ~73 ("good") and outrank genuinely senior roles */
    const m = matchJob({ ...PROFILE, years: 12 }, job({ title: "Frontend Engineer", level: "mid", skills: ["react", "typescript", "node", "css", "graphql"] }));
    expect(m.score).toBeLessThanOrEqual(55);
    expect(m.verdict).toBe("moderate");
    expect(m.blockers.some(b => /Below your seniority/i.test(b))).toBe(true);
  });

  it("recommendationReason explains seniority fit, domain, and covered skills", async () => {
    const { rankCompanies, recommendationReason } = await import("../services/jobs");
    const ranks = rankCompanies(PROFILE, [job({ title: "Lead Backend Engineer", level: "lead", skills: ["typescript", "node", "css", "graphql", "react"] })]);
    const why = recommendationReason(PROFILE, ranks[0]);
    expect(why).toContain("Targets above your level (lead)");
    expect(why).toContain("Engineering role");
    expect(why).toContain("covers typescript, node, css, graphql");
  });

  it("domain gate: a Sales role can never be a Good fit for an engineer", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(PROFILE, job({ title: "Director, Sales Compensation", company: "Dropbox", level: "lead", skills: [] }));
    expect(m.verdict).toBe("no");
    expect(m.score).toBeLessThanOrEqual(20);
    expect(m.blockers.some(b => /Outside your field/i.test(b))).toBe(true);
  });

  it("domain gate: a Legal role with prose-looking skills gets no skill credit", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(PROFILE, job({ title: "Senior Counsel, Litigation", level: "senior", skills: ["express", "rust"] }));
    expect(m.verdict).toBe("no");
    expect(m.matched).toEqual([]);
    expect(m.blockers.some(b => /Outside your field/i.test(b))).toBe(true);
  });

  it("compound profile labels match raw job tokens (JavaScript / TypeScript ↔ typescript)", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob({ ...PROFILE, skills: ["JavaScript / TypeScript", "React · Vue · Angular", "CSS & accessibility"] }, job({ skills: ["typescript", "react", "css"] }));
    expect(m.matched.sort()).toEqual(["css", "react", "typescript"]);
    expect(m.missing).toEqual([]);
  });

  it("seniority words never count as a title match", async () => {
    const { matchJob } = await import("../services/jobs");
    const m = matchJob(PROFILE, job({ title: "Senior Account Manager", skills: [], level: "lead" }));
    expect(m.matched).toEqual([]);
    /* the "Senior" word in the title gives no points — domain mismatch caps it */
    expect(m.verdict).toBe("no");
  });
});

describe("inferDomain", () => {
  it("classifies engineering, data, design and sales titles", async () => {
    const { inferDomain } = await import("../services/jobs");
    expect(inferDomain("Senior Frontend Engineer")).toBe("software");
    expect(inferDomain("Staff Data Scientist")).toBe("data");
    expect(inferDomain("Product Designer")).toBe("design");
    expect(inferDomain("Account Executive")).toBe("sales");
    expect(inferDomain("Tax Manager")).toBe("finance");
    expect(inferDomain("Recruiter")).toBe("hr");
  });
});

describe("career profile persistence", () => {
  it("save then get round-trips through storage (skills derived as canonical display names)", async () => {
    const { getCareerProfile, saveCareerProfile } = await import("../services/jobs");
    saveCareerProfile(PROFILE);
    const got = getCareerProfile();
    expect(got?.headline).toBe("Senior Frontend Engineer");
    /* skills are now DERIVED from the one unified graph → canonical display
       names ("node" → "Node.js"), in first-seen order */
    expect(got?.skills).toEqual(PROFILE.skills.map(s => canonicalize(s).display));
    expect(got?.updatedAt).toBeGreaterThan(0);
  });

  it("defaultCareerProfile prefills skills from the diagnostic skill profile", async () => {
    storageSet(STORAGE_KEYS.skills, { goal: {}, skills: [{ skill: "react", self: 4 }, { skill: "kubernetes", self: 1 }] });
    const { defaultCareerProfile } = await import("../services/jobs");
    const p = defaultCareerProfile();
    expect(p.skills).toContain(canonicalize("react").display);        // "React" (self 4 → 0.8 ≥ 0.4)
    expect(p.skills).not.toContain(canonicalize("kubernetes").display); // self 1 → 0.2 < 0.4 → excluded
    expect(p.remote).toBe(true);
  });

  it("defaultCareerProfile synthesizes target titles from the goal when none are saved", async () => {
    const goal: CareerGoal = {
      currentLevel: "mid", targetLevel: "senior", fieldId: "frontend", companyId: "general",
      targetDate: "2026-12-01", hoursPerWeek: 6, createdAt: 1
    };
    const { saveGoal } = await import("../services/goal");
    saveGoal(goal);
    const { defaultCareerProfile } = await import("../services/jobs");
    const p = defaultCareerProfile();
    expect(p.targetTitles.length).toBeGreaterThan(0);
    expect(p.targetTitles[0]).toMatch(/senior/i);
  });

  it("live bridge: a roadmap skill edit surfaces in the career profile's skills", async () => {
    const { saveProfile } = await import("../services/goal");
    const { getCareerProfile, saveCareerProfile } = await import("../services/jobs");
    /* the user has a saved career profile … */
    saveCareerProfile({ ...PROFILE, skills: ["react"] });
    /* … and then rates a brand-new skill on the roadmap */
    const goal: CareerGoal = {
      currentLevel: "mid", targetLevel: "senior", fieldId: "backend", companyId: "general",
      targetDate: "2026-12-01", hoursPerWeek: 6, createdAt: 1
    };
    const sp: SkillProfile = { goal, skills: [{ skill: "Rust", self: 4 }] };
    saveProfile(sp);

    const skills = getCareerProfile()?.skills ?? [];
    /* the roadmap edit is visible on the jobs side with no manual re-save … */
    expect(skills).toContain(canonicalize("Rust").display); // "Rust"
    /* … and the originally-claimed career skill is retained (additive) */
    expect(skills).toContain(canonicalize("react").display); // "React"
    /* the Skill Counselor derives its owned set by canonicalizing these same
       skills (skillCounselor.ownedIdsOf), so its overlap now counts the roadmap
       edit too */
    const ownedByCounselor = new Set(skills.map(s => canonicalize(s).slug));
    expect(ownedByCounselor.has(canonicalize("Rust").slug)).toBe(true);
  });
});

describe("feed services", () => {
  it("loadJobsFromCloud maps DB rows to postings and caches them", async () => {
    const rowsFor = (source: string) => ({
      eq: vi.fn().mockReturnValue({ order: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue({ data: source === "greenhouse" ? [
        { source: "greenhouse", external_id: "9", title: "Staff Engineer", company: "Lyft", location: "San Francisco", remote: false, description: "x", url: "u", skills: ["python"], level: "staff", posted_at: "2026-01-01T00:00:00Z" }
      ] : [], error: null }) }) })
    });
    from.mockReturnValue({ select: vi.fn().mockReturnValue({ eq: vi.fn((_col: string, s: string) => rowsFor(s).eq()) }) });
    const { loadJobsFromCloud, listJobs } = await import("../services/jobs");
    const jobs = await loadJobsFromCloud();
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ id: "greenhouse:9", title: "Staff Engineer", company: "Lyft" });
    expect(listJobs()).toHaveLength(1);
    expect(from).toHaveBeenCalledWith("jobs");
  });

  it("loadJobsFromCloud fetches per source so a small board isn't starved by RSS", async () => {
    /* per-source queries return lever's 4 rows plus 40 RSS rows — the old
       single newest-80 window would keep only RSS; per-source fetch must
       keep the lever board visible. */
    const rowsFor = (source: string) => ({
      eq: vi.fn().mockReturnValue({ order: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue({ data: source === "lever" ? [
        { source: "lever", external_id: "c1", title: "Web Developer", company: "cred", location: "Bengaluru", remote: false, description: "", url: "u", skills: ["web"], level: null, salary: null, company_size: null, posted_at: "2026-08-13T00:00:00Z" },
        { source: "lever", external_id: "c2", title: "BD", company: "cred", location: "Bengaluru", remote: false, description: "", url: "u", skills: [], level: null, salary: null, company_size: null, posted_at: "2026-08-12T00:00:00Z" },
        { source: "lever", external_id: "c3", title: "Growth", company: "cred", location: "Bengaluru", remote: false, description: "", url: "u", skills: [], level: null, salary: null, company_size: null, posted_at: "2026-08-11T00:00:00Z" },
        { source: "lever", external_id: "c4", title: "PM", company: "cred", location: "Bengaluru", remote: false, description: "", url: "u", skills: [], level: null, salary: null, company_size: null, posted_at: "2026-08-10T00:00:00Z" }
      ] : source === "rss" ?
        Array.from({ length: 40 }, (_, i) => ({ source: "rss", external_id: String(i), title: `RSS Job ${i}`, company: "WWR", location: null, remote: true, description: "", url: "u", skills: [], level: null, salary: null, company_size: null, posted_at: `2026-08-18T00:${String(i).padStart(2, "0")}:00Z` }))
        : [], error: null }) }) })
    });
    from.mockReturnValue({ select: vi.fn().mockReturnValue({ eq: vi.fn((_col: string, s: string) => rowsFor(s).eq()) }) });
    const { loadJobsFromCloud } = await import("../services/jobs");
    const jobs = await loadJobsFromCloud();
    const lever = jobs.filter(j => j.source === "lever");
    const rss = jobs.filter(j => j.source === "rss");
    expect(lever.length).toBe(4);
    expect(rss.length).toBe(40);
    expect(jobs).toHaveLength(44);
    expect(jobs.some(j => j.company === "cred")).toBe(true);
  });

  it("playwright jobs enter the feed round-robin (Phase 4 Item C)", async () => {
    const rowsFor = (source: string) => ({
      eq: vi.fn().mockReturnValue({ order: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue({ data: source === "playwright" ? [
        { source: "playwright", external_id: "playwright:boards.x/j/1#react-dev", title: "React Dev", company: "Acme", location: "Remote", remote: true, description: "", url: "https://boards.x/j/1", skills: ["react"], level: null, salary: null, company_size: null, posted_at: "2026-09-20T00:00:00Z" }
      ] : [], error: null }) }) })
    });
    from.mockReturnValue({ select: vi.fn().mockReturnValue({ eq: vi.fn((_col: string, s: string) => rowsFor(s).eq()) }) });
    const { loadJobsFromCloud, FEED_SOURCES } = await import("../services/jobs");
    expect(FEED_SOURCES).toContain("playwright");
    const jobs = await loadJobsFromCloud();
    expect(jobs.some(j => j.source === "playwright" && j.company === "Acme")).toBe(true);
  });

  it("keeps equally titled US and EU postings distinct and prefers the regional EU cache row", async () => {
    const url = "https://job-boards.eu.greenhouse.io/valtech/jobs/5036466101", id = "5036466101";
    const base = { source: "greenhouse", external_id: id, title: "Frontend Developer", company: "Valtech", location: "Bengaluru", url, description: "Legacy snapshot", skills: [], posted_at: null };
    const rows = [base, { ...base, external_id: `eu:valtech:${id}`, url: `${url}?gh_src=fixture`, description: "Regional snapshot" },
      { ...base, url: url.replace("job-boards.eu.", "job-boards.") }];
    from.mockReturnValue({ select: vi.fn(() => ({ eq: (_key: string, source: string) => ({ order: () => ({ limit: async () => ({ data: source === "greenhouse" ? rows : [], error: null }) }) }) })) });
    const { loadJobsFromCloud, dedupeJobs } = await import("../services/jobs");
    const jobs = await loadJobsFromCloud();
    expect(jobs).toHaveLength(2); expect(dedupeJobs(jobs)).toHaveLength(2);
    expect(jobs.find(j => j.url === url)).toMatchObject({ id: `greenhouse:eu:valtech:${id}`, externalId: id, description: "Regional snapshot" });
    expect(jobs.find(j => j.url !== url)?.id).toBe(`greenhouse:${id}`);
  });
  it("retains Workday alongside existing sources in the browser feed and cache", async () => {
    const rows = {
      workday: [{ source: "workday", external_id: "mastercard/CorporateCareers/R123", title: "Engineer", company: "Mastercard", description: "", url: "https://mastercard.wd1.myworkdayjobs.com/en-US/CorporateCareers/job/Engineer_R123", posted_at: null }],
      lever: [{ source: "lever", external_id: "lever-id", title: "Engineer", company: "Acme", description: "", url: "https://jobs.lever.co/acme/lever-id", posted_at: null }],
    };
    from.mockReturnValue({ select: vi.fn(() => ({ eq: (_col: string, source: keyof typeof rows) => ({
      order: () => ({ limit: async () => ({ data: rows[source] ?? [], error: null }) }),
    }) })) });
    const { loadJobsFromCloud, listJobs } = await import("../services/jobs");
    expect((await loadJobsFromCloud()).map(j => j.source).sort()).toEqual(["lever", "workday"]);
    expect(listJobs().map(j => j.source).sort()).toEqual(["lever", "workday"]);
  });

  it("projects only explicit Greenhouse publication provenance, not an old updated_at", async () => {
    const unverified = { source: "greenhouse", external_id: "91", title: "Engineer", company: "Acme", description: "", url: "https://boards.greenhouse.io/acme/jobs/91", posted_at: "2026-12-08T06:00:00Z" };
    const select = vi.fn((_columns: string) => ({ eq: (_col: string, source: string) => ({
      order: () => ({ limit: async () => ({ data: source === "greenhouse" ? [unverified, { ...unverified, external_id: "92", meta: { postedAtSource: "first_published", ignored: "details" } }] : [], error: null }) }),
    }) }));
    from.mockReturnValue({ select });
    const { loadJobsFromCloud } = await import("../services/jobs");
    const jobs = await loadJobsFromCloud();
    expect(jobs[0]).toHaveProperty("postedAt", null);
    expect(jobs[0]).not.toHaveProperty("postedAtSource");
    expect(jobs[1]).toHaveProperty("postedAtSource", "first_published");
    expect(jobs[1]).not.toHaveProperty("meta");
    expect(String(select.mock.calls[0]?.[0])).toMatch(/\bmeta\b/);
  });

  it("loads status only from the sanitized RPC and drops unrecognized sources and fields", async () => {
    rpc.mockResolvedValue({ data: [
      { source: "workday", state: "empty", attemptedAt: "2026-12-08T06:00:00Z", succeededAt: "2026-12-08T06:00:00Z", error: "not a browser field" },
      { source: "greenhouse:private-board", state: "healthy", attemptedAt: null, succeededAt: null },
    ], error: null });
    const { getJobFeedStatus } = await import("../services/jobs");
    expect(await getJobFeedStatus()).toEqual([
      { source: "workday", state: "empty", attemptedAt: "2026-12-08T06:00:00Z", succeededAt: "2026-12-08T06:00:00Z" },
    ]);
    expect(rpc).toHaveBeenCalledWith("job_feed_status");
    expect(from).not.toHaveBeenCalled();
  });

  it("does not read admin reports when the sanitized RPC is unavailable", async () => {
    rpc.mockResolvedValue({ data: null, error: { code: "PGRST202", message: "RPC unavailable" } });
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const { getJobFeedStatus } = await import("../services/jobs");
      expect(await getJobFeedStatus()).toEqual([]);
      expect(from).not.toHaveBeenCalled();
    } finally { warn.mockRestore(); }
  });

  it("refreshJobs posts to jobs-fetch with the auth token and reloads the feed", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ added: 3, updated: 1, total: 12 }) });
    vi.stubGlobal("fetch", fetchMock);
    getSession.mockResolvedValue({ data: { session: { access_token: "tok-jobs" } } });
    const order = vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue({ data: [], error: null }) });
    const eq = vi.fn().mockReturnValue({ order });
    from.mockReturnValue({ select: vi.fn().mockReturnValue({ eq }) });
    const { refreshJobs } = await import("../services/jobs");
    const r = await refreshJobs();
    expect(r).toEqual({ added: 3, updated: 1, total: 12, errors: {} });
    const [url, opts] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toContain("/functions/v1/jobs-fetch");
    expect((opts.headers as Record<string, string>).Authorization).toBe("Bearer tok-jobs");
    vi.unstubAllGlobals();
  });

  it("keeps cached jobs and freshness unchanged when every source fails", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({
      total: 0, perSource: { "workday:acme": 0 }, errors: { "workday:acme": "unavailable" }
    }) }));
    getSession.mockResolvedValue({ data: { session: { access_token: "tok-jobs" } } });
    try {
      const { refreshJobs, lastJobsRefresh, listJobs } = await import("../services/jobs");
      const before = { jobs: listJobs(), at: lastJobsRefresh() };
      await expect(refreshJobs()).rejects.toThrow(/no job source refreshed/i);
      expect(lastJobsRefresh()).toBe(before.at);
      expect(listJobs()).toEqual(before.jobs);
      expect(from).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it("refreshJobs surfaces a server rejection", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({ error: "Sign in to refresh the job feed" }) }));
    getSession.mockResolvedValue({ data: { session: { access_token: "tok" } } });
    const { refreshJobs } = await import("../services/jobs");
    await expect(refreshJobs()).rejects.toThrow(/Sign in/);
    vi.unstubAllGlobals();
  });
});

describe("dedupeJobs (cross-source collapse)", () => {
  const j = (over: Partial<JobPosting>): JobPosting => ({
    id: "x", source: "greenhouse", externalId: "1", title: "Senior Frontend Engineer", company: "Acme",
    location: "Remote", remote: true, description: "React + TypeScript at scale.", url: "https://a.com/1",
    skills: ["react", "typescript"], level: "senior", salary: null, companySize: null, postedAt: null, ...over
  });

  it("collapses the same role across sources and keeps the richer posting", async () => {
    const { dedupeJobs } = await import("../services/jobs");
    const ats = j({ id: "gh:1", source: "greenhouse", skills: ["react", "typescript"], salary: { min: 100000, max: 130000, currency: "USD" } });
    const rss = j({ id: "rss:1", source: "rss", skills: [], salary: null, url: "https://rss.example.com/1" });
    const out = dedupeJobs([rss, ats]);
    expect(out).toHaveLength(1);
    expect(out[0].id).toBe("gh:1"); /* the ATS posting wins over RSS */
    expect(out[0].alsoSources).toEqual(["RSS"]);
  });

  it("keeps genuinely different roles separate", async () => {
    const { dedupeJobs } = await import("../services/jobs");
    const a = j({ id: "1", title: "Senior Frontend Engineer" });
    const b = j({ id: "2", title: "Backend Engineer" });
    expect(dedupeJobs([a, b])).toHaveLength(2);
  });

  it("leaves a solo posting without an alsoSources tag", async () => {
    const { dedupeJobs } = await import("../services/jobs");
    expect(dedupeJobs([j({})])[0].alsoSources).toBeUndefined();
  });
});

describe("seed feed (out-of-the-box fallback)", () => {
  it("listJobs falls back to the bundled seed when the store is empty", async () => {
    /* beforeEach clears storage, so this is the fresh-install / offline case */
    const { listJobs, lastJobsRefresh } = await import("../services/jobs");
    const { SEED_JOBS } = await import("../data/seedJobs");
    const out = listJobs();
    expect(out).toEqual(SEED_JOBS);
    expect(out.length).toBeGreaterThan(0);
    expect(out.every(s => s.source === "seed")).toBe(true);
    /* H1: the seed is a read-time fallback only — reading it must NOT stamp a
       refresh time, so the mount auto-refresh still fires and a real fetch
       cleanly supersedes the seed. */
    expect(lastJobsRefresh()).toBe(0);
  });

  it("every seed posting is honest: seed source, skills present, salary null-or-estimate", async () => {
    const { SEED_JOBS } = await import("../data/seedJobs");
    expect(SEED_JOBS.length).toBeGreaterThanOrEqual(5);
    for (const s of SEED_JOBS) {
      expect(s.source).toBe("seed");
      expect(s.id.startsWith("seed:")).toBe(true);
      expect(s.skills.length).toBeGreaterThan(0);
      /* never masquerade as a live posting: salary is omitted or an estimate */
      expect(s.salary === null || s.salary.source === "estimate").toBe(true);
      /* apply link points at a real, public search/board page over https —
         never a fabricated posting URL that would 404 or impersonate an ATS */
      expect(typeof s.url).toBe("string");
      expect(s.url.startsWith("https://")).toBe(true);
      expect(s.url).toMatch(/google\.com\/search|linkedin\.com|indeed\.com|\/jobs/i);
    }
  });

  it("the seed source renders an honest 'Sample' label + trust chip", async () => {
    const { trustOf, sourceLabel } = await import("../services/importJob");
    expect(sourceLabel("seed")).toBe("Sample");
    const t = trustOf("seed");
    expect(t.label).toBe("Sample");
    expect(t.title).toMatch(/not a real opening/i);
  });

  it("a first import on a seed-only feed persists ONLY the import, never the seed", async () => {
    const { addImportedJob, listJobs } = await import("../services/jobs");
    const imported = job({ id: "imported:naukri:abc", source: "imported:naukri", url: "https://naukri.com/x" });
    const next = addImportedJob(imported);
    /* if addImportedJob had read listJobs() (seed) instead of the raw store,
       the 10 seed rows would be folded into iq.jobs permanently — assert not */
    expect(next).toHaveLength(1);
    expect(next[0].id).toBe("imported:naukri:abc");
    expect(listJobs()).toHaveLength(1);
    expect(listJobs().every(s => s.source !== "seed")).toBe(true);
  });

  it("loadJobsFromCloud drops any seed row while preserving imported jobs", async () => {
    /* Force a seed row into storage (normally impossible — the seed is
       read-time only) alongside an imported job, then load: seed is neither a
       FEED_SOURCE nor an imported job, so the refresh must evict only it. */
    storageSet(STORAGE_KEYS.jobs, [
      { ...job(), id: "seed:1", source: "seed" },
      { ...job(), id: "imported:naukri:z", source: "imported:naukri", url: "https://naukri.com/z" }
    ]);
    const rowsFor = (source: string) => ({
      eq: vi.fn().mockReturnValue({ order: vi.fn().mockReturnValue({ limit: vi.fn().mockResolvedValue({ data: source === "greenhouse" ? [
        { source: "greenhouse", external_id: "9", title: "Staff Engineer", company: "Lyft", location: "SF", remote: false, description: "x", url: "u", skills: ["python"], level: "staff", posted_at: "2026-01-01T00:00:00Z" }
      ] : [], error: null }) }) })
    });
    from.mockReturnValue({ select: vi.fn().mockReturnValue({ eq: vi.fn((_col: string, s: string) => rowsFor(s).eq()) }) });
    const { loadJobsFromCloud } = await import("../services/jobs");
    const jobs = await loadJobsFromCloud();
    expect(jobs.some(s => s.source === "seed")).toBe(false);
    expect(jobs.some(s => s.id === "imported:naukri:z")).toBe(true);
    expect(jobs.some(s => s.id === "greenhouse:9")).toBe(true);
  });
});
