/* Supported portal hosts for user-directed posting imports.
   Shared by the import-job edge function and the browser import service so
   both enforce the same rule: only HTTPS to a supported portal host, with no
   credentials and no non-default port. Everything else (localhost, private or
   reserved destinations, arbitrary sites) fails closed and falls back to the
   user opening the posting themselves. Gated portals (LinkedIn, Naukri) are
   never fetched by the importer; the owner saves a private manual capture. */

/** Hosts that must go through Application setup → Review one exact posting. */
export const EXACT_REVIEW_HOSTS: readonly string[] = ["my.greenhouse.io", "job-boards.eu.greenhouse.io"];

/** Public ATS posting hosts and curated public boards the importer supports. */
const SUPPORTED_HOSTS = new Set([
  "boards.greenhouse.io",
  "job-boards.greenhouse.io",
  "jobs.lever.co",
  "jobs.eu.lever.co",
  "jobs.ashbyhq.com",
  "remoteok.com",
  "weworkremotely.com",
  "himalayas.app",
  "workatastartup.com"
]);

/** Workday employer tenants: <tenant>.wd<number>.myworkdayjobs.com */
const WORKDAY_TENANT = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.wd[0-9]{1,3}\.myworkdayjobs\.com$/;

/** Gated portals that are never fetched: only direct posting links may be
 *  saved privately, and the details are entered by the owner. */
export function isGatedPortalHost(host: string): boolean {
  const h = normalizeImportHost(host);
  return /(^|\.)linkedin\.com$/.test(h) || /(^|\.)naukri\.com$/.test(h);
}

export function normalizeImportHost(host: string): string {
  return (host ?? "").trim().toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
}

export function isSupportedImportHost(host: string): boolean {
  const h = normalizeImportHost(host);
  if (!h) return false;
  return SUPPORTED_HOSTS.has(h) || WORKDAY_TENANT.test(h);
}

/** True when this URL is an allowed public posting destination. Scheme,
 *  credentials and port are checked here so every redirect hop re-validates
 *  the whole destination, not just the host name. */
export function isSupportedImportUrl(raw: string | URL): boolean {
  let url: URL;
  try { url = raw instanceof URL ? raw : new URL(raw); } catch { return false; }
  if (url.protocol !== "https:") return false;
  if (url.username || url.password) return false;
  if (url.port && url.port !== "443") return false;
  return isSupportedImportHost(url.hostname);
}

/** Generic import destination: supported host and NOT a link that must go
 *  through the exact-posting review flow (those are routed before fetching). */
export function isGenericImportDestination(url: URL): boolean {
  if (!isSupportedImportUrl(url)) return false;
  return !EXACT_REVIEW_HOSTS.includes(normalizeImportHost(url.hostname));
}
