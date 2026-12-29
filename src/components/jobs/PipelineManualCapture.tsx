import { useEffect, useId, useRef, useState } from "react";
import type { ExactPostingPreview, ManualCapture, ManualCaptureInput, PipelineRun } from "../../services/applyPipeline";
import { parseManualCaptureUrl } from "../../../supabase/functions/_shared/manualCaptureUrl";
import { btnGhost, btnPrimary, btnSm, Chip } from "../ui";
import { ExactPostingReview } from "./PipelineExactPosting";
import { suggestManualCaptureFields } from "./manualCaptureHints";

const EMPTY_FORM = { url: "", title: "", company: "", location: "", country: "", description: "", postedAt: "", remote: false };

function targetKeyOf(rawUrl: string): string {
  return parseManualCaptureUrl(rawUrl)?.url ?? "";
}

/* Fields start from the local slug hints (editable, never saved by themselves)
   and reset whenever the link points at a different posting or becomes invalid,
   so a previous posting's draft is never carried over. */
function formForUrl(rawUrl: string) {
  const hints = suggestManualCaptureFields(rawUrl);
  return { ...EMPTY_FORM, url: rawUrl, title: hints.title, company: hints.employer, location: hints.location };
}

/** Private owner-scoped capture for gated portals. Details are user-provided
 *  and unverified; nothing is fetched from the portal and nothing is queued
 *  or submitted until the owner explicitly approves review only. */
export function PipelineManualCapture({ userId, bindingId, agentLabel, busy, canQueue, profileRevision, settingsRevision, answersRevision, initialUrl, onList, onSave, onPreview, onSwitch, onQueue }: {
  userId: string; bindingId: string; agentLabel: string; busy: boolean; canQueue: boolean;
  profileRevision?: number; settingsRevision: number; answersRevision?: number; initialUrl?: string;
  onList: () => Promise<ManualCapture[]>;
  onSave: (input: ManualCaptureInput) => Promise<ManualCapture | null>;
  onPreview: (captureId: string) => Promise<ExactPostingPreview | null>;
  onSwitch: (captureId: string) => Promise<ExactPostingPreview | null>;
  onQueue: (post: ExactPostingPreview, mode: "review" | "auto", approvalId: string) => Promise<PipelineRun | null>;
}) {
  const id = useId();
  const [form, setForm] = useState(() => formForUrl(initialUrl ?? ""));
  const [experience, setExperience] = useState(() => suggestManualCaptureFields(initialUrl ?? "").experience);
  const lastUrlKey = useRef(targetKeyOf(initialUrl ?? ""));
  const [captures, setCaptures] = useState<ManualCapture[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [preview, setPreview] = useState<ExactPostingPreview | null>(null);
  const [previewCaptureId, setPreviewCaptureId] = useState<string | null>(null);
  const [previewing, setPreviewing] = useState<string | null>(null);
  const saving = useRef(false);
  const alive = useRef(true);

  useEffect(() => {
    alive.current = true;
    let current = true;
    void onList().then(items => { if (current) setCaptures(items); }, () => { if (current) setListError("Private captures could not be loaded. Reload the pipeline."); });
    return () => { current = false; alive.current = false; };
    // List only when the selected computer changes; saves update the list in place.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userId, bindingId]);

  const target = parseManualCaptureUrl(form.url);
  const update = (key: keyof typeof EMPTY_FORM) => (value: string | boolean) => { setForm(previous => ({ ...previous, [key]: value })); setFormError(null); setMessage(null); };
  const updateUrl = (value: string) => {
    const key = targetKeyOf(value);
    setFormError(null); setMessage(null);
    if (key === lastUrlKey.current) { setForm(previous => ({ ...previous, url: value })); return; }
    lastUrlKey.current = key;
    setExperience(suggestManualCaptureFields(value).experience);
    setForm(formForUrl(value));
    setPreview(null);
  };
  const addExperience = () => {
    if (!experience) return;
    setForm(previous => ({ ...previous, description: previous.description.trim() ? `${previous.description.trimEnd()}\n${experience}` : experience }));
    setFormError(null); setMessage(null);
  };

  async function save() {
    if (saving.current || busy) return;
    if (!target) { setFormError("Paste the direct HTTPS link to one LinkedIn or Naukri posting, not a search page."); return; }
    if (!form.title.trim() || !form.company.trim()) { setFormError("Enter the posting title and employer you saw on the original site."); return; }
    saving.current = true; setFormError(null); setMessage(null);
    try {
      const saved = await onSave({
        url: target.url, title: form.title, company: form.company,
        ...(form.location.trim() ? { location: form.location } : {}),
        ...(form.country.trim() ? { country: form.country } : {}),
        ...(form.description.trim() ? { description: form.description } : {}),
        ...(form.postedAt ? { postedAt: `${form.postedAt}T00:00:00.000Z` } : {}),
        remote: form.remote
      });
      if (saved && alive.current) {
        setCaptures(previous => [saved, ...(previous ?? []).filter(row => row.id !== saved.id)]);
        setMessage("Private capture saved. Nothing was queued or submitted.");
        setPreview(null);
      }
    } finally { saving.current = false; }
  }

  async function openPreview(capture: ManualCapture) {
    if (busy || previewing) return;
    setPreviewing(capture.id); setMessage(null);
    try {
      const result = await onPreview(capture.id);
      if (result && alive.current) { setPreview(result); setPreviewCaptureId(capture.id); }
    } finally { if (alive.current) setPreviewing(null); }
  }

  return <section className="rounded-xl border border-line/10 p-4" aria-label="Private manual capture for Naukri or LinkedIn">
    <h4 className="text-base font-bold">Private manual capture for Naukri or LinkedIn</h4>
    <p className="mt-1 text-sm text-fnt">Paste one direct Naukri or LinkedIn posting link and enter the details you see on the original site. The capture stays private to your account, is user-provided and unverified, and is never fetched by InterviewIQ. Saving or previewing never queues or submits an application.</p>
    <form className="mt-2 space-y-2" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label htmlFor={`${id}-url`} className="block text-sm">Naukri or LinkedIn posting URL
        <input id={`${id}-url`} className="inp mt-1 block w-full" type="url" required maxLength={2048} value={form.url} disabled={busy} onChange={event => updateUrl(event.target.value)} />
      </label>
      {form.url.trim() && !target && <p className="text-sm text-warn">Paste the direct link to one posting (linkedin.com/jobs/view/… or naukri.com/job-listings-…), not a search or listing page.</p>}
      {!!experience && target && <p className="text-xs text-mut">From the link's own address only (nothing was fetched): <span className="font-semibold">{experience}</span>{(form.title || form.company) && " · the fields below are editable suggestions, not verified details that a portal confirmed."}</p>}
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-sm">Posting title<input className="inp mt-1 block w-full" aria-label="Manual capture title" maxLength={500} required value={form.title} disabled={busy} onChange={event => update("title")(event.target.value)} /></label>
        <label className="text-sm">Employer<input className="inp mt-1 block w-full" aria-label="Manual capture employer" maxLength={500} required value={form.company} disabled={busy} onChange={event => update("company")(event.target.value)} /></label>
        <label className="text-sm">Location<input className="inp mt-1 block w-full" aria-label="Manual capture location" maxLength={500} value={form.location} disabled={busy} onChange={event => update("location")(event.target.value)} /></label>
        <label className="text-sm">Country<input className="inp mt-1 block w-full" aria-label="Manual capture country" maxLength={100} placeholder="e.g. IN or India" value={form.country} disabled={busy} onChange={event => update("country")(event.target.value)} /></label>
        <label className="text-sm">Publication date<input className="inp mt-1 block w-full" aria-label="Manual capture posting date" type="date" value={form.postedAt} disabled={busy} onChange={event => update("postedAt")(event.target.value)} /></label>
        <label className="flex items-center gap-2 self-end text-sm"><input type="checkbox" checked={form.remote} disabled={busy} onChange={event => update("remote")(event.target.checked)} /> Remote</label>
      </div>
      <label className="block text-sm">Description (optional)<textarea className="inp mt-1 block min-h-20 w-full" aria-label="Manual capture description" maxLength={50000} value={form.description} disabled={busy} onChange={event => update("description")(event.target.value)} /></label>
      {!!experience && target && <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={btnGhost + btnSm} disabled={busy} onClick={addExperience}>Add experience to description</button>
        <span className="text-xs text-mut">Adds it as plain text you can edit. It is never treated as a requirement or a verified fact.</span>
      </div>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="submit" className={btnGhost + btnSm} disabled={busy || !form.url.trim() || !form.title.trim() || !form.company.trim()}>Save private capture</button>
        <span className="text-xs text-mut">Nothing is fetched from the portal. Leave a field blank if you cannot see it; unknown values never pass a hard filter.</span>
      </div>
    </form>
    {formError && <p role="alert" className="mt-2 text-sm text-warn">{formError}</p>}
    {message && <p role="status" className="mt-2 text-sm text-fnt">{message}</p>}
    {listError && <p role="alert" className="mt-2 text-sm text-warn">{listError}</p>}
    <div className="mt-4 space-y-2 border-t border-line/10 pt-3">
      <h5 className="font-bold">Your private captures</h5>
      {captures === null && !listError && <p className="text-sm text-mut">Loading your captures…</p>}
      {captures?.length === 0 && <p className="text-sm text-mut">No private captures yet.</p>}
      {!!captures?.length && <ul className="space-y-2">{captures.map(capture => <li key={capture.id} className="rounded-lg border border-line/10 p-3 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <Chip tone="default">{capture.portal === "linkedin" ? "LinkedIn" : "Naukri"}</Chip>
          <span className="text-xs text-mut">User-provided · unverified</span>
        </div>
        <p className="mt-1 font-semibold">{capture.title} · {capture.company}{capture.location ? ` · ${capture.location}` : ""}</p>
        <p className="break-all text-xs text-mut">{capture.jobUrl}</p>
        <p className="text-xs text-mut">Posting version: {capture.version} · Published: {capture.postedAt ? new Date(capture.postedAt).toLocaleDateString() : "Unknown"}{capture.country ? ` · Country: ${capture.country}` : ""}</p>
        <div className="mt-2 flex flex-wrap gap-2">
          <a className={btnGhost + btnSm} href={capture.jobUrl} target="_blank" rel="noopener noreferrer">View original posting</a>
          <button type="button" className={btnPrimary + btnSm} disabled={busy || !!previewing || !canQueue} onClick={() => void openPreview(capture)}>{previewing === capture.id ? "Previewing…" : "Preview match"}</button>
        </div>
      </li>)}</ul>}
    </div>
    {preview && <div className="mt-3 rounded-lg border border-line/15 bg-deep/30 p-3" aria-label="Manual capture preview">
      <ExactPostingReview key={`${preview.id}:${preview.version}:${preview.state}:${preview.needsExactSwitch}:${preview.profileRevision}:${preview.settingsRevision}:${preview.answersRevision}`}
        post={preview} agentLabel={agentLabel} busy={busy} canQueue={canQueue} profileRevision={profileRevision} settingsRevision={settingsRevision} answersRevision={answersRevision}
        onSwitch={async () => {
          if (!previewCaptureId) return null;
          const next = await onSwitch(previewCaptureId);
          if (next && alive.current) setPreview(next);
          return next;
        }}
        onQueue={async (post, mode, approvalId) => { const run = await onQueue(post, mode, approvalId); if (run) setPreview(null); return run; }} />
    </div>}
  </section>;
}
