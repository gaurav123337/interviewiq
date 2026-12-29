/* Phase 2 — platform job import (Lane B: user-directed public URLs).
   The user pastes a job link from a supported public portal host; we fetch
   ONLY the public posting page at their direction, normalize it into a
   JobPosting the existing matcher + feed can consume, and hand the apply
   back to the platform's own page. Unsupported hosts and gated portals
   (LinkedIn, Naukri) are never fetched: they fail closed and offer manual
   entry. Never login-gated data, never automated submissions, no credential
   storage. The core here is pure and testable; network lives behind a small
   injectable fetcher. */

import type { JobPosting } from "../types";
import { needsGreenhouseExactReview, parseGreenhousePostingUrl } from "../../supabase/functions/_shared/greenhousePostingUrl";
import { isSupportedImportUrl } from "../../supabase/functions/_shared/importHosts";
import { parseManualCaptureUrl } from "../../supabase/functions/_shared/manualCaptureUrl";
import { extractSkillNames } from "./resume";
/* the pure extraction/robots helpers are shared with the import-job edge
   function — one tested copy, exercised by this client suite */
import { extractFromJsonLd, parseMeta, robotsAllows, stripHtml, type RawJobPage } from "../../supabase/functions/_shared/importPage";
/* re-exported so the shared extraction helpers stay part of this service's
   public surface (the client suite + consumers import them from here) */
export { extractFromJsonLd, parseMeta, robotsAllows, stripHtml, type RawJobPage } from "../../supabase/functions/_shared/importPage";

/* ------------------------------------------------------------------ */
/* Platform detection                                                  */
/* ------------------------------------------------------------------ */

export interface PlatformInfo {
  /** Storage-level source id (e.g. "naukri", "linkedin", "other"). */
  id: string;
  /** Human label shown in the UI. */
  label: string;
  host: string;
}

const PLATFORMS: { id: string; label: string; hosts: RegExp }[] = [
  { id: "naukri", label: "Naukri", hosts: /(^|\.)naukri\.com$/ },
  { id: "linkedin", label: "LinkedIn", hosts: /(^|\.)linkedin\.com$/ },
  { id: "indeed", label: "Indeed", hosts: /(^|\.)indeed\.(com|co\.uk|de|fr|in|ca|au)$/ },
  { id: "glassdoor", label: "Glassdoor", hosts: /(^|\.)glassdoor\.(com|co\.in|ca|de|fr)$/ }
];

/** Recognize the platform from a URL. Returns null for non-http(s) URLs;
    unknown sites fall back to { id: "other", label: "Job page" }. */
export function platformFromUrl(raw: string): PlatformInfo | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return null;
  const host = u.hostname.replace(/^www\./, "");
  for (const p of PLATFORMS) if (p.hosts.test(host)) return { id: p.id, label: p.label, host };
  return { id: "other", label: "Job page", host };
}

/** Human label for any feed source (native + imported). */
const SOURCE_LABELS: Record<string, string> = {
  greenhouse: "Greenhouse",
  ashby: "Ashby",
  lever: "Lever",
  rss: "RSS",
  remoteok: "RemoteOK",
  seed: "Sample",
  "imported:naukri": "Naukri",
  "imported:linkedin": "LinkedIn",
  "imported:indeed": "Indeed",
  "imported:glassdoor": "Glassdoor",
  "imported:other": "company page"
};

export const sourceLabel = (s: string): string =>
  SOURCE_LABELS[s] ?? (s.startsWith("imported:") ? s.slice("imported:".length) : s);

/** Describe what this Jobs surface can do. A feed's provider is not execution authority. */
export function postingCapabilityLabel(source: string, url: string, rejected = false): string {
  if (source === "seed") return "Sample posting · No submission";
  if (source.startsWith("imported:")) return "Saved link · Manual review on original site · No submission from this list";
  const posting = source === "greenhouse" ? parseGreenhousePostingUrl(url) : null;
  if (rejected) return "Public feed · View original · Not eligible for approval";
  if (posting?.region === "eu") return "Public feed · Greenhouse EU · Exact preview · Manual review only · No automatic submission";
  if (posting) return "Public feed · Exact preview · Manual review · Auto-submit requires separate permission";
  return "Public feed · View original · No exact approval or submission from this listing";
}

/* ------------------------------------------------------------------ */
/* Source trust badges — why you can (or can't) trust a posting        */
/* ------------------------------------------------------------------ */

export interface SourceTrust {
  /** Short chip label, e.g. "Official ATS". */
  label: string;
  /** Icon shown next to the source chip on feed cards. */
  icon: string;
  /** Tooltip explaining the trust level honestly. */
  title: string;
}

/** Trust tier for any feed source: ATS boards are pulled from the
    company's own system, RSS feeds are published by the board itself,
    RemoteOK comes from their official API, and imported jobs are links
    the user pasted themselves. */
export function trustOf(source: string): SourceTrust {
  if (source === "greenhouse" || source === "ashby" || source === "lever") {
    return {
      label: "Official ATS",
      icon: "🛡️",
      title: "Pulled from the company's own application system (Greenhouse/Ashby/Lever) — the posting is the employer's own."
    };
  }
  if (source === "remoteok") {
    return {
      label: "Official API",
      icon: "🛡️",
      title: "Pulled from RemoteOK's official public API — RemoteOK vets the companies it lists."
    };
  }
  if (source === "rss") {
    return {
      label: "Curated feed",
      icon: "📡",
      title: "Published via a public RSS feed from a vetted board (We Work Remotely, Himalayas) — the board screens the postings, but details come from the feed itself."
    };
  }
  if (source === "seed") {
    return {
      label: "Sample",
      icon: "🧪",
      title: "Example posting shown until the live feed loads — not a real opening. Refresh (signed in) or wait for the scheduled fetch to replace it."
    };
  }
  if (source.startsWith("imported:")) {
    return {
      label: "You added",
      icon: "🔗",
      title: "Imported from a link you pasted — we read the public page, but you're the one vouching for it."
    };
  }
  return { label: "Feed", icon: "🌐", title: "Pulled from a configured job source." };
}

/* ------------------------------------------------------------------ */
/* Region-aware platform ordering                                      */
/* ------------------------------------------------------------------ */

/** Sort rank for a platform given the profile location: India → Naukri
    first; elsewhere → LinkedIn/Indeed first. Unknown platforms rank last. */
export function sourcePriority(location: string): Record<string, number> {
  const loc = (location ?? "").toLowerCase();
  const india = /india|bengaluru|mumbai|delhi|gurgaon|gurugram|pune|hyderabad|chennai|kolkata|noida|ahmedabad/.test(loc);
  return india
    ? { "imported:naukri": 0, "imported:linkedin": 1, "imported:indeed": 2, "imported:glassdoor": 3 }
    : { "imported:linkedin": 0, "imported:indeed": 1, "imported:naukri": 2, "imported:glassdoor": 3 };
}

/* ------------------------------------------------------------------ */
/* Multi-URL input — one per line (or comma separated)                 */
/* ------------------------------------------------------------------ */

/** Split a paste of multiple job links into clean, deduped URLs. */
export function splitJobUrls(text: string): string[] {
  /* First pass: split on newlines and commas */
  const raw = text.split(/[\n,]/).map(s => s.trim()).filter(Boolean);
  /* Second pass: rejoin broken URLs — if a line doesn't start with http,
     append it to the previous line (textarea wrap artifact) */
  const joined: string[] = [];
  for (const part of raw) {
    if (/^https?:\/\//i.test(part)) {
      joined.push(part);
    } else if (joined.length) {
      joined[joined.length - 1] += part;
    }
  }
  return [...new Set(joined)];
}

/* ------------------------------------------------------------------ */
/* HTML helpers + robots.txt — shared with the edge function           */
/* (see ../../supabase/functions/_shared/importPage.ts)                */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Fetching — polite + rate-limited (per host)                         */
/* ------------------------------------------------------------------ */

const lastFetch = new Map<string, number>();
export const MIN_FETCH_INTERVAL_MS = 1500;

export async function fetchWithRateLimit(url: string, fetcher: (u: string) => Promise<Response>): Promise<Response> {
  const host = new URL(url).hostname;
  const last = lastFetch.get(host) ?? 0;
  const wait = MIN_FETCH_INTERVAL_MS - (Date.now() - last);
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  const res = await fetcher(url);
  lastFetch.set(host, Date.now());
  return res;
}

/* ------------------------------------------------------------------ */
/* Normalization → JobPosting                                          */
/* ------------------------------------------------------------------ */

function guessLevel(title: string): string | null {
  const t = title.toLowerCase();
  if (/(intern|graduate|entry.level|apprentice|junior|jr\.?|early.career)/.test(t)) return "junior";
  if (/(staff|principal|distinguished|fellow|chief.architect)/.test(t)) return "principal";
  if (/(director|vp|vice.president|cto|head of|lead|tech.lead|engineering.manager|manager)/.test(t)) return "lead";
  if (/(senior|sr\.?|5\+|6\+|7\+)/.test(t)) return "senior";
  return "mid";
}

/** Stable 8-hex hash — the external id for imported jobs. */
export function stableHash(s: string): string {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16).padStart(8, "0");
}

/** Build a feed-ready JobPosting from an extracted page. Pure + testable. */
export function normalizeImportedJob(platform: PlatformInfo, page: RawJobPage, sourceUrl: string): JobPosting {
  const title = (page.title ?? "").trim();
  const company = (page.company ?? "").trim();
  const location = (page.location ?? "").trim();
  const description = (page.description ?? "").slice(0, 6000);
  const text = `${title}\n${company}\n${location}\n${description}`;
  const url = page.applyUrl ?? sourceUrl;
  return {
    id: `imported:${platform.id}:${stableHash(url)}`,
    source: `imported:${platform.id}`,
    externalId: stableHash(url),
    title: title || "Untitled role",
    company,
    location,
    remote: /remote|hybrid/i.test(`${location} ${description}`),
    description,
    url,
    skills: extractSkillNames(text).slice(0, 14),
    level: guessLevel(title),
    salary: null,
    companySize: null,
    postedAt: null
  };
}

/* ------------------------------------------------------------------ */
/* Orchestration — direct public fetch, then the edge-function path    */
/* ------------------------------------------------------------------ */

export type ImportOutcome =
  | { ok: true; job: JobPosting }
  | { ok: false; reason: "invalid-url" | "blocked" | "network" | "empty"; message: string };

export type ImportListOutcome =
  | { ok: true; jobs: JobPosting[]; listing: boolean }
  | { ok: false; reason: "invalid-url" | "blocked" | "network" | "empty"; message: string };

/** Fetch a public posting page (direct, browser-side). CORS-blocked
    sites fail gracefully — the edge function path handles those. */
const exactReviewRequired = { ok: false, reason: "blocked", message: "Use Jobs → Application setup → Review one exact posting for this Greenhouse link. No page was fetched or queued." } as const;
const manualCaptureRequired = (portal: "linkedin" | "naukri") => ({ ok: false, reason: "blocked", manualCapture: true as const,
  message: `InterviewIQ does not fetch ${portal === "naukri" ? "Naukri" : "LinkedIn"} postings. Use Jobs → Application setup → Private manual capture for Naukri or LinkedIn to enter the details yourself. No page was fetched or queued.` } as const);
/** Same host policy the edge function enforces, checked before any fetch so
 *  the browser never contacts an unsupported destination either. */
export const unsupportedHostRequired = { ok: false, reason: "blocked", unsupportedHost: true as const,
  message: "This link is not from a supported public job portal, so InterviewIQ did not fetch it. Open the posting in your browser and paste the details, or use a supported Greenhouse, Lever, Ashby, Workday or public board link." } as const;

export async function importFromUrl(rawUrl: string, fetcher: (u: string) => Promise<Response> = (u) => fetch(u, { credentials: "omit", redirect: "error" })): Promise<ImportOutcome> {
  if (needsGreenhouseExactReview(rawUrl)) return exactReviewRequired;
  const gated = parseManualCaptureUrl(rawUrl);
  if (gated) return manualCaptureRequired(gated.portal);
  const platform = platformFromUrl(rawUrl);
  if (!platform) return { ok: false, reason: "invalid-url", message: "Enter a valid job URL (https://…)" };
  if (!isSupportedImportUrl(rawUrl)) return unsupportedHostRequired;
  let allows = true;
  try {
    const robotsUrl = new URL("/robots.txt", rawUrl).toString();
    const r = await fetcher(robotsUrl);
    if (r.ok) allows = robotsAllows(await r.text(), new URL(rawUrl).pathname);
  } catch { /* robots fetch blocked (CORS) — edge function enforces server-side */ }
  if (!allows) {
    return { ok: false, reason: "blocked", message: "This site's robots.txt doesn't allow automated fetching — open the job page manually instead." };
  }
  try {
    const res = await fetchWithRateLimit(rawUrl, fetcher);
    if (!res.ok) {
      return { ok: false, reason: "network", message: `The page returned HTTP ${res.status} — open it manually instead.` };
    }
    const html = await res.text();
    const ld = extractFromJsonLd(html);
    const meta = parseMeta(html);
    const title = ld?.title ?? meta.get("og:title") ?? html.match(/<title[^>]*>([^<]*)<\/title>/i)?.[1] ?? "";
    const description = ld?.description ?? meta.get("og:description") ?? meta.get("description") ?? stripHtml(html).slice(0, 2000);
    const job = normalizeImportedJob(platform, {
      title,
      company: ld?.company ?? meta.get("og:site_name"),
      location: ld?.location,
      description,
      applyUrl: ld?.applyUrl
    }, rawUrl);
    if (!job.title || job.title === "Untitled role") {
      return { ok: false, reason: "empty", message: "Couldn't read the posting from that page — open it manually instead." };
    }
    /* Detect listing/search pages that only return generic metadata */
    const LISTING_TITLES = /^(linkedin|naukri|indeed|glassdoor|monster|shake job|job search|jobs near|all jobs|browse|find jobs|search)/i;
    if (LISTING_TITLES.test(job.title) && !job.description?.slice(0, 200).includes("Responsibilities") && !job.description?.slice(0, 200).includes("Requirements")) {
      return { ok: false, reason: "empty", message: "This looks like a listing/search page. Click on an individual job posting and paste that URL instead." };
    }
    return { ok: true, job };
  } catch {
    return { ok: false, reason: "network", message: "Couldn't fetch this page from the app (the site blocks cross-origin reads) — open it manually and paste the details." };
  }
}

/** Full import: try the import-job Edge Function first (server-side, no
    CORS, robots-enforced), then fall back to the direct public fetch.
    Returns multiple jobs when the URL is a listing/search page.
    Works without sign-in by using the Supabase anon key. */
export async function importFromUrlWithFallback(rawUrl: string, ctx: { supabaseUrl?: string; token?: string; anonKey?: string; fetcher?: (u: string) => Promise<Response> } = {}): Promise<ImportListOutcome> {
  if (needsGreenhouseExactReview(rawUrl)) return exactReviewRequired;
  const gated = parseManualCaptureUrl(rawUrl);
  if (gated) return manualCaptureRequired(gated.portal);
  const platform = platformFromUrl(rawUrl);
  if (!platform) return { ok: false, reason: "invalid-url", message: "Enter a valid job URL (https://…)" };
  if (!isSupportedImportUrl(rawUrl)) return unsupportedHostRequired;
  /* Try the edge function: prefer user token, fall back to anon key */
  const auth = ctx.token || ctx.anonKey;
  if (ctx.supabaseUrl && auth) {
    try {
      const res = await fetch(`${ctx.supabaseUrl}/functions/v1/import-job`, {
        method: "POST",
        headers: { Authorization: `Bearer ${auth}`, "Content-Type": "application/json" },
        body: JSON.stringify({ url: rawUrl })
      });
      const body = await res.json().catch(() => ({}));
      /* A blocked/unsupported destination fails closed: no client fallback
         may retry an unsupported host or a portal that refused access. */
      if (body?.manualCapture === true) return manualCaptureRequired(body.portal === "naukri" ? "naukri" : "linkedin");
      if (body?.unsupportedHost === true) return unsupportedHostRequired;
      if ([403, 422].includes(res.status)) return { ok: false, reason: "blocked", message: typeof body?.error === "string" ? body.error : "This link could not be imported — open it manually instead." };
      if (res.ok && body?.ok) {
        // Listing page: multiple jobs returned
        if (body.listing && Array.isArray(body.jobs)) {
          const jobs = body.jobs
            .map((j: RawJobPage) => normalizeImportedJob(platform, j, rawUrl))
            .filter((j: JobPosting) => j.title && j.title !== "Untitled role");
          if (jobs.length > 0) return { ok: true, jobs, listing: true };
        }
        // Single job
        const job = normalizeImportedJob(platform, body.job as RawJobPage, rawUrl);
        if (job.title && job.title !== "Untitled role") return { ok: true, jobs: [job], listing: false };
      }
    } catch { /* edge function unreachable — fall through to direct */ }
  }
  // Client-side fallback: single job (the host allowlist was already checked)
  const result = await importFromUrl(rawUrl, ctx.fetcher);
  if (result.ok) return { ok: true, jobs: [result.job], listing: false };
  return result;
}

/** Exact pipeline import has no guest or browser fallback. An older Edge
    response cannot masquerade as an owned posting snapshot. */
export async function importExactPosting(client: Pick<import("@supabase/supabase-js").SupabaseClient, "functions">, url: string, token: string, signal: AbortSignal) {
  const { data, error } = await client.functions.invoke("import-job", {
    body: { url, mode: "exact-greenhouse" }, headers: { Authorization: `Bearer ${token}` }, signal
  });
  if (error) {
    const context = (error as { context?: unknown }).context;
    const reply = context instanceof Response ? await context.json().catch(() => null) : null;
    throw new Error(typeof reply?.error === "string" ? reply.error : "Exact posting import is unavailable. No job was queued.");
  }
  if (data?.ok !== true || typeof data.posting?.id !== "string" || !Number.isInteger(data.posting?.version)) {
    throw new Error("Exact posting import is unavailable. No job was queued.");
  }
  return { id: data.posting.id as string, version: data.posting.version as number };
}
