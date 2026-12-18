import { parseGreenhousePostingUrl } from "./greenhousePostingUrl.ts";
import { greenhouseCountry, resolveGreenhouseCountry } from "./greenhouseCountry.ts";
import { stripHtml } from "./importPage.ts";
import { readBodyText, safeFetch } from "./safeFetch.ts";

const API = "https://boards-api.greenhouse.io/v1/boards";

function text(value: unknown, max: number): string {
  return typeof value === "string" ? stripHtml(stripHtml(value)).slice(0, max) : "";
}

export class ExactGreenhouseError extends Error {
  readonly status: number;
  constructor(message: string, status: number) { super(message); this.status = status; }
}

export async function loadExactGreenhouse(raw: string, request = safeFetch) {
  const target = parseGreenhousePostingUrl(raw, true);
  if (!target) throw new ExactGreenhouseError("Paste the direct HTTPS link to one Greenhouse job posting.", 400);
  const options = { timeoutMs: 8000, maxRedirects: 0, allowDestination: (url: URL) => url.origin === "https://boards-api.greenhouse.io" };
  const boardUrl = `${API}/${target.board}`;
  async function get(url: string, limit: number, timeoutMs = 8000): Promise<Record<string, unknown>> {
    let response: Response;
    try { response = await request(url, { ...options, timeoutMs }); }
    catch { throw new ExactGreenhouseError("Greenhouse could not be reached safely. Open the posting manually.", 502); }
    if (!response.ok) throw new ExactGreenhouseError("The Greenhouse posting is closed or unavailable. Open it manually to check.", response.status === 404 || response.status === 410 ? 404 : 502);
    try {
      const data = JSON.parse(await readBodyText(response, limit));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error();
      return data;
    } catch { throw new ExactGreenhouseError("Greenhouse returned an unreadable posting.", 502); }
  }
  const data = await get(`${boardUrl}/jobs/${target.externalId}`, 300_000);
  // Even when the input was an alias, the provider must attest a public posting URL.
  const canonical = parseGreenhousePostingUrl(data.absolute_url);
  if (!canonical || String(data.id) !== target.externalId || canonical.board !== target.board || canonical.externalId !== target.externalId
    || (target.region !== null && target.region !== canonical.region)) {
    throw new ExactGreenhouseError("Greenhouse returned a different posting identity.", 502);
  }
  const title = text(data.title, 200);
  if (!title) throw new ExactGreenhouseError("The posting has no title and cannot be imported safely.", 422);
  const company = text(data.company_name, 200) || text((await get(boardUrl, 180_000)).name, 200);
  if (!company) throw new ExactGreenhouseError("The posting has no verified employer name.", 422);
  const location = text((data.location as { name?: unknown } | null)?.name, 200);
  /* A country is optional evidence, never an import precondition. Only the
     provider's explicit field or an attested board-office hierarchy may supply
     it; an enrichment failure leaves it unknown and keeps the preview honest. */
  let country = greenhouseCountry(data.country, true);
  if (!country && location) {
    try {
      country = await resolveGreenhouseCountry(location, data.offices, officeId =>
        get(`${boardUrl}/offices/${officeId}`, 64_000, 4000));
    } catch { country = null; }
  }
  // Preserve paragraph/list boundaries for the verified requirement parser.
  const description = typeof data.content === "string" ? data.content
    .replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<\/(?:p|li|section|div|h[1-6])\s*>|<br\s*\/?>/gi, "\n")
    .split(/\r?\n/).map(stripHtml).filter(Boolean).join("\n") : "";
  if (description.length > 50_000) throw new ExactGreenhouseError("The posting is too long to review safely without losing requirements. Open it manually.", 422);
  const published = typeof data.first_published === "string" && /^\d{4}-\d{2}-\d{2}T/.test(data.first_published) ? Date.parse(data.first_published) : NaN;
  return {
    board: target.board, externalId: target.externalId,
    job: { jobUrl: canonical.url, title, company, description, location, ...(country ? { country } : {}),
      remote: /^remote\b/i.test(location), postedAt: Number.isFinite(published) ? new Date(published).toISOString() : null,
      source: "greenhouse", externalId: target.externalId }
  };
}
