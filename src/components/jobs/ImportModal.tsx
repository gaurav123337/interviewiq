/* Platform import modal — paste public posting links from supported portals */

import { useState } from "react";
import type { JobPosting } from "../../types";
import { getSupabaseClient } from "../../services/cloud";
import { CONFIG } from "../../config";
import { toast } from "../../toast";
import { btnGhost, btnPrimary, btnSm, Chip, Modal } from "../ui";
import { importFromUrlWithFallback, sourceLabel, splitJobUrls, type ImportListOutcome } from "../../services/importJob";
import { needsGreenhouseExactReview, parseGreenhousePostingUrl } from "../../../supabase/functions/_shared/greenhousePostingUrl";
import { parseManualCaptureUrl } from "../../../supabase/functions/_shared/manualCaptureUrl";
import { addImportedJob, listJobs } from "../../services/jobs";
import { decodeHtml } from "../../util";

const SAMPLE_IMPORT_URLS = [
  "https://jobs.ashbyhq.com/notion/f1f9e19d-cbf3-49eb-9824-d04adf2e3d75",
  "https://jobs.ashbyhq.com/notion/72532ca0-eb7d-4d9e-b982-50f52614fca9"
];

interface Props {
  onClose: () => void;
  onImported: (jobs: JobPosting[]) => void;
  /** Kept for Jobs.tsx compatibility; importing never auto-opens the queue. */
  onApplyQueue?: (jobs: JobPosting[]) => void;
  onReviewExact?: (url: string) => void;
  onReviewManual?: (url: string) => void;
}

export function ImportModal({ onClose, onImported, onReviewExact, onReviewManual }: Props) {
  const [url, setUrl] = useState("");
  const [results, setResults] = useState<{ url: string; job: JobPosting | null; error: string | null }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const input = url.trim();
  const exactShortcut = !!onReviewExact && splitJobUrls(input).length === 1 && needsGreenhouseExactReview(input) && !!parseGreenhousePostingUrl(input, true);
  const manualShortcut = !!onReviewManual && splitJobUrls(input).length === 1 && !!parseManualCaptureUrl(input);

  const preview = async () => {
    if (exactShortcut && onReviewExact) { onReviewExact(input); onClose(); return; }
    if (manualShortcut && onReviewManual) { onReviewManual(input); onClose(); return; }
    const urls = splitJobUrls(url);
    if (!urls.length) { setError("Paste at least one job link — one per line."); return; }
    setBusy(true);
    setError(null);
    setResults([]);
    try {
      const client = await getSupabaseClient();
      const session = await client?.auth.getSession().catch(() => null);
      const token = session?.data?.session?.access_token ?? undefined;
      const out: { url: string; job: JobPosting | null; error: string | null }[] = [];
      for (const raw of urls) {
        const res: ImportListOutcome = await importFromUrlWithFallback(raw, { supabaseUrl: CONFIG.supabase.url, token, anonKey: CONFIG.supabase.anonKey });
        if (!res.ok) {
          out.push({ url: raw, job: null, error: res.message });
        } else if ("listing" in res && res.listing && res.jobs.length > 0) {
          for (const j of res.jobs) {
            out.push({ url: j.url || raw, job: j, error: null });
          }
        } else if ("jobs" in res && res.jobs.length) {
          out.push({ url: raw, job: res.jobs[0], error: null });
        }
      }
      if (!out.length) setError("Couldn't extract any jobs from that page — try pasting individual job posting URLs.");
      setResults(out);
    } finally {
      setBusy(false);
    }
  };

  const confirm = () => {
    const jobs = results.filter(r => r.job).map(r => r.job!);
    if (!jobs.length) return;
    for (const j of jobs) addImportedJob(j);
    onImported(listJobs());
    toast(`\u2795 Imported ${jobs.length} job${jobs.length === 1 ? "" : "s"} \u2014 now in your match feed`);
    /* Importing only adds the posting to the feed. Nothing is queued,
       marked applied or opened automatically; the apply queue stays opt-in. */
    onClose();
  };

  return (
    <Modal
      onClose={onClose}
      title={"\u2795 Add jobs from platforms"}
      desc="Paste links from supported public portals: Greenhouse, Lever, Ashby, Workday employer sites, or curated public boards. LinkedIn and Naukri posting links are not fetched — use Save as private capture instead. One link per line."
    >
      <div className="flex items-start gap-2">
        <textarea
          className="inp h-24 w-full flex-1"
          placeholder={"Paste job links, one per line:\nhttps://boards.greenhouse.io/company/jobs/12345\nhttps://jobs.ashbyhq.com/company/uuid\nhttps://company.wd1.myworkdayjobs.com/Careers/job/…"}
          value={url}
          onChange={e => { setUrl(e.target.value); setError(null); setResults([]); }}
          spellCheck={false}
        />
        <button className={btnPrimary + btnSm} onClick={() => void preview()} disabled={busy || !url.trim()}>
          {busy ? "\u23F3 Reading\u2026" : exactShortcut ? "Review this exact posting" : manualShortcut ? "Save as private capture" : "\uD83D\uDD0D Preview"}
        </button>
      </div>
      <button
        className="mt-2 text-[11.5px] font-bold text-acctxt underline-offset-2 hover:underline"
        onClick={() => setUrl(SAMPLE_IMPORT_URLS.join("\n"))}
        title="Fill the box with a few real public postings to try the flow"
      >
        {"\u2728"} Try sample links
      </button>

      {busy && <p className="mt-3 text-[12px] text-mut">{"\u23F3"} Reading postings{"\u2026"} (public fetch, rate-limited per site)</p>}
      {manualShortcut && !busy && (
        <p className="mt-2 text-[12px] text-fnt">
          This is a direct LinkedIn or Naukri posting link. InterviewIQ will not fetch it; use <b>Save as private capture</b> to enter the details yourself in Application setup. It stays private, user-provided and unverified, and is never queued or submitted automatically.
        </p>
      )}

      {error && !busy && (
        <div className="mt-3 rounded-xl border border-warn/30 bg-warn/10 p-3.5">
          <p className="text-[12.5px] text-fnt">{"\u2717"} {error}</p>
        </div>
      )}

      {results.length > 0 && !busy && (
        <div className="mt-3 space-y-2">
          {results.map((r, i) => (
            <div key={i} className={`rounded-xl border p-3.5 ${r.job ? "border-line/15 bg-deep/30" : "border-warn/30 bg-warn/10"}`}>
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  {r.job ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2">
                        <Chip tone="co">{sourceLabel(r.job.source)}</Chip>
                        {r.job.remote && <Chip tone="ok">REMOTE</Chip>}
                        {r.job.level && <span className="text-[11px] font-bold uppercase tracking-wider text-mut">{"\u00B7"} {r.job.level}</span>}
                      </div>
                      <div className="mt-1.5 text-[13.5px] font-extrabold text-ink">{decodeHtml(r.job.title)}</div>
                      {r.job.company && <div className="text-[12px] font-bold text-fnt">{r.job.company}</div>}
                      {r.job.location && <div className="text-[11.5px] text-mut">{"\uD83D\uDCCD"} {r.job.location}</div>}
                      {r.job.skills.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {r.job.skills.slice(0, 6).map(s => <Chip key={s} tone="default">{s}</Chip>)}
                        </div>
                      )}
                    </>
                  ) : (
                    <>
                      <p className="text-[12.5px] font-bold text-warn">{"\u2717"} Couldn't read this link</p>
                      <p className="mt-0.5 break-all text-[11.5px] text-fnt">{r.error}</p>
                      <a href={r.url} target="_blank" rel="noopener noreferrer" className="mt-1 inline-block text-[12px] font-bold text-acctxt underline">
                        Open the job page manually {"\u2197"}
                      </a>
                    </>
                  )}
                </div>
                {r.job && (
                  <button
                    className="shrink-0 text-[12px] font-bold text-mut hover:text-ink"
                    onClick={() => setResults(list => list.filter((_, x) => x !== i))}
                    title="Remove from this import"
                  >
                    {"\u2715"}
                  </button>
                )}
              </div>
            </div>
          ))}
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <button
              className={btnPrimary + btnSm}
              onClick={confirm}
              disabled={!results.some(r => r.job)}
            >
              {"\u2795"} Add {results.filter(r => r.job).length} to feed
            </button>
            <button className={btnGhost + btnSm} onClick={() => { setResults([]); setUrl(""); setError(null); }}>
              {"\u21BA"} Start over
            </button>
          </div>
          <p className="mt-1 text-[11px] text-mut">{"The apply button on each job opens its page on the platform \u2014 you complete it there."}</p>
        </div>
      )}
    </Modal>
  );
}
