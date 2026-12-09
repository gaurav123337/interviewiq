/* Parses the public Workday CXS jobs list. Description is title + location
   upstream; postedOn is an estimate, not proof of publication. */

export interface WorkdayRef {
  tenant: string;
  site: string;
  apiUrl: string;
}

const TENANT_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i;
const SITE_RE = /^[a-z0-9][a-z0-9_-]{0,60}$/i;

/** Both a tenant and case-sensitive site are required to list postings. An
    optional .wdN identifies the Workday cluster, not a user-supplied domain. */
export function parseWorkdayRef(ref: string): WorkdayRef | null {
  const parts = ref.trim().split("/");
  if (parts.length !== 2) return null;
  const [tenantRef, site] = parts;
  const cluster = tenantRef.match(/\.wd([1-9]\d?)$/i);
  const tenant = (cluster ? tenantRef.slice(0, cluster.index) : tenantRef).toLowerCase();
  if (!TENANT_RE.test(tenant) || !SITE_RE.test(site)) return null;
  const wd = cluster?.[1] ?? "1";
  return { tenant, site, apiUrl: `https://${tenant}.wd${wd}.myworkdayjobs.com/wday/cxs/${tenant}/${site}/jobs` };
}

/** Approximate the age from Workday's coarse stamp. "30+" is a lower bound
    on age, and a missing or unreadable stamp stays unknown. */
export function proseAgeToHours(postedOn: string): number | null {
  const s = postedOn.trim().toLowerCase().replace(/^posted\s+/, "");
  if (s === "today" || s === "just posted") return 0;
  if (s === "yesterday") return 24;
  const age = s.match(/^(\d+)\s*\+?\s*(hours?|days?)(?:\s+ago)?$/);
  if (!age) return null;
  const hours = Number(age[1]) * (age[2].startsWith("day") ? 24 : 1);
  return Number.isSafeInteger(hours) ? hours : null;
}

export interface WorkdayPosting {
  externalId: string;
  title: string;
  location: string | null;
  remote: boolean;
  url: string;
  postedAt: string | null;
}

const text = (value: unknown): string => typeof value === "string" ? value.trim() : "";

function isPostingPath(path: string): boolean {
  if (!path.startsWith("/job/") || /[?#\\]/.test(path)) return false;
  try {
    return path.slice(5).split("/").every(part => {
      const decoded = decodeURIComponent(part);
      return !!decoded && decoded !== "." && decoded !== ".." && !/[/\\\x00-\x1f\x7f]/.test(decoded);
    });
  } catch { return false; }
}

function postingLink(row: Record<string, unknown>, plan: WorkdayRef): { url: string; path: string } | null {
  const origin = new URL(plan.apiUrl).origin;
  const externalPath = text(row.externalPath);
  // Most CXS responses have only this public `/job/...` path. Bind it to the
  // original tenant + site, never interpret it as a URL or a new origin.
  if (isPostingPath(externalPath)) {
    const prefix = `/en-US/${plan.site}`;
    const url = new URL(`${origin}${prefix}${externalPath}`);
    const path = url.pathname.slice(prefix.length);
    if (isPostingPath(path)) return { url: url.href, path };
  }
  if (!text(row.canonicalPostingUrl)) return null;
  try {
    const url = new URL(text(row.canonicalPostingUrl));
    if (url.protocol !== "https:" || url.origin !== origin || url.username || url.password) return null;
    const localPath = url.pathname.replace(/^\/[a-z]{2,3}-[a-z]{2}(?=\/)/i, "");
    const prefix = `/${plan.site}`;
    if (!localPath.startsWith(prefix)) return null;
    const path = localPath.slice(prefix.length);
    return isPostingPath(path) ? { url: `${url.origin}${url.pathname}`, path } : null;
  } catch { return null; }
}

export function parseWorkdayPostings(payload: unknown, { plan, now = Date.now() }: { plan: WorkdayRef; now?: number }): WorkdayPosting[] {
  const jobs = (payload as { jobPostings?: unknown } | null)?.jobPostings;
  if (!Array.isArray(jobs)) return [];
  const out: WorkdayPosting[] = [];
  const seen = new Set<string>();
  for (const row of jobs) {
    if (!row || typeof row !== "object") continue;
    const title = text(row.title);
    if (!title) continue;
    const posting = postingLink(row, plan);
    if (!posting) continue;
    const externalId = text(row.externalId) || posting.path;
    if (seen.has(externalId)) continue;
    seen.add(externalId);
    const location = text(row.locationsText) || null;
    const hours = proseAgeToHours(text(row.postedOn));
    const estimate = hours === null ? NaN : new Date(now - hours * 3_600_000).getTime();
    out.push({
      externalId, title, location,
      remote: /\bremote\b|work from home/i.test(location ?? ""),
      url: posting.url,
      postedAt: Number.isFinite(estimate) ? new Date(estimate).toISOString() : null,
    });
  }
  return out;
}
