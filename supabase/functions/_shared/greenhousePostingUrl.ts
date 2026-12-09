export function parseGreenhousePostingUrl(raw: unknown, allowDashboard = false): { board: string; externalId: string; url: string } | null {
  if (typeof raw !== "string" || raw.length > 2048) return null;
  if (allowDashboard === true) {
    // Match the pasted alias before URL normalization can rewrite its path.
    const alias = /^https:\/\/my\.greenhouse\.io\/jobs\/([a-z0-9_-]{1,100})\/([1-9][0-9]{0,14})\/?(?:[?#]|$)/.exec(raw);
    if (alias) return { board: alias[1], externalId: alias[2], url: `https://job-boards.greenhouse.io/${alias[1]}/jobs/${alias[2]}` };
  }
  let url: URL;
  try { url = new URL(raw); } catch { return null; }
  if (url.protocol !== "https:" || url.port || url.username || url.password || !["boards.greenhouse.io", "job-boards.greenhouse.io"].includes(url.hostname)) return null;
  const match = /^\/([a-z0-9_-]{1,100})\/jobs\/([1-9][0-9]{0,14})\/?$/.exec(url.pathname);
  if (!match) return null;
  return { board: match[1], externalId: match[2], url: `${url.origin}/${match[1]}/jobs/${match[2]}` };
}
