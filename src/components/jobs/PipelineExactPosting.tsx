import { useId, useRef, useState } from "react";
import type { ExactPostingPreview, PipelineRun } from "../../services/applyPipeline";
import { btnGhost, btnPrimary, btnSm, Chip } from "../ui";

const REASONS: Record<string, string> = {
  confirmed_profile_required: "Confirm your résumé facts in Application setup before matching.",
  approved_resume_required: "Approve the exact résumé you want to use.",
  confirmed_skills_required: "No confirmed skills could be matched. Check your profile and the posting.",
  posting_age_unknown_or_stale: "The posting date is unknown or outside your age limit. Check the original posting.",
  role_filter: "The title does not match your saved roles.",
  location_filter: "The location does not match your preferences.",
  country_filter: "The country is unknown or outside your preferences.",
  excluded_company: "This company is excluded by your preferences.",
  below_threshold: "The confirmed skill match is below your threshold.",
  confirmed_role_required: "Add or confirm your target roles first.",
  confirmed_locations_required: "Add or confirm your target locations first.",
  salary_unknown_or_below_minimum: "The salary is unknown or below your stated minimum.",
  work_authorization_unconfirmed: "Work authorization for this posting is not confirmed.",
  sponsorship_unconfirmed_or_required: "Sponsorship for this posting is unresolved.",
  refresh_posting_required: "Preview this link again to refresh the posting.",
  additional_factual_review_required: "Some requirements or preferences need human review. A score alone does not authorize submission."
};

export function matchReason(code: string): string {
  return Object.prototype.hasOwnProperty.call(REASONS, code) ? REASONS[code] : "This posting needs manual review before it can be used.";
}

export function postingAgeDays(postedAt: string | null | undefined, now = Date.now()): number | null {
  if (!postedAt) return null;
  const published = Date.parse(postedAt);
  if (!Number.isFinite(published) || published > now + 86_400_000) return null;
  return Math.max(0, Math.floor((now - published) / 86_400_000));
}

/** A stale-date rejection must say whether the date was missing or how old it was. */
export function postingAgeReason(post: Pick<ExactPostingPreview, "reason" | "job" | "maxAgeDays">, now = Date.now()): string {
  if (post.reason !== "posting_age_unknown_or_stale") return matchReason(post.reason ?? "");
  if (!post.job.postedAt) return "The posting does not provide a publication date, so your age limit cannot be checked.";
  const published = Date.parse(post.job.postedAt);
  if (!Number.isFinite(published)) return "The posting publication date is unreadable, so your age limit cannot be checked.";
  if (published > now + 86_400_000) return "The posting publication date is in the future, so your age limit cannot be checked.";
  const age = postingAgeDays(post.job.postedAt, now) ?? 0;
  if (post.maxAgeDays === null) return `This posting was published ${age} day${age === 1 ? "" : "s"} ago. Save your preferences and preview again to check it against your age limit.`;
  return `This posting was published ${age} day${age === 1 ? "" : "s"} ago; your limit is ${post.maxAgeDays} days. Raise the limit or choose a newer posting.`;
}

export function PipelineExactPosting({ agentLabel, busy, canQueue, profileRevision, settingsRevision, answersRevision, initialUrl, onImport, onSwitch, onQueue }: {
  agentLabel: string; busy: boolean; canQueue: boolean; profileRevision?: number; settingsRevision: number; answersRevision?: number; initialUrl?: string;
  onImport: (url: string) => Promise<ExactPostingPreview | null>;
  onSwitch: (post: ExactPostingPreview) => Promise<ExactPostingPreview | null>;
  onQueue: (post: ExactPostingPreview, mode: "review" | "auto", approvalId: string) => Promise<PipelineRun | null>;
}) {
  const id = useId();
  const [url, setUrl] = useState(initialUrl ?? "");
  const [post, setPost] = useState<ExactPostingPreview | null>(null);
  const [mode, setMode] = useState<"review" | "auto">("review");
  const [confirm, setConfirm] = useState(false);
  const [switchConfirmed, setSwitchConfirmed] = useState(false);
  const approval = useRef<string | null>(null);
  const reset = () => { setMode("review"); setConfirm(false); setSwitchConfirmed(false); approval.current = null; };
  const stale = post !== null && (post.profileRevision !== (profileRevision ?? null) || post.settingsRevision !== settingsRevision || post.answersRevision !== (answersRevision ?? null));
  const age = postingAgeDays(post?.job.postedAt);
  return <section className="rounded-xl border border-line/10 p-4" aria-label="Review one exact posting">
    <h4 className="text-base font-bold">Review one exact posting</h4>
    <p className="mt-1 text-sm text-fnt">Paste one public Greenhouse posting or its recommendation link. Greenhouse EU supports manual review only. Previewing never queues or submits a job.</p>
    <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={async event => { event.preventDefault(); if (!url.trim() || busy) return; reset(); setPost(null); setPost(await onImport(url)); }}>
      <label htmlFor={id} className="text-sm">Greenhouse posting URL<input id={id} className="inp mt-1 block w-full" type="url" required maxLength={2048} value={url} disabled={busy} onChange={event => { setUrl(event.target.value); setPost(null); reset(); }} /></label>
      <button type="submit" className={btnGhost + btnSm} disabled={busy || !url.trim()}>Preview posting</button>
    </form>
    {post && <div className="mt-3 space-y-2 text-sm">
      <Chip tone={post.state === "shortlist" ? "ok" : "default"}>{post.state === "shortlist" ? "Shortlist" : post.state === "rejected" ? "Rejected" : "Needs review"}</Chip>
      <p><a className="font-semibold underline" href={post.job.jobUrl} target="_blank" rel="noopener noreferrer">{post.job.title}</a> · {post.job.company}{post.job.location ? ` · ${post.job.location}` : ""}{post.job.country ? ` · Country: ${post.job.country}` : ""}</p>
      <p className="break-all">{post.reviewPolicy === "manual_only" ? "Greenhouse EU posting" : "Greenhouse posting"}: {post.job.jobUrl}</p>
      <p>Published: {post.job.postedAt ? new Date(post.job.postedAt).toLocaleDateString() : "Unknown"}{age !== null ? ` · ${age} day${age === 1 ? "" : "s"} old` : ""}</p>
      {post.reviewPolicy === "manual_only" && <p className="text-sm">Exact preview · Manual review only. Auto-submit is unavailable for Greenhouse EU.</p>}
      <p>Confirmed skill match: {post.score === null ? "Not scored" : `${post.score}%`} · Computer: {agentLabel} · Résumé revision: {post.profileRevision ?? "not confirmed"}</p>
      {post.score === null && post.reason && <p className="text-mut">No percentage is shown because an eligibility check stopped the match before scoring. Matched skills are still listed below.</p>}
      <p>Posting version: {post.version} · Preferences: {post.settingsRevision ?? "not saved"} · Answers: {post.answersRevision ?? "not confirmed"}</p>
      {!!post.matched.length && <p>Matched: {post.matched.map(group => group.join(" or ")).join(", ")}</p>}
      {!!post.missing.length && <p>Missing or unconfirmed: {post.missing.map(group => group.join(" or ")).join(", ")}</p>}
      {post.reason && <p className="text-warn">{postingAgeReason(post)}</p>}
      {stale && <p className="text-warn">Your profile, preferences or answers changed. Preview again before approving.</p>}
      {post.state === "shortlist" && post.needsExactSwitch && !stale && <div className="space-y-2">
        <p>To approve individual postings on this PC, switch it to exact postings only. If a broad run is still active, finish or cancel it in Task timeline first. Switching stops future broad runs on this PC without cancelling anything.</p>
        <label className="block"><input type="checkbox" checked={switchConfirmed} disabled={busy} onChange={event => setSwitchConfirmed(event.target.checked)} /> Only process postings I approve individually on this computer.</label>
        <button type="button" className={btnGhost + btnSm} disabled={busy || !switchConfirmed} onClick={async () => { const next = await onSwitch(post); if (next) { reset(); setPost(next); } }}>Switch this computer to exact postings only</button>
      </div>}
      {post.state === "shortlist" && !post.needsExactSwitch && <>
        <fieldset className="space-y-1" disabled={busy || stale || !canQueue}>
          <legend className="font-semibold">Execution mode for this posting</legend>
          <label className="block"><input type="radio" name={id} checked={mode === "review"} onChange={() => { setMode("review"); setConfirm(false); approval.current = null; }} /> Review only</label>
          <label className="block"><input type="radio" name={id} checked={mode === "auto"} disabled={post.reviewPolicy === "manual_only" || !post.autoAllowed} onChange={() => { setMode("auto"); setConfirm(false); approval.current = null; }} /> Auto-submit this posting</label>
          {post.reviewPolicy !== "manual_only" && !post.autoAllowed && <p className="text-mut">Auto-submit requires your enabled preference and a current scoped grant for this flow.</p>}
          <label className="block"><input type="checkbox" checked={confirm} onChange={event => setConfirm(event.target.checked)} /> {mode === "auto" ? "I authorize automatic submission to this exact posting only." : "I approve this exact posting for manual review only."}</label>
        </fieldset>
        <button type="button" className={btnPrimary + btnSm} disabled={busy || stale || !canQueue || !confirm || mode === "auto" && (post.reviewPolicy === "manual_only" || !post.autoAllowed)} onClick={async () => {
          approval.current ??= crypto.randomUUID();
          const run = await onQueue(post, mode, approval.current);
          if (run) { reset(); setPost(null); setUrl(""); }
        }}>Queue this posting</button>
      </>}
    </div>}
  </section>;
}
