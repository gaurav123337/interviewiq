import { needsGreenhouseExactReview } from "../../../supabase/functions/_shared/greenhousePostingUrl";
import { parseManualCaptureUrl } from "../../../supabase/functions/_shared/manualCaptureUrl";
import { manualReceiptsForTask, type PipelineManualReceipt, type PipelineRun, type PipelineTask, type PipelineTaskStatus } from "../../services/applyPipeline";

const LABELS: Record<PipelineTaskStatus, string> = {
  queued: "Queued", in_progress: "Matching / preparing", submitting: "Submission in progress · not confirmed",
  waiting_answer: "Waiting for your answer", waiting_login: "Waiting for sign-in", waiting_review: "Waiting for human review",
  unsupported: "Unsupported · manual application required", submitted: "Unverified · confirmation unavailable", unverified: "Unverified · do not retry blindly",
  failed: "Failed", cancelled: "Cancelled", filtered: "Filtered by your preferences · retained for manual review",
  manual_actionable: "Manual action available · factual gates block automation", waiting_match_answer: "Waiting for match answer · no skill claimed",
  manual_applied: "Manual application · confirmation unavailable", user_skipped: "Skipped by preference · retained for manual review",
};

const reconcile = "Check the portal’s application history before taking any further action. This attempt will not be retried automatically.";
const staleReasons = ["exact_approval_stale", "revision_changed", "profile_changed", "settings_changed", "answers_changed", "answer_revoked"];
type Readiness = { online: boolean; ready: boolean } | null;

export function describeTaskOutcome(task: PipelineTask, run: PipelineRun | undefined, readiness: Readiness, receipts: PipelineManualReceipt[]) {
  const exact = run?.scope === "exact";
  let label = LABELS[task.status], next: string | undefined, time: string | undefined;
  const reason = task.reason;
  if (task.status === "submitted") {
    if (!needsGreenhouseExactReview(task.job.jobUrl) && task.confirmationRecordedAt && run?.mode === "auto") { label = "Submitted · confirmation observed"; time = task.confirmationRecordedAt; }
    else next = reconcile;
  } else if (task.status === "unverified") next = reconcile;
  else if (task.status === "manual_applied") {
    const bound = manualReceiptsForTask(task, receipts);
    const observed = bound.find(r => r.source === "worker");
    if (observed?.observedAt) { label = "Manual application · confirmation observed"; time = observed.observedAt; }
    else if (bound.some(r => r.source === "user" && r.reportedAt) || reason === "user_self_report_not_observed") label = "Self-reported · no confirmation observed";
  } else if (task.status === "waiting_review" && exact && staleReasons.includes(reason ?? "")) {
    label = "Approval needs refreshing"; next = "Preview this exact posting again and review the current posting, résumé, preferences and answers before approving.";
  } else if (task.status === "waiting_review" && exact && reason === "grant_revoked") {
    label = "Submission permission revoked"; next = "This posting cannot submit automatically. Review it manually or leave it stopped.";
  } else if (task.status === "waiting_review" && exact && run.mode === "review" && reason === "Manual review only; nothing was submitted.") {
    label = "Ready for manual review";
    next = parseManualCaptureUrl(task.job.jobUrl)
      ? "User-provided capture · unverified. Open the original posting yourself to apply. Nothing is filled or submitted from InterviewIQ, and no local-agent handoff is available for this capture."
      : needsGreenhouseExactReview(task.job.jobUrl) ? "Open the original posting yourself, or request a link handoff on a compatible online computer. No application or receipt is recorded by opening it."
      : "Use ‘Open exact job on local agent’ in the manual queue. Opening the posting does not fill or submit it.";
  } else if (exact && (task.status === "queued" || task.status === "in_progress") && !readiness?.ready) {
    label = readiness?.online ? "Waiting for computer readiness" : "Waiting for computer";
    next = "Start or resume the companion on the selected computer. Keep the existing approval; do not queue a second task.";
  } else if (task.status === "waiting_login") next = "Sign in on the paired computer. If the portal requires human verification, complete it yourself or use the manual path.";
  else if (task.status === "waiting_answer" || task.status === "waiting_match_answer") next = "Review the missing answer under Action needed or in the manual queue. No answer is guessed.";
  else if (task.status === "unsupported" || task.status === "manual_actionable") next = "Review the original posting manually; this task is not authorized for automatic submission.";
  return { label, next, time };
}

export function PipelineTaskOutcome({ task, outcome }: { task: PipelineTask; outcome: ReturnType<typeof describeTaskOutcome> }) {
  const { label, next, time } = outcome;
  const detail = task.reason ?? (task.status !== "submitted" ? task.matchDecision?.reason : null);
  return <>
    <p>{label} · Confirmed skill match {task.score}%</p>
    {time && <p>Confirmation recorded: <time dateTime={time}>{new Date(time).toLocaleString()}</time></p>}
    {next && <p>{next}</p>}
    {detail && <p className="break-words text-[11px] text-mut">{detail}</p>}
    <p className="text-[11px] text-mut">Profile {task.profileRevision} / Preferences {task.settingsRevision} / Answers {task.answersRevision}</p>
  </>;
}
