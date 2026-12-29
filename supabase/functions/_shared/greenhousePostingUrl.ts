import { isGenericImportDestination } from "./importHosts.ts";

// Route these hosts to exact review, including malformed links. This is not
// permission to fetch them: only parseGreenhousePostingUrl can supply an ID.
export function needsGreenhouseExactReview(raw: string): boolean {
  try { return ["my.greenhouse.io", "job-boards.eu.greenhouse.io"].includes(new URL(raw).hostname.replace(/\.$/, "")); }
  catch { return false; }
}

/** Generic import destination: only a supported HTTPS portal host, never an
 *  exact-review host. Kept as a named export for existing callers/tests. */
export function isGenericJobPageDestination(url: URL): boolean {
  return isGenericImportDestination(url);
}

interface PublicPosting { board: string; externalId: string; region: "us" | "eu"; url: string }
interface DashboardLocator { board: string; externalId: string; region: null; url: null }

export function parseGreenhousePostingUrl(raw: unknown, allowDashboard?: false): PublicPosting | null;
export function parseGreenhousePostingUrl(raw: unknown, allowDashboard: true): PublicPosting | DashboardLocator | null;
export function parseGreenhousePostingUrl(raw: unknown, allowDashboard = false): PublicPosting | DashboardLocator | null {
  if (typeof raw !== "string" || raw.length > 2048 || !/^https:\/\//i.test(raw) || /[\s\\\u0000-\u001f\u007f]/.test(raw)) return null;
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || url.username || url.password || url.port) return null;
  // Compare the original path/authority as well: dot segments, encoded hosts or
  // credentials must not be normalized into a different approvable identity.
  const address = raw.slice(8).split(/[?#]/, 1)[0], slash = address.indexOf("/");
  const authority = address.slice(0, slash).toLowerCase();
  if (slash < 0 || (authority !== url.hostname && authority !== `${url.hostname}:443`) || address.slice(slash) !== url.pathname) return null;
  const segments = url.pathname.replace(/\/$/, "").split("/").slice(1);
  if (segments.length !== 3) return null;
  const dashboard = allowDashboard && url.hostname === "my.greenhouse.io";
  const [board, externalId] = [segments[dashboard ? 1 : 0], segments[2]];
  if (segments[dashboard ? 0 : 1] !== "jobs" || !/^[a-z0-9_-]{1,100}$/.test(board) || !/^[1-9][0-9]{0,14}$/.test(externalId)) return null;
  if (dashboard) return { board, externalId, region: null, url: null };
  const region = url.hostname === "job-boards.eu.greenhouse.io" ? "eu" : ["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(url.hostname) ? "us" : null;
  return region ? { board, externalId, region, url: `${url.origin}/${board}/jobs/${externalId}` } : null;
}
