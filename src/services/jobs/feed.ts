/* Jobs feed — local cache, cloud fetch with round-robin per source,
   cross-source dedup, filters, and sort. */

import type { JobPosting } from "../../types";
import { CONFIG } from "../../config";
import { SEED_JOBS } from "../../data/seedJobs";
import { getSupabaseClient } from "../cloud";
import { STORAGE_KEYS, storageGet, storageSet } from "../storage";
import { sourceLabel } from "../importJob";
import { needsGreenhouseExactReview, parseGreenhousePostingUrl } from "../../../supabase/functions/_shared/greenhousePostingUrl";
import { salaryInCurrency } from "../currency";
import { fmtAmount } from "../salaryBench";

/* ------------------------------------------------------------------ */
/* Local cache                                                         */
/* ------------------------------------------------------------------ */

/** The raw stored feed (may be empty). Read this — not listJobs() — anywhere
    that reads-then-writes the feed, so the seed fallback below is never
    persisted into iq.jobs. */
function readStoredJobs(): JobPosting[] {
  return storageGet<JobPosting[]>(STORAGE_KEYS.jobs, []);
}

/** The feed consumers see. When the stored feed is empty (fresh install,
    offline, or before the first cloud refresh) we return the bundled seed
    postings so the portal — and the rankings + salary bands downstream of it —
    isn't dead out-of-the-box. The seed is a READ-TIME fallback only: it is
    never written, so lastJobsRefresh() stays 0 (auto-refresh still fires) and
    the first real fetch/import cleanly supersedes it. */
export function listJobs(): JobPosting[] {
  const stored = readStoredJobs();
  return stored.length ? stored : SEED_JOBS;
}

function setJobs(jobs: JobPosting[]): void {
  storageSet(STORAGE_KEYS.jobs, jobs.slice(0, 80));
}

/* ------------------------------------------------------------------ */
/* Cloud fetch                                                         */
/* ------------------------------------------------------------------ */

interface DbJobRow {
  source: string;
  external_id: string;
  title: string;
  company: string;
  location: string | null;
  remote: boolean;
  description: string;
  url: string;
  skills: string[];
  level: string | null;
  salary: { min: number; max: number; currency: string } | null;
  company_size: string | null;
  posted_at: string | null;
  meta?: { postedAtSource?: unknown } | null;
}

const toJobPosting = (r: DbJobRow): JobPosting => ({
  id: `${r.source}:${r.external_id}`,
  source: r.source,
  externalId: r.external_id,
  title: r.title,
  company: r.company,
  location: r.location ?? "",
  remote: r.remote,
  description: r.description,
  url: r.url,
  skills: r.skills ?? [],
  level: r.level ?? null,
  salary: r.salary ?? null,
  companySize: r.company_size ?? null,
  postedAt: r.source !== "greenhouse" || r.meta?.postedAtSource === "first_published" ? r.posted_at : null,
  ...(r.source === "greenhouse" && r.posted_at && r.meta?.postedAtSource === "first_published"
    ? { postedAtSource: "first_published" as const } : {})
});

/** Locally-imported jobs (user pasted the URL) — never part of the public
    cloud feed, and never evicted by a refresh. */
const isImported = (j: JobPosting): boolean => j.source.startsWith("imported:");

/** Add a user-imported job to the local feed (deduped by apply URL).
    Imported jobs sit at the front so the 80-job cap can't evict them. */
export function addImportedJob(job: JobPosting): JobPosting[] {
  /* read the RAW store, not listJobs() — otherwise the seed fallback would be
     folded into iq.jobs on the user's first import and never evicted. */
  const next = [job, ...readStoredJobs().filter(j => j.url !== job.url && !(isImported(j) && j.id === job.id))];
  setJobs(next);
  return next;
}

const JOB_SELECT = "source, external_id, title, company, location, remote, description, url, skills, level, salary, company_size, posted_at, meta";

/** How many of the 80 cached slots each source can claim. */
const JOBS_PER_SOURCE = 40;
const JOBS_CAP = 80;

/** Exact job source ids, including the Workday CXS and Playwright collectors. */
export const FEED_SOURCES = ["greenhouse", "ashby", "lever", "workday", "remoteok", "rss", "playwright"];

export interface JobFeedStatus {
  source: string;
  state: "healthy" | "empty" | "failed" | "stale" | "unknown";
  attemptedAt: string | null;
  succeededAt: string | null;
}

function isFeedState(value: unknown): value is JobFeedStatus["state"] {
  return value === "healthy" || value === "empty" || value === "failed" || value === "stale" || value === "unknown";
}

const timestamp = (value: unknown): string | null =>
  typeof value === "string" && Number.isFinite(Date.parse(value)) ? value : null;

/** Only the sanitized RPC is usable by this view. Offline, denied or not yet
    migrated means status is unavailable, never an admin table fallback. */
export async function getJobFeedStatus(): Promise<JobFeedStatus[]> {
  try {
    const client = await getSupabaseClient();
    if (!client) return [];
    const { data, error } = await client.rpc("job_feed_status");
    if (error || !Array.isArray(data)) {
      console.warn("[job feed] status unavailable; skipping");
      return [];
    }
    return data.flatMap((value: unknown) => {
      if (!value || typeof value !== "object") return [];
      const { source, state, attemptedAt, succeededAt } = value as Record<string, unknown>;
      if (typeof source !== "string" || !FEED_SOURCES.includes(source) || !isFeedState(state)) return [];
      return [{ source, state, attemptedAt: timestamp(attemptedAt), succeededAt: timestamp(succeededAt) }];
    });
  } catch {
    console.warn("[job feed] status unavailable; skipping");
    return [];
  }
}

/** Pull the latest feed from the cloud (jobs are public-read) with one
    newest-first query PER source, so every board gets a fair share. */
export async function loadJobsFromCloud(): Promise<JobPosting[]> {
  const client = await getSupabaseClient();
  if (!client) return [];
  const results = await Promise.all(FEED_SOURCES.map(source =>
    client.from("jobs")
      .select(JOB_SELECT)
      .eq("source", source)
      .order("posted_at", { ascending: false, nullsFirst: false })
      .limit(JOBS_PER_SOURCE)
  ));
  /* true round-robin: interleave one job from each source per pass */
  const queues = results.map(({ data, error }) => {
    if (error || !data) return [];
    const rows = data as unknown as DbJobRow[], storedIds = new Set(rows.map(r => r.external_id));
    return rows.flatMap(row => {
      if (!needsGreenhouseExactReview(row.url)) return [toJobPosting(row)];
      const target = parseGreenhousePostingUrl(row.url);
      if (row.source !== "greenhouse" || target?.region !== "eu") return [];
      const key = `eu:${target.board}:${target.externalId}`;
      // During rollout an old numeric cache row can coexist with the regional
      // row. Prefer the latter even when the provider's publish date is unchanged.
      if (row.external_id !== key && (row.external_id !== target.externalId || storedIds.has(key))) return [];
      return [{ ...toJobPosting(row), id: `greenhouse:${key}`, externalId: target.externalId, url: target.url }];
    });
  });
  const picked: JobPosting[] = [];
  let pass = 0;
  let took = true;
  while (took && picked.length < JOBS_CAP) {
    took = false;
    for (const q of queues) {
      if (picked.length >= JOBS_CAP) break;
      if (pass < q.length) { picked.push(q[pass]); took = true; }
    }
    pass++;
  }
  const jobs = picked;
  /* preserve only user-imported jobs across a refresh; read the RAW store so a
     seed fallback is dropped (never persisted) rather than merged in. */
  const imported = readStoredJobs().filter(isImported);
  setJobs([...imported, ...jobs]);
  return [...imported, ...jobs];
}

/* ------------------------------------------------------------------ */
/* Refresh                                                             */
/* ------------------------------------------------------------------ */

/** Last successful feed refresh (epoch ms) — drives the auto-refresh. */
export function lastJobsRefresh(): number {
  return storageGet<number>(STORAGE_KEYS.jobsRefreshedAt, 0);
}

function markJobsRefreshed(): void {
  storageSet(STORAGE_KEYS.jobsRefreshedAt, Date.now());
}

/** Trigger the jobs-fetch Edge Function (signed-in only). */
export async function refreshJobs(): Promise<{ added: number; updated: number; total: number; errors: Record<string, string> }> {
  const client = await getSupabaseClient();
  if (!client) throw new Error("Sign in to refresh the job feed");
  const { data: session } = await client.auth.getSession();
  const token = session?.session?.access_token;
  if (!token) throw new Error("Sign in to refresh the job feed");
  const res = await fetch(`${CONFIG.supabase.url}/functions/v1/jobs-fetch`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? "Refresh failed");
  const errors = (body as { errors?: Record<string, string> }).errors ?? {};
  const perSource = Object.keys((body as { perSource?: Record<string, number> }).perSource ?? {});
  if (perSource.length && perSource.every(source => Object.prototype.hasOwnProperty.call(errors, source))) {
    throw new Error("No job source refreshed. Showing cached postings.");
  }
  await loadJobsFromCloud();
  markJobsRefreshed();
  return {
    added: (body as { added?: number }).added ?? 0,
    updated: (body as { updated?: number }).updated ?? 0,
    total: (body as { total?: number }).total ?? 0,
    errors: (body as { errors?: Record<string, string> }).errors ?? {}
  };
}

/* ------------------------------------------------------------------ */
/* Filters                                                             */
/* ------------------------------------------------------------------ */

export interface JobFilters {
  query: string;
  remote: boolean | null;
  companySize: string | null;
  salaryMin: number | null;
  salaryMax: number | null;
  currency: string | null;
  /** Feed source (e.g. "greenhouse", "imported:naukri") or null = all. */
  source: string | null;
  /** Only postings published within the last N days; null = any age.
      STRICT on unknown age (deliberate, unlike the engine's fail-open rule):
      a user who asks for "last 7 days" wants a fresh-only list, so postings
      without a parsable postedAt are hidden while this is active — the UI
      select's tooltip says so. Set null to see everything again. */
  maxAgeDays: number | null;
}

export const EMPTY_FILTERS: JobFilters = {
  query: "",
  remote: null,
  companySize: null,
  salaryMin: null,
  salaryMax: null,
  currency: null,
  source: null,
  maxAgeDays: null
};

/** Pure filter over the feed — testable, keeps the view dumb. */
export function filterJobs(jobs: JobPosting[], f: JobFilters): JobPosting[] {
  const q = f.query.trim().toLowerCase();
  const maxAgeMs = f.maxAgeDays !== null ? f.maxAgeDays * 86_400_000 : null;
  return jobs.filter(j => {
    if (maxAgeMs !== null) {
      if (!j.postedAt) return false;
      const ts = Date.parse(j.postedAt);
      if (Number.isNaN(ts)) return false;
      if (Date.now() - ts > maxAgeMs) return false;
    }
    if (f.source && j.source !== f.source) return false;
    if (f.remote === true && !j.remote) return false;
    if (f.remote === false && j.remote) return false;
    if (f.companySize && j.companySize !== f.companySize) return false;
    if (f.salaryMin !== null || f.salaryMax !== null) {
      if (!j.salary) return false;
      const s = f.currency ? salaryInCurrency(j.salary, f.currency) : j.salary;
      if (f.salaryMin !== null && s.max < f.salaryMin) return false;
      if (f.salaryMax !== null && s.min > f.salaryMax) return false;
    }
    if (q) {
      const hay = `${j.title} ${j.company} ${j.location} ${j.description}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

/** Stable sort of the feed by match score descending (highest % first). */
export function sortJobsByMatch(jobs: JobPosting[], scoreOf: (id: string) => number): JobPosting[] {
  return jobs
    .map((j, i) => ({ j, i, s: scoreOf(j.id) || 0 }))
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .map(x => x.j);
}

/** Human-readable salary band for a job (e.g. "$120k–$150k"). */
export function salaryLabel(j: JobPosting, displayCurrency?: string | null): string | null {
  if (!j.salary) return null;
  const raw = j.salary;
  const s = displayCurrency && displayCurrency !== raw.currency
    ? { ...salaryInCurrency(raw, displayCurrency), source: raw.source }
    : raw;
  return `${fmtAmount(s.min, s.currency)}–${fmtAmount(s.max, s.currency)} ${s.currency}${s.source === "estimate" ? " est." : ""}`;
}

/* ------------------------------------------------------------------ */
/* Cross-source duplicate collapse                                     */
/* ------------------------------------------------------------------ */

/** Normalized dedupe key — title + company, case/punctuation folded. */
function dedupeKey(j: JobPosting): string {
  const exact = j.source === "greenhouse" ? parseGreenhousePostingUrl(j.url) : null;
  if (exact?.region === "eu") return `greenhouse:eu:${exact.board}:${exact.externalId}`;
  const t = j.title.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  const c = j.company.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
  return `${t}|${c}`;
}

/** Which posting best represents a duplicate group: direct ATS sources
    beat RSS (richer, canonical data); skills, a salary, and a fuller
    description break ties. */
function repQuality(j: JobPosting): number {
  return (j.source === "rss" ? 0 : 1) * 1000
    + (j.skills.length > 0 ? 100 : 0)
    + (j.salary ? 10 : 0)
    + (j.description && j.description.length > 200 ? 1 : 0);
}

/** Collapse the same role posted on multiple sources into one card. */
export function dedupeJobs(jobs: JobPosting[]): JobPosting[] {
  const groups = new Map<string, JobPosting[]>();
  for (const j of jobs) {
    const k = dedupeKey(j);
    const list = groups.get(k);
    if (list) list.push(j); else groups.set(k, [j]);
  }
  const out: JobPosting[] = [];
  for (const list of groups.values()) {
    const sorted = [...list].sort((a, b) => repQuality(b) - repQuality(a));
    const best = sorted[0];
    const others = [...new Set(sorted.slice(1).map(o => sourceLabel(o.source)))];
    out.push(others.length ? { ...best, alsoSources: others } : best);
  }
  return out;
}
