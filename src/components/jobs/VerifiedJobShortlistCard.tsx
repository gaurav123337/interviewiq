import { useEffect, useId, useRef, useState } from "react";
import { createPipelineClient, pipelineErrorMessage, type PipelineClient, type SavedReviewPosting, type VerifiedJobMatch, type VerifiedJobShortlist } from "../../services/applyPipeline";
import { getCloudState } from "../../services/cloud";
import { postingCapabilityLabel, sourceLabel } from "../../services/importJob";
import { getJobFeedStatus, type JobFeedStatus } from "../../services/jobs";
import { parseGreenhousePostingUrl } from "../../../supabase/functions/_shared/greenhousePostingUrl";
import { btnGhost, btnPrimary, btnSm, cardCls, CollapseButton, CollapsibleBody, panelBodyId, useCollapsed } from "../ui";
import { matchReason } from "./PipelineExactPosting";
import { decisionStaleness, partitionShortlist } from "./shortlistView";

const FEED_LABELS: Record<JobFeedStatus["state"], string> = {
  healthy: "Healthy", empty: "No jobs returned", failed: "Last refresh failed", stale: "Stale", unknown: "No confirmed refresh"
};

function postingIdentity(item: VerifiedJobMatch) {
  return item.job.source === "greenhouse" ? parseGreenhousePostingUrl(item.job.jobUrl) : null;
}

function MatchRows({ items, movedToReview, onReview, onMoveToReview }: {
  items: VerifiedJobMatch[]; movedToReview: Record<string, boolean>;
  onReview: (url: string) => void; onMoveToReview: (id: string, moved: boolean) => void;
}) {
  return <ul className="space-y-2">
    {items.map(item => {
      const { id, job, state, reason } = item;
      const posting = postingIdentity(item);
      const moved = state === "rejected" && movedToReview[id] === true;
      const exactUrl = state !== "rejected" ? posting?.url : undefined;
      const capability = postingCapabilityLabel(job.source ?? "", job.jobUrl, state === "rejected");
      return <li className="rounded-lg border border-line/10 p-3" key={id}>
        <h5 className="font-semibold">{job.title}</h5>
        <p className="text-sm text-fnt">{job.company}{job.location && ` · ${job.location}`} · {sourceLabel(job.source ?? "")}</p>
        <p className="text-xs text-mut">Confirmed skill match: {item.score === null ? "Not scored" : `${item.score}%`}{job.postedAt && ` · Published ${new Date(job.postedAt).toLocaleDateString()}`}</p>
        <p className="text-xs text-mut" aria-label="Posting capabilities">{capability}</p>
        {!!item.matched.length && <p className="text-sm">Matched: {item.matched.map(group => group.join(" or ")).join(", ")}</p>}
        {item.missing.length > 0 && <p className="text-sm">Missing or unconfirmed: {item.missing.map(group => group.join(" or ")).join(", ")}</p>}
        {reason && <p className="text-sm text-warn">{matchReason(reason)}</p>}
        {moved && <p className="text-xs text-mut">Moved to manual review for this session · Still a rejected match · No approval or submission is authorized.</p>}
        <div className="mt-2 flex flex-wrap gap-2">
          {exactUrl && <button type="button" className={btnPrimary + btnSm} onClick={() => onReview(exactUrl)}>Review this posting</button>}
          {state === "rejected" && !moved && <button type="button" className={btnGhost + btnSm} onClick={() => onMoveToReview(id, true)}>Move to manual review</button>}
          {moved && <button type="button" className={btnGhost + btnSm} onClick={() => onMoveToReview(id, false)}>Return to rejected</button>}
          <a className={btnGhost + btnSm} href={job.jobUrl} target="_blank" rel="noopener noreferrer">View original posting</a>
        </div>
      </li>;
    })}
  </ul>;
}

export function VerifiedJobShortlistCard({ userId, canDiscover, matchRevision, onReview }: {
  userId: string; canDiscover: boolean; matchRevision: number; onReview: (url: string) => void;
}) {
  const api = useRef<PipelineClient | null>(null);
  const saving = useRef(false);
  const label = useId();
  const [refresh, setRefresh] = useState(0);
  const [result, setResult] = useState<VerifiedJobShortlist | null>(null);
  const [status, setStatus] = useState<JobFeedStatus[] | null>(null);
  const [saved, setSaved] = useState<SavedReviewPosting[] | null>(null);
  const [url, setUrl] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [savedError, setSavedError] = useState<string | null>(null);
  const [savedMessage, setSavedMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** Deliberate, session-only move of a rejected item into manual review. */
  const [movedToReview, setMovedToReview] = useState<Record<string, boolean>>({});
  /** Current confirmed revisions, used only to flag a stale decision. */
  const [current, setCurrent] = useState<{ profile: number | null; settings: number | null }>({ profile: null, settings: null });

  useEffect(() => {
    if (getCloudState().user?.id !== userId) return;
    const client = createPipelineClient(userId); api.current = client;
    void client.listSavedReviewPostings().then(items => {
      if (api.current === client) setSaved(items);
    }, failure => {
      if (api.current === client) setSavedError(pipelineErrorMessage(failure));
    });
    return () => { client.dispose(); if (api.current === client) api.current = null; };
  }, [userId]);

  useEffect(() => {
    const client = api.current;
    if (!client) return;
    let live = true;
    setError(null); setResult(null); setStatus(null);
    if (canDiscover) void client.listVerifiedShortlist().then(data => {
      if (live && api.current === client) setResult(data);
    }, failure => {
      if (live && api.current === client) setError(pipelineErrorMessage(failure));
    });
    /* A stale decision is shown, not hidden: compare the revisions the
       shortlist was scored with against the currently confirmed ones. A
       failed read leaves the revisions unknown (no stale claim). */
    if (canDiscover) void Promise.all([
      client.getProfile().catch(() => null),
      client.getSettings().catch(() => null)
    ]).then(([profile, settings]) => {
      if (live && api.current === client) setCurrent({ profile: profile?.revision ?? null, settings: settings?.revision ?? null });
    });
    void getJobFeedStatus().then(data => {
      if (live && api.current === client) setStatus(data);
    });
    return () => { live = false; };
  }, [userId, canDiscover, matchRevision, refresh]);

  async function save() {
    const client = api.current;
    if (!canDiscover || !client || saving.current || !url.trim()) return;
    saving.current = true; setBusy(true); setSavedError(null); setSavedMessage(null);
    try {
      const item = await client.saveReviewPosting(url);
      if (api.current !== client) return;
      setSaved(previous => [item, ...(previous ?? []).filter(row => row.id !== item.id)].sort((a, b) => Date.parse(b.savedAt) - Date.parse(a.savedAt)));
      setUrl(""); setSavedMessage("Saved for manual review. Nothing was queued or submitted.");
    } catch (failure) {
      if (api.current === client) setSavedError(pipelineErrorMessage(failure));
    } finally {
      saving.current = false;
      if (api.current === client) setBusy(false);
    }
  }

  const view = partitionShortlist(result?.items ?? [], movedToReview);
  const shortlisted = view.shortlisted, needsReview = view.needsReview, rejected = view.rejected;
  const staleness = result ? decisionStaleness(result, current.profile, current.settings) : { stale: false, profile: false, settings: false };
  const moveToReview = (id: string, moved: boolean) => setMovedToReview(previous => {
    const next = { ...previous };
    if (moved) next[id] = true; else delete next[id];
    return next;
  });
  const [shortlistOpen, toggleShortlist] = useCollapsed("jobs.shortlist.matches");
  const [reviewOpen, toggleReview] = useCollapsed("jobs.shortlist.review");
  const [freshnessOpen, toggleFreshness] = useCollapsed("jobs.shortlist.freshness");
  const [savedOpen, toggleSaved] = useCollapsed("jobs.shortlist.saved");
  return <section className={`${cardCls} mt-5 space-y-4 p-5`} aria-label="Verified shortlist">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-lg font-bold">Verified shortlist</h3>
      <button type="button" className={btnGhost + btnSm} onClick={() => setRefresh(value => value + 1)}>Refresh shortlist</button>
    </div>
    <p className="text-sm text-fnt">Matches use confirmed résumé facts and saved preferences. Discovery does not queue or submit jobs.</p>
    {!canDiscover && <p className="text-sm text-mut">A current auto-apply grant is required to rank jobs and save new links for review.</p>}
    {canDiscover && !result && !error && <p role="status" className="text-sm text-mut">Checking your verified shortlist…</p>}
    {error && <p role="alert" className="text-sm text-warn">{error}</p>}
    {result?.state === "unavailable" && <p className="text-sm text-warn">The public job feed is unavailable. No match or submission was inferred.</p>}
    {result?.state === "setup_required" && <p className="text-sm text-warn">Confirm your skills and save your role and location preferences in Application setup to see verified matches.</p>}
    {result?.state === "ready" && <>
      {staleness.stale && <p role="status" className="rounded-lg border border-warn/30 bg-warn/10 p-2 text-sm text-warn">
        These decisions are stale: {staleness.profile ? "your confirmed profile changed" : "your saved preferences changed"} after this shortlist was scored. Refresh the shortlist to score again. A stale decision never authorizes approval or submission.
      </p>}
      <p className="text-xs text-mut">Scanned {result.scanned} recent public {result.scanned === 1 ? "posting" : "postings"}{result.hasMore ? " · Other postings were not shown in this window" : ""}.</p>
      <section aria-label="Shortlist" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-bold">Shortlist ({shortlisted.length})</h4>
          <CollapseButton open={shortlistOpen} onToggle={toggleShortlist} label="Shortlist matches" controls={panelBodyId("jobs.shortlist.matches")} />
        </div>
        <CollapsibleBody id={panelBodyId("jobs.shortlist.matches")} open={shortlistOpen}>
          {shortlisted.length ? <MatchRows items={shortlisted} movedToReview={movedToReview} onReview={onReview} onMoveToReview={moveToReview} /> : <p className="text-sm text-mut">No verified matches in the scanned window.</p>}
        </CollapsibleBody>
      </section>
      <section aria-label="Needs review" className="space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h4 className="font-bold">Needs review ({needsReview.length})</h4>
          <CollapseButton open={reviewOpen} onToggle={toggleReview} label="Needs review matches" controls={panelBodyId("jobs.shortlist.review")} />
        </div>
        <CollapsibleBody id={panelBodyId("jobs.shortlist.review")} open={reviewOpen}>
          {!!needsReview.length && <MatchRows items={needsReview} movedToReview={movedToReview} onReview={onReview} onMoveToReview={moveToReview} />}
        </CollapsibleBody>
      </section>
      <details className="space-y-2"><summary className="cursor-pointer font-bold">Rejected ({rejected.length})</summary>
        <MatchRows items={rejected} movedToReview={movedToReview} onReview={onReview} onMoveToReview={moveToReview} />
      </details>
    </>}
    <section aria-label="Job source freshness" className="space-y-1 border-t border-line/10 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold">Job source freshness</h4>
        <CollapseButton open={freshnessOpen} onToggle={toggleFreshness} label="Job source freshness" controls={panelBodyId("jobs.shortlist.freshness")} />
      </div>
      <CollapsibleBody id={panelBodyId("jobs.shortlist.freshness")} open={freshnessOpen}>
        {status === null ? <p className="text-sm text-mut">Checking source status…</p> : status.length === 0 ? <p className="text-sm text-mut">Source status unavailable.</p> :
          <ul className="grid gap-1 sm:grid-cols-2">
            {status.map(source => <li key={source.source} className="text-sm text-fnt">
              <b>{sourceLabel(source.source)}</b> · <span>{FEED_LABELS[source.state]}</span>
              {source.succeededAt ? <p className="text-xs text-mut">Last successful refresh: {new Date(source.succeededAt).toLocaleString()}</p>
                : source.attemptedAt && <p className="text-xs text-mut">Last attempt: {new Date(source.attemptedAt).toLocaleString()}</p>}
            </li>)}
          </ul>}
      </CollapsibleBody>
    </section>
    <section aria-label="Saved postings for manual review" className="space-y-2 border-t border-line/10 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 className="font-bold">Saved postings for manual review</h4>
        <CollapseButton open={savedOpen} onToggle={toggleSaved} label="Saved postings for manual review" controls={panelBodyId("jobs.shortlist.saved")} />
      </div>
      <CollapsibleBody id={panelBodyId("jobs.shortlist.saved")} open={savedOpen}>
        <p className="text-sm text-fnt">Private link save · Manual review on the original site · No automatic submission. InterviewIQ does not fetch these Naukri or LinkedIn postings or ask the worker to open them.</p>
        {canDiscover && <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void save(); }}>
          <label htmlFor={label} className="text-sm">Naukri or LinkedIn posting URL
            <input id={label} className="inp mt-1 block w-full" type="url" required maxLength={2048} value={url} disabled={busy} onChange={event => setUrl(event.target.value)} />
          </label>
          <button type="submit" className={btnGhost + btnSm} disabled={busy || !url.trim() || (saved === null && !savedError)}>Save for review only</button>
        </form>}
        {savedError && <p role="alert" className="text-sm text-warn">{savedError}</p>}
        {savedMessage && <p role="status" className="text-sm text-fnt">{savedMessage}</p>}
        {saved?.length === 0 && <p className="text-sm text-mut">No manual links saved yet.</p>}
        {!!saved?.length && <ul className="space-y-1">{saved.map(item => <li className="text-sm" key={item.id}>
          <a className="underline" href={item.jobUrl} target="_blank" rel="noopener noreferrer">View {item.portal === "linkedin" ? "LinkedIn" : "Naukri"} posting</a>
          {" · "}<span className="text-mut">User-provided · unverified</span>
          <p className="break-all text-xs text-mut">{item.jobUrl}</p>
        </li>)}</ul>}
      </CollapsibleBody>
    </section>
  </section>;
}
