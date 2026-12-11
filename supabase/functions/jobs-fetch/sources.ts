/* The feed only requests known public endpoints. The same pin is applied
   before DNS on every redirect; we never follow POST redirects. */
import { checkUrl, readBodyText, safeFetch, SafeFetchError, type SafeFetchOptions } from "../_shared/safeFetch.ts";
import { parseWorkdayRef, parseWorkdayPostings } from "../_shared/workdayFeed.ts";
import { parseGreenhousePostingUrl } from "../_shared/greenhousePostingUrl.ts";

const GREENHOUSE_API = "https://boards-api.greenhouse.io/v1/boards";
const HOSTS = new Map<string, readonly string[]>([
  ["greenhouse", ["boards-api.greenhouse.io"]],
  ["ashby", ["api.ashbyhq.com"]],
  ["lever", ["api.lever.co"]],
  ["remoteok", ["remoteok.com"]],
  ["rss", ["weworkremotely.com", "www.weworkremotely.com", "himalayas.app", "www.himalayas.app", "remotive.com", "www.remotive.com"]],
]);

const WORKDAY_HOST = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.wd[1-9]\d?\.myworkdayjobs\.com$/;
type FeedRequestOptions = Pick<SafeFetchOptions, "headers" | "method" | "body" | "timeoutMs" | "maxRedirects">;

export async function requestFeed(provider: string, url: string, options: FeedRequestOptions = {}, request = safeFetch): Promise<Response> {
  const allowDestination = (target: URL): boolean => !target.port && (provider === "workday"
    ? WORKDAY_HOST.test(target.hostname)
    : (HOSTS.get(provider)?.includes(target.hostname) ?? false));
  const dest = checkUrl(url); // HTTPS only (the supported feeds all use it).
  if (!dest.ok || !allowDestination(dest.url)) throw new SafeFetchError("feed destination not allowed");
  const response = await request(url, { ...options, allowDestination });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`HTTP ${response.status}`);
  }
  return response;
}

export async function fetchFeedJson<T>(provider: string, url: string, options: FeedRequestOptions = {}, request = safeFetch): Promise<T> {
  const response = await requestFeed(provider, url, options, request);
  const text = await readBodyText(response);
  try { return JSON.parse(text) as T; }
  catch { throw new Error("invalid JSON from source"); }
}

export async function fetchWorkdayListings(ref: string, request = safeFetch) {
  const plan = parseWorkdayRef(ref);
  if (!plan) throw new Error("bad Workday board ref (expect tenant/site)");
  const payload = await fetchFeedJson<{ jobPostings?: unknown; total?: unknown } | null>("workday", plan.apiUrl, {
    method: "POST",
    maxRedirects: 0,
    headers: { "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify({ appliedFacets: {}, limit: 20, offset: 0 }),
  }, request);
  if (!Array.isArray(payload?.jobPostings) || (payload.jobPostings.length === 0 && typeof payload.total === "number" && payload.total > 0)) {
    throw new Error("invalid Workday jobs payload");
  }
  const jobs = parseWorkdayPostings(payload, { plan });
  if (payload.jobPostings.length > 0 && jobs.length === 0) throw new Error("Workday response contained no usable postings");
  return {
    company: plan.tenant,
    jobs: jobs.map(job => ({ ...job, externalId: `${plan.tenant}/${plan.site}/${job.externalId}` })),
  };
}

const dateTime = (value: unknown): string | null => {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
};

interface GreenhouseListing {
  id: number | string;
  title: string;
  absolute_url?: string;
  location?: { name?: string };
  content?: string;
  first_published?: string;
  updated_at?: string;
}

/** The public list normally only has updated_at. Probe a bounded set of the
    most recently changed listings for first_published on the detail endpoint.
    Metadata certifies publication only when our same-board/id lookup succeeds. */
export async function fetchGreenhouseListings(board: string, request = safeFetch) {
  if (!/^[a-z0-9][a-z0-9_-]{0,99}$/i.test(board)) throw new Error("bad Greenhouse board token");
  const url = `${GREENHOUSE_API}/${board}`;
  const [info, data] = await Promise.all([
    fetchFeedJson<{ name?: string } | null>("greenhouse", url, {}, request).catch(() => null),
    fetchFeedJson<{ jobs?: GreenhouseListing[] } | null>("greenhouse", `${url}/jobs`, {}, request),
  ]);
  if (!Array.isArray(data?.jobs)) throw new Error("invalid Greenhouse jobs payload");
  const jobs = data.jobs.flatMap(j => {
    if (!j || typeof j.title !== "string" || !/^\d{1,20}$/.test(String(j.id)) || typeof j.absolute_url !== "string") return [];
    const dest = checkUrl(j.absolute_url);
    if (!dest.ok) return [];
    const posting = parseGreenhousePostingUrl(j.absolute_url);
    if (posting ? posting.board !== board.toLowerCase() || posting.externalId !== String(j.id) : /(^|\.)greenhouse\.io$/.test(dest.url.hostname)) return [];
    // Other employer career links remain public listings, not exact Greenhouse identities.
    return [{ ...j, absolute_url: posting?.url ?? dest.url.href, region: posting?.region,
      externalId: posting?.region === "eu" ? `eu:${posting.board}:${posting.externalId}` : String(j.id),
      published: dateTime(j.first_published), updated: dateTime(j.updated_at) }];
  });
  if (data.jobs.length > 0 && jobs.length === 0) throw new Error("Greenhouse response contained no usable postings");
  const details = jobs.filter(j => !j.published)
    .sort((a, b) => (b.updated ?? "").localeCompare(a.updated ?? "")).slice(0, 12);
  for (let offset = 0; offset < details.length; offset += 6) {
    await Promise.all(details.slice(offset, offset + 6).map(async job => {
      const detail = await fetchFeedJson<GreenhouseListing | null>("greenhouse", `${url}/jobs/${job.id}`, { timeoutMs: 4_000, maxRedirects: 0 }, request).catch(() => null);
      if (!detail || String(detail.id) !== String(job.id)) return;
      if (job.region && (job.region === "eu" || detail.absolute_url)) {
        const source = parseGreenhousePostingUrl(detail.absolute_url);
        if (!source || source.region !== job.region || source.board !== board.toLowerCase() || source.externalId !== String(job.id)) return;
      }
      job.published = dateTime(detail.first_published);
      if (!job.content && typeof detail.content === "string") job.content = detail.content;
    }));
  }
  return {
    company: typeof info?.name === "string" && info.name.trim() ? info.name : board,
    // Registry records describe a US automation board. A configured EU feed
    // is discoverable without creating a corresponding US execution target.
    canRegisterApplyBoard: jobs.some(job => job.region === "us"),
    jobs: jobs.map(job => ({
      id: job.id, externalId: job.externalId, title: job.title, absolute_url: job.absolute_url, location: job.location, content: job.content,
      postedAt: job.published,
      meta: job.published ? { postedAtSource: "first_published" as const } : {},
    })),
  };
}
