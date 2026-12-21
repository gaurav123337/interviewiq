/* Gated portal posting identity (Naukri, LinkedIn), shared by the browser
   control plane and tests. Mirrors public.apply_pipeline_manual_identity in
   SQL: only direct posting paths are accepted; tracking attributes are
   stripped and never stored. No fetch or session is ever attempted here. */

export type ManualCapturePortal = "linkedin" | "naukri";

export interface ManualCaptureTarget {
  portal: ManualCapturePortal;
  externalId: string;
  /** Canonical posting URL stored with the private capture. */
  url: string;
}

const LINKEDIN = /^https:\/\/(?:www\.)?linkedin\.com(?::443)?\/jobs\/view\/(?:[a-z0-9][a-z0-9-]*-)?([1-9][0-9]{0,19})\/?$/i;
const NAUKRI = /^https:\/\/(?:www\.)?naukri\.com(?::443)?\/(job-listings-[a-z0-9][a-z0-9-]*-([0-9]{8,20}))\/?$/i;

export function parseManualCaptureUrl(raw: unknown): ManualCaptureTarget | null {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (!value || value.length > 2048 || /[\s\\\u0000-\u001f\u007f]/.test(value)) return null;
  // Mirror the SQL: strip query/fragment before matching so tracking never
  // becomes part of the posting identity.
  const path = value.split(/[?#]/, 1)[0];
  const linkedin = LINKEDIN.exec(path);
  if (linkedin) {
    return { portal: "linkedin", externalId: linkedin[1], url: `https://www.linkedin.com/jobs/view/${linkedin[1]}` };
  }
  const naukri = NAUKRI.exec(path);
  if (naukri) {
    return { portal: "naukri", externalId: naukri[2], url: `https://www.naukri.com/${naukri[1]}` };
  }
  return null;
}
