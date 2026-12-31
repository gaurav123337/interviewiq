/* The customer control plane is separate from the legacy singleton owner engine.
   Every async operation is fenced by account generation and selected binding. */
import { useCallback, useEffect, useRef, useState } from "react";
import { getCloudState, subscribeCloud } from "../../services/cloud";
import { APPLY_AGENT_BINDINGS_CHANGED } from "../../services/applyAgent";
import { agentReadiness, canOpenEuReview, createPipelineClient, pipelineErrorMessage, type PipelineAnswer, type PipelineAgent, type PipelineBoard, type PipelineClient, type PipelineCommand, type PipelineCommandType, type PipelineLearning, type PipelineProfile, type PipelineQuestion, type PipelineRun, type PipelineSession, type PipelineSettingsRecord, type PipelineTask, type VerifiedFact } from "../../services/applyPipeline";
import { btnDanger, btnGhost, btnPrimary, btnSm, cardCls, Chip, CollapseButton, CollapsibleBody, panelBodyId, useCollapsed } from "../ui";
import { PipelineProfileForm } from "./PipelineProfileForm";
import { PipelineSettingsForm } from "./PipelineSettingsForm";
import { PipelineQuestionCard } from "./PipelineQuestionCard";
import { PipelineMatchLearningCard } from "./PipelineMatchLearningCard";
import { PipelineExactPosting } from "./PipelineExactPosting";
import { PipelineManualCapture } from "./PipelineManualCapture";
import { describeTaskOutcome, PipelineTaskOutcome } from "./PipelineTaskOutcome";
import { needsGreenhouseExactReview } from "../../../supabase/functions/_shared/greenhousePostingUrl";
import { parseManualCaptureUrl } from "../../../supabase/functions/_shared/manualCaptureUrl";
interface Snapshot { agents: PipelineAgent[]; settings: PipelineSettingsRecord; runs: PipelineRun[]; tasks: PipelineTask[]; sessions: PipelineSession[] }
interface PrivateSnapshot { profile: PipelineProfile | null; answers: PipelineAnswer[]; answersRevision: number; questions: PipelineQuestion[]; boards: PipelineBoard[]; learning: PipelineLearning | null; learningError: string | null }
interface PostingSelection { url: string; requestId: number }
interface PipelinePanelProps { canRun: boolean; postingSelection?: PostingSelection; onMatchingChanged?: () => void }

/* One task-timeline run. Each run row can be collapsed on its own so a long
   history of completed runs no longer pushes the rest of the page away; the
   header (date, status, counts, Cancel) stays visible either way. */
function TimelineRun({ run, runTasks, exact, canCancel, busy, readiness, receipts, onCancel, onLoadDetails }: {
  run: PipelineRun; runTasks: PipelineTask[]; exact: boolean; canCancel: boolean; busy: boolean;
  readiness: { online: boolean; ready: boolean } | null;
  receipts: Parameters<typeof describeTaskOutcome>[3];
  onCancel: () => void; onLoadDetails: () => void;
}) {
  const [open, toggle] = useCollapsed(`pipeline.run.${run.id}`);
  const bodyId = panelBodyId(`pipeline.run.${run.id}`);
  const label = `${new Date(run.createdAt).toLocaleString()} run`;
  return <li id={`pipeline-run-${run.id}`} tabIndex={-1} className="rounded-lg border border-line/10 p-3 text-[12px]">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className="rounded p-0.5 text-mut hover:text-ink" aria-expanded={open} aria-controls={bodyId} aria-label={`${open ? "Collapse" : "Expand"} ${label}`} title={`${open ? "Collapse" : "Expand"} ${label}`} onClick={toggle}>
        <span aria-hidden="true">{open ? "▾" : "▸"}</span>
      </button>
      <b>{new Date(run.createdAt).toLocaleString()}</b>
      {!exact && <Chip tone={run.status === "cancelled" ? "default" : "co"}>{run.status === "completed" ? "Processing ended · inspect task outcomes" : run.status === "queued" ? "Queued · waiting for worker" : run.status}</Chip>}
      <span>{exact ? "Exact posting · " : ""}{run.mode === "auto" ? "Auto-submit opted in" : "Review only"}</span><span>{run.taskCount} tasks / {run.candidateCount} candidates</span>
      {canCancel && <button type="button" className={btnDanger + btnSm} disabled={busy} onClick={onCancel}>Cancel pipeline run</button>}
    </div>
    <CollapsibleBody id={bodyId} open={open}>
      {exact && !runTasks.length && (run.taskCount === 0 ? <p>Superseded approval · no task on this run.</p> : <button type="button" className={btnGhost + btnSm} disabled={busy} onClick={onLoadDetails}>Load posting details</button>)}
      <ul className="mt-2 space-y-2">{runTasks.map(task => <li key={task.id} className="border-l-2 border-line/20 pl-3"><b>{task.job.title}</b> · {task.job.company}
        <PipelineTaskOutcome task={task} outcome={describeTaskOutcome(task, run, readiness, receipts)} />
        <a className="mt-1 inline-block text-[11px] underline" href={task.job.jobUrl} target="_blank" rel="noopener noreferrer">View task job</a>
      </li>)}</ul>
    </CollapsibleBody>
  </li>;
}

export default function ApplyPipelinePanel(props: PipelinePanelProps) {
  const [account, setAccount] = useState(() => ({ id: getCloudState().user?.id ?? null, version: 0 }));
  useEffect(() => subscribeCloud(state => setAccount(previous => {
    const id = state.user?.id ?? null;
    return id === previous.id ? previous : { id, version: previous.version + 1 };
  })), []);
  if (!account.id) return <section className={`${cardCls} mt-5 p-5`} aria-label="Application pipeline"><h3 className="text-[15px] font-bold">Your autonomous application pipeline</h3><p className="mt-1 text-[12px] text-fnt">Sign in to confirm your own profile and manage a paired local worker. No application has been requested.</p></section>;
  return <AccountPipeline key={`${account.id}:${account.version}`} userId={account.id} {...props} />;
}
function AccountPipeline({ userId, canRun, postingSelection, onMatchingChanged }: PipelinePanelProps & { userId: string }) {
  const [open, setOpen] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    if (!postingSelection || !canRun) return;
    setOpen(true);
    heading.current?.focus();
  }, [postingSelection, canRun]);
  const [bindingId, setBindingId] = useState("");
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const [privateData, setPrivateData] = useState<PrivateSnapshot | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [approvedRunId, setApprovedRunId] = useState<string | null>(null);
  const detailedRun = useRef<string | null>(null);
  const [command, setCommand] = useState<PipelineCommand | null>(null);
  const [portal, setPortal] = useState("");
  const [boardUrl, setBoardUrl] = useState("");
  const [boardLabel, setBoardLabel] = useState("");
  const [limit, setLimit] = useState(10);
  const [editingProfile, setEditingProfile] = useState(false);
  const [editingSettings, setEditingSettings] = useState(false);
  // Pin the revision the user actually edited. A poll may update the summary,
  // but must not replace their draft or give it a newer expectedRevision.
  const [profileDraft, pinProfile] = useState<{ base: PipelineProfile | null } | null>(null);
  const [settingsDraft, pinSettings] = useState<PipelineSettingsRecord | null>(null);
  const [switchTarget, setSwitchTarget] = useState<string | null>(null);
  /* Panel collapse state (device-local). Expanded by default so a first-time
     visitor and existing tests see every section; each toggle is remembered. */
  const [checklistOpen, toggleChecklist] = useCollapsed("pipeline.checklist");
  const [profileOpen, toggleProfile] = useCollapsed("pipeline.profile");
  const [preferencesOpen, togglePreferences] = useCollapsed("pipeline.preferences");
  const [actionOpen, toggleAction] = useCollapsed("pipeline.action");
  const [answersOpen, toggleAnswers] = useCollapsed("pipeline.answers");
  const [boardsOpen, toggleBoards] = useCollapsed("pipeline.boards");
  const [timelineOpen, toggleTimeline, setTimelineOpen] = useCollapsed("pipeline.timeline");
  /* The manual-queue disclosure keeps native <details> markup (existing
     tests click its <summary>); persistence is wired through the same store. */
  const [manualQueueOpen, , setManualQueueOpen] = useCollapsed("pipeline.manualQueue");
  const setProfileDirty = useCallback((dirty: boolean) => pinProfile(prev => dirty ? prev ?? { base: privateData?.profile ?? null } : null), [privateData?.profile]);
  const setSettingsDirty = useCallback((dirty: boolean) => pinSettings(prev => dirty ? prev ?? snapshot?.settings ?? null : null), [snapshot?.settings]);
  const profileDirty = profileDraft !== null, settingsDirty = settingsDraft !== null;
  const [profileReset, setProfileReset] = useState(0);
  const [savingForm, setSavingForm] = useState<"profile" | "preferences" | null>(null);
  const [stale, setStale] = useState(false);
  const [refreshWarning, setRefreshWarning] = useState<string | null>(null);
  const readSequence = useRef(0);
  const reading = useRef(false);
  const generation = useRef(0);
  const alive = useRef(true);
  const pending = useRef(false);
  const api = useRef<PipelineClient | null>(null);
  const selection = useRef(bindingId);
  const access = useRef(canRun);
  access.current = canRun;
  const current = (version: number) => alive.current && generation.current === version && getCloudState().user?.id === userId;
  const selectedAgent = snapshot?.agents.find(agent => agent.bindingId === bindingId && !agent.revokedAt);
  const hasPairedComputer = snapshot?.agents.some(agent => !agent.revokedAt) ?? false;
  const pairingRevoked = !hasPairedComputer && !!snapshot?.agents.some(agent => agent.revokedAt);
  const readiness = selectedAgent ? agentReadiness(selectedAgent) : null;
  const tasks = snapshot?.tasks.filter(task => task.bindingId === bindingId) ?? [];
  const runs = snapshot?.runs.filter(run => run.bindingId === bindingId) ?? [];
  const sessions = snapshot?.sessions.filter(session => session.bindingId === bindingId) ?? [];
  const questions = privateData?.questions.filter(question => question.taskIds.some(id => tasks.some(task => task.id === id))) ?? [];
  const portals = [...new Set([...sessions.map(session => session.portal), ...tasks.map(task => task.job.portal ?? new URL(task.job.jobUrl).hostname)])];
  const ownProfile = privateData?.profile;
  const euHandoff = (task: PipelineTask) => !!snapshot && !stale && canOpenEuReview(task, runs.find(run => run.id === task.runId),
    selectedAgent, ownProfile?.revision, snapshot.settings.revision, privateData?.answersRevision);
  const profileReady = !!ownProfile?.resumeApproved && !!ownProfile.facts.name && !!ownProfile.facts.email && Array.isArray(ownProfile.facts.skills?.value) && ownProfile.facts.skills.value.length > 0;
  const dirty = profileDirty || settingsDirty;
  const runnable = !!selectedAgent && !!snapshot?.settings.data.enabled && profileReady && !dirty && !stale;
  const profileBase = profileDraft ? profileDraft.base : ownProfile ?? null;
  const preferencesBase = settingsDraft ?? snapshot?.settings;
  const profileConflict = profileDirty && profileBase?.revision !== ownProfile?.revision;
  const settingsConflict = settingsDirty && settingsDraft.revision !== snapshot?.settings.revision;
  const showProfile = profileDirty || !ownProfile || editingProfile;
  const showSettings = settingsDirty || editingSettings || (!!selectedAgent && profileReady && !snapshot?.settings.data.enabled);
  const nextStep = !selectedAgent ? 'computer' : !profileReady || profileDirty ? 'profile' : !snapshot?.settings.data.enabled || settingsDirty ? 'preferences' : 'run';

  async function readSnapshot(client: PipelineClient): Promise<Snapshot> {
    const [agents, settings, runs, tasks, sessions] = await Promise.all([client.listAgents(), client.getSettings(), client.listRuns(), client.listTasks(), client.listSessions()]);
    const wanted = runs.find(run => run.id === detailedRun.current && run.bindingId === selection.current && run.scope === "exact" && run.taskCount === 1);
    if (wanted && !tasks.some(task => task.runId === wanted.id && task.bindingId === wanted.bindingId)) {
      // Reapproval can move an older task outside the recent account-wide window.
      const detail = await client.listTasks(wanted.id);
      return { agents, settings, runs, tasks: [...tasks, ...detail.filter(t => t.runId === wanted.id && t.bindingId === wanted.bindingId)], sessions };
    }
    return { agents, settings, runs, tasks, sessions };
  }
  async function readPrivate(client: PipelineClient): Promise<PrivateSnapshot> {
    const [profile, answers, questions, boards, learningResult] = await Promise.all([client.getProfile(), client.listAnswers(), client.listQuestions(), client.listBoards(),
      // An unapplied additive learning backend must not disable the old controls.
      // Failure is visible and drops the ledger, never becomes an empty success.
      client.listLearning().then(learning => ({ learning, learningError: null }), failure => ({ learning: null, learningError: pipelineErrorMessage(failure) }))]);
    return { profile, answers: answers.answers, answersRevision: answers.revision, questions, boards, ...learningResult };
  }
  async function reload(includePrivate = open, background = false) {
    const client = api.current, version = generation.current;
    if (!client || !current(version) || pending.current || (background && reading.current)) return;
    const read = ++readSequence.current;
    reading.current = true;
    if (!background) { setBusy(true); setError(null); }
    try {
      const [next, personal] = await Promise.all([readSnapshot(client), includePrivate ? readPrivate(client) : Promise.resolve(null)]);
      if (!current(version) || read !== readSequence.current) return;
      setSnapshot(next);
      if (personal) setPrivateData(personal);
      setStale(false); setRefreshWarning(null);
      if (selection.current && !next.agents.some(agent => agent.bindingId === selection.current && !agent.revokedAt)) {
        chooseBinding(""); setMessage("This computer was disconnected. Choose a paired computer before starting a run.");
      }
    } catch (failure) {
      if (!current(version) || read !== readSequence.current) return;
      setStale(true);
      if (background || dirty) {
        setRefreshWarning("Couldn’t refresh your status. Your edits are still here. Reload the pipeline before starting a run.");
      } else { setError(pipelineErrorMessage(failure)); setSnapshot(null); setPrivateData(null); }
    } finally { if (current(version) && read === readSequence.current) { reading.current = false; if (!background) setBusy(false); } }
  }
  function requestComputer(id: string) {
    if (id === selection.current) return;
    if (dirty) setSwitchTarget(id);
    else chooseBinding(id);
  }
  function chooseBinding(id: string) {
    if (id === selection.current) return;
    generation.current++; api.current?.dispose(); api.current = null; pending.current = false;
    readSequence.current++; reading.current = false;
    setSwitchTarget(null); setEditingProfile(false); setEditingSettings(false); setProfileDirty(false); setSettingsDirty(false); setSavingForm(null); setRefreshWarning(null); setStale(false);
    selection.current = id; detailedRun.current = null; setBindingId(id); setApprovedRunId(null); setCommand(null); setMessage(null); setError(null); setBusy(false); setPortal(""); setBoardUrl(""); setBoardLabel("");
    setSnapshot(previous => previous ? { ...previous, runs: [], tasks: [], sessions: [] } : null);
    setPrivateData(null);
  }
  useEffect(() => {
    alive.current = true;
    const version = ++generation.current;
    selection.current = bindingId;
    const client = createPipelineClient(userId); api.current = client;
    const unsubscribe = subscribeCloud(state => {
      if (state.user?.id !== userId) {
        alive.current = false; generation.current++; client.dispose(); api.current = null;
        setSnapshot(null); setPrivateData(null); setPortal(""); setBoardUrl(""); setBoardLabel(""); setMessage(null); setError(null); setCommand(null); setOpen(false);
      }
    });
    if (current(version)) void reload(open);
    return () => { generation.current++; client.dispose(); if (api.current === client) api.current = null; pending.current = false; unsubscribe(); };
  }, [userId, bindingId]);
  useEffect(() => {
    if (open && !busy && snapshot && !privateData && api.current) void reload(true);
  }, [open, busy, snapshot, privateData]);
  useEffect(() => {
    if (!open) return;
    const timer = setInterval(() => { void reload(true, true); }, 15000);
    return () => clearInterval(timer);
  }, [open, bindingId]);
  useEffect(() => {
    const refreshBindings = () => { void reload(open); };
    window.addEventListener(APPLY_AGENT_BINDINGS_CHANGED, refreshBindings);
    return () => window.removeEventListener(APPLY_AGENT_BINDINGS_CHANGED, refreshBindings);
  });
  useEffect(() => {
    if (!canRun) { setCommand(null); setMessage(null); }
  }, [canRun]);

  async function operation<T>(run: (client: PipelineClient) => Promise<T>, success: (value: T) => string, cleanupAllowed = false, acknowledged?: (value: T) => void, form?: 'profile' | 'preferences'): Promise<T | null> {
    const client = api.current, version = generation.current;
    if (!client || !current(version) || pending.current) return null;
    if (!cleanupAllowed && !access.current) { setError("Auto-apply access is required to start or change the pipeline. You can still cancel runs and revoke answers."); return null; }
    // A status poll is disposable; an explicit Save is not. Ignore any older read
    // that finishes after a write, but never queue or repeat the write itself.
    readSequence.current++; reading.current = false;
    pending.current = true; setBusy(true); setSavingForm(form ?? null); setError(null); setMessage(null);
    try {
      const value = await run(client);
      if (!current(version)) return null;
      if (!cleanupAllowed && !access.current) { setError("Access changed while the request was in flight. Reload to check its status; no completion is confirmed."); return null; }
      acknowledged?.(value);
      setMessage(success(value));
      try {
        const [next, personal] = await Promise.all([readSnapshot(client), open ? readPrivate(client) : Promise.resolve(null)]);
        if (!current(version)) return null;
        setSnapshot(next); if (personal) setPrivateData(personal);
        setStale(false); setRefreshWarning(null);
      } catch {
        if (!current(version)) return null;
        setStale(true); setRefreshWarning("Couldn’t refresh the latest status. Reload the pipeline to check it; don’t repeat the action.");
      }
      return value;
    } catch (failure) {
      if (current(version)) {
        const message = pipelineErrorMessage(failure); setError(message); setMessage(null);
        if (/changed elsewhere|Match learning is unavailable/.test(message)) setPrivateData(previous => previous ? { ...previous, learning: null, learningError: `${message} Reload to recheck learning eligibility.` } : null);
      }
      return null;
    }
    finally { if (current(version)) { pending.current = false; setBusy(false); setSavingForm(null); } }
  }
  async function sendCommand(type: PipelineCommandType, targetPortal?: string, questionId?: string) {
    if (!selectedAgent) return;
    const result = await operation(client => client.requestCommand(bindingId, type, { ...(targetPortal ? { portal: targetPortal } : {}), ...(questionId ? { questionId } : {}) }), () => "Command queued for the selected local agent. A queue acknowledgement is not proof that its browser opened or the session was verified.", type === "pause");
    if (result) setCommand(result);
  }
  const confirmProfile = async (input: { facts: Record<string, VerifiedFact>; resumeText: string; resumeApproved: boolean }) => {
    if (profileConflict) return;
    await operation(client => client.confirmProfile({ ...input, expectedRevision: profileBase?.revision ?? null }), () => "Profile confirmed. Previous saved answers and pending approvals were invalidated; review new questions before resuming.", false, saved => {
      setPrivateData(previous => previous ? { ...previous, profile: saved, learning: null } : null);
      setProfileDirty(false); setEditingProfile(false);
      onMatchingChanged?.();
    }, 'profile');
  };
  const requestRun = async () => {
    if (!runnable || !canRun || !snapshot || !selectedAgent || selectedAgent.exactOnly) return;
    await operation(client => client.requestRun(bindingId, snapshot.settings.data.autoSubmit ? "auto" : "review", limit), result =>
      result.run.taskCount === 0 ? "Run recorded, but no new tasks were eligible. Nothing was submitted."
        : !agentReadiness(selectedAgent).ready ? "Run queued for your selected agent. Its worker is offline, paused or incompatible; nothing has been submitted."
          : "Run queued for your selected agent. Track each task below; queued is not submitted.");
  };
  function goToNextStep() {
    if (nextStep === 'profile') setEditingProfile(true);
    if (nextStep === 'preferences') setEditingSettings(true);
    const target = nextStep === 'computer' && !hasPairedComputer ? 'personal-agent-setup' : `pipeline-${nextStep}`;
    requestAnimationFrame(() => document.getElementById(target)?.focus());
  }
  const status = !snapshot ? (error ? 'Status unavailable' : 'Checking your setup…') : !hasPairedComputer ? (pairingRevoked ? 'Previous computer pairing revoked' : 'No computer paired yet') : readiness?.label ?? 'Select your local agent';
  return <section className={`${cardCls} mt-5 overflow-hidden`} aria-label="Application pipeline">
    <div className="flex flex-wrap items-center justify-between gap-2 p-5">
      <div><h3 ref={heading} tabIndex={-1} className="text-lg font-bold">Application setup</h3><p className="mt-1 text-sm text-fnt">Choose a computer, review your resume, then set your preferences. Saving adds your details to your account. It does not submit a job application.</p></div>
      <button type="button" className={btnGhost + btnSm} aria-expanded={open} onClick={() => setOpen(value => !value)}>{open ? "Close pipeline controls" : "Open pipeline controls"}</button>
      <div className="w-full text-[12px] text-mut" role="status">{status}</div>
      {!canRun && <p className="w-full text-[12px] text-warn">Auto-apply access is inactive. You can still inspect your data, cancel queued runs, pause an agent and revoke saved answers.</p>}
      {error && <p role="alert" className="w-full text-sm text-red-400">{error}</p>}
      {message && <p role="status" className="w-full text-sm font-semibold text-ink">{message}</p>}
      {open && approvedRunId && tasks.some(task => task.runId === approvedRunId) && <button type="button" className={btnGhost + btnSm} onClick={() => { setTimelineOpen(true); requestAnimationFrame(() => document.getElementById(`pipeline-run-${approvedRunId}`)?.focus()); }}>View approved posting in timeline</button>}
      {refreshWarning && <p role="alert" className="w-full text-sm text-warn">{refreshWarning}</p>}
    </div>
    {(open || dirty) && <div hidden={!open} className="space-y-4 border-t border-line/10 p-5" aria-busy={busy}>
      {snapshot && privateData && <section aria-label="Setup checklist" className="rounded-xl border border-line/15 bg-deep/35 p-4">
        <div className="flex items-center justify-between gap-2">
          <h4 className="text-[14px] font-bold">Setup checklist</h4>
          <CollapseButton open={checklistOpen} onToggle={toggleChecklist} label="Setup checklist" controls={panelBodyId("pipeline.checklist")} />
        </div>
        <CollapsibleBody id={panelBodyId("pipeline.checklist")} open={checklistOpen}>
          <ol className="grid gap-2 text-sm sm:grid-cols-3">
            <li><b>1. Computer</b><br />{selectedAgent ? selectedAgent.label : 'Not selected'}</li>
            <li><b>2. Resume and profile</b><br />{profileDirty ? 'Unsaved changes' : profileReady ? 'Ready' : 'Needs review'}</li>
            <li><b>3. Preferences</b><br />{settingsDirty ? 'Unsaved changes' : snapshot.settings.data.enabled ? 'Enabled' : 'Not enabled'}</li>
          </ol>
          {nextStep !== 'run' && canRun && <button type="button" className={btnPrimary + ' mt-3'} onClick={goToNextStep}>
            {nextStep === 'computer' ? hasPairedComputer ? 'Choose your computer' : pairingRevoked ? 'Pair this computer again' : 'Pair your computer' : nextStep === 'profile' ? 'Review your resume and profile' : 'Choose job preferences'}
          </button>}
        </CollapsibleBody>
      </section>}
      <div className="flex flex-wrap items-end gap-2">
        <label className="min-w-48 flex-1 text-sm">Your paired computer
          <select id="pipeline-computer" className="inp mt-1 w-full" aria-label="Pipeline agent" value={bindingId} onChange={event => requestComputer(event.target.value)}>
            <option value="">Select an agent explicitly</option>{snapshot?.agents.filter(agent => !agent.revokedAt).map(agent => <option key={agent.bindingId} value={agent.bindingId}>{agent.label} · {agentReadiness(agent).label}</option>)}
          </select>
        </label>
        <button type="button" className={btnGhost + btnSm} disabled={busy} onClick={() => void reload(true)}>Reload pipeline</button>
      </div>
      {switchTarget !== null && <div className="rounded-lg border border-warn/40 p-3 text-sm"><p role="alert">Switching computers will discard your unsaved changes. Keep editing to save them first.</p>
        <button type="button" className={btnPrimary + btnSm + ' mt-2'} onClick={() => setSwitchTarget(null)}>Keep editing</button>{' '}
        <button type="button" className={btnGhost + btnSm} onClick={() => chooseBinding(switchTarget)}>Discard and switch computer</button>
      </div>}
      {!snapshot && <p className="text-sm text-warn">We couldn’t load your setup. Use Reload pipeline to try again. No application has been requested.</p>}
      {snapshot && <>
        {privateData && <>
          <div id="pipeline-profile" tabIndex={-1} className="rounded-xl border border-line/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="text-base font-bold">{ownProfile ? `Profile saved · Resume ${ownProfile.resumeApproved ? 'approved' : 'not approved'}` : 'Review your resume and profile'}</h4>
              <div className="flex flex-wrap items-center gap-2">
                {!showProfile && <button type="button" className={btnGhost + btnSm} onClick={() => setEditingProfile(true)}>Edit profile</button>}
                {showProfile && (ownProfile || profileDirty) && <button type="button" className={btnGhost + btnSm} disabled={busy} onClick={() => { setProfileDirty(false); setProfileReset(n => n + 1); setEditingProfile(false); }}>{profileDirty ? 'Discard profile changes' : 'Close profile editor'}</button>}
                <CollapseButton open={profileOpen} onToggle={toggleProfile} label="Profile and resume" controls={panelBodyId("pipeline.profile")} />
              </div>
            </div>
            <CollapsibleBody id={panelBodyId("pipeline.profile")} open={profileOpen}>
              {profileConflict && <div className="my-2 text-sm"><p role="alert">Your profile was changed elsewhere. Your edits are still shown below. Copy anything you want to keep before loading the saved profile.</p>
                <button type="button" className={btnGhost + btnSm} onClick={() => { setProfileDirty(false); setEditingProfile(true); }}>Load saved profile</button></div>}
              {showProfile && <PipelineProfileForm key={`profile:${bindingId}:${profileBase?.revision ?? 'none'}:${profileReset}`} profile={profileBase} busy={busy} canEdit={canRun && !profileConflict} saving={savingForm === 'profile'} onDirtyChange={setProfileDirty} onConfirm={confirmProfile}
                onImport={async () => { const client = api.current, version = generation.current; if (!client || !current(version) || !access.current) return null; const draft = await client.importDraft(); return current(version) && access.current ? draft : null; }} />}
            </CollapsibleBody>
          </div>
          <div id="pipeline-preferences" tabIndex={-1} className="rounded-xl border border-line/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-base font-bold">Job preferences</h4>
              <CollapseButton open={preferencesOpen} onToggle={togglePreferences} label="Job preferences" controls={panelBodyId("pipeline.preferences")} />
            </div>
            <CollapsibleBody id={panelBodyId("pipeline.preferences")} open={preferencesOpen}>
              {settingsConflict && <div className="my-2 text-sm"><p role="alert">Your preferences were changed elsewhere. Your edits are still shown below. Copy anything you want to keep before loading the saved preferences.</p>
                <button type="button" className={btnGhost + btnSm} onClick={() => { setSettingsDirty(false); setEditingSettings(true); }}>Load saved preferences</button></div>}
              {showSettings && preferencesBase ? <PipelineSettingsForm key={`settings:${bindingId}:${preferencesBase.revision}`} value={preferencesBase.data} busy={busy} canEdit={canRun && !settingsConflict} saving={savingForm === 'preferences'} onDirtyChange={setSettingsDirty}
                onSave={async settings => { if (settingsConflict) return; await operation(client => client.putSettings({ expectedRevision: preferencesBase.revision, settings }), () => 'Preferences saved. Pending approvals must be checked again.', false, saved => {
                  setSnapshot(previous => previous ? { ...previous, settings: saved } : null);
                  setPrivateData(previous => previous ? { ...previous, learning: null } : null);
                  setSettingsDirty(false); setEditingSettings(false);
                  onMatchingChanged?.();
                }, 'preferences'); }} /> : <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm text-fnt">{!snapshot.settings.data.enabled ? 'Not enabled. You can set this up after reviewing your resume.' : snapshot.settings.data.autoSubmit ? 'Auto-submit eligible matches · Your permission for similar jobs on each site is still required.' : 'Review matches myself · No automatic submission.'}</p>
                  <button type="button" className={btnGhost + btnSm} onClick={() => setEditingSettings(true)}>Edit preferences</button></div>}
            </CollapsibleBody>
          </div>
        </>}
        {postingSelection && !selectedAgent && canRun && <p className="text-sm text-fnt">Choose a paired computer to preview the selected {parseManualCaptureUrl(postingSelection.url) ? "captured" : "Greenhouse"} posting. Nothing was queued.</p>}
        {privateData && selectedAgent && canRun && <PipelineExactPosting key={`exact:${bindingId}:${postingSelection && !parseManualCaptureUrl(postingSelection.url) ? postingSelection.requestId : 0}`} initialUrl={postingSelection && !parseManualCaptureUrl(postingSelection.url) ? postingSelection.url : undefined} agentLabel={selectedAgent.label} busy={busy} canQueue={runnable}
          profileRevision={ownProfile?.revision} settingsRevision={snapshot.settings.revision} answersRevision={ownProfile?.answersRevision}
          onImport={url => operation(client => client.importExactJob(url, bindingId), () => "Exact posting saved for preview. Nothing was queued.")}
          onSwitch={post => operation(async client => {
            await client.switchToExactOnly(bindingId);
            return client.previewExactPosting(post.id, bindingId);
          }, () => "This computer now accepts exact postings only. Nothing was queued.")}
          onQueue={(post, mode, approvalId) => operation(client => client.queueExactPosting(post, mode, approvalId), () => mode === "review"
            ? "One exact posting is ready for manual review. Nothing was submitted."
            : "One exact posting was queued for automatic submission. Check Task timeline for confirmation.", false, run => { detailedRun.current = run.id; setApprovedRunId(run.id); })}
        />}
        {privateData && selectedAgent && canRun && <PipelineManualCapture key={`manual:${bindingId}:${postingSelection && parseManualCaptureUrl(postingSelection.url) ? postingSelection.requestId : 0}`} userId={userId} bindingId={bindingId} agentLabel={selectedAgent.label} busy={busy} canQueue={runnable}
          profileRevision={ownProfile?.revision} settingsRevision={snapshot.settings.revision} answersRevision={ownProfile?.answersRevision}
          initialUrl={postingSelection && parseManualCaptureUrl(postingSelection.url) ? postingSelection.url : undefined}
          onList={() => { const client = api.current; if (!client) return Promise.resolve([]); return client.listManualCaptures(); }}
          onSave={input => operation(client => client.saveManualCapture(input), () => "Private capture saved. Nothing was queued or submitted.")}
          onPreview={captureId => operation(client => client.previewManualCapture(captureId, bindingId), () => "Private capture previewed. Nothing was queued.")}
          onSwitch={captureId => operation(async client => {
            await client.switchToExactOnly(bindingId);
            return client.previewManualCapture(captureId, bindingId);
          }, () => "This computer now accepts exact postings only. Nothing was queued.")}
          onQueue={(post, mode, approvalId) => operation(client => client.queueExactPosting(post, mode, approvalId), () => "One manual capture is ready for manual review. Nothing was submitted.", false, run => { detailedRun.current = run.id; setApprovedRunId(run.id); })}
        />}
        <div className="flex flex-wrap items-end gap-2 rounded-lg border border-line/10 p-3">
          {!selectedAgent?.exactOnly && <>
            <label className="text-[12px]">Maximum tasks this run<input className="inp mt-1 block w-28" aria-label="Pipeline run task limit" type="number" min="1" max="100" value={limit} disabled={busy || !canRun} onChange={event => setLimit(Number(event.target.value))} /></label>
            <button type="button" className={btnPrimary + btnSm} disabled={busy || !canRun || !runnable} onClick={() => void requestRun()}>Run my pipeline</button>
          </>}
          {selectedAgent?.exactOnly && <p className="w-full text-sm text-fnt">This computer processes only the exact postings you approve above.</p>}
          <button type="button" className={btnDanger + btnSm} disabled={busy || !snapshot.settings.data.enabled} onClick={() => void operation(client => client.putSettings({ expectedRevision: snapshot.settings.revision, settings: { ...snapshot.settings.data, enabled: false, autoSubmit: false } }), () => "Pipeline disabled. Future cycles are stopped; ambiguous past submission attempts remain unverified.", true)}>Turn pipeline off</button>
          <button type="button" className={btnDanger + btnSm} disabled={busy || !selectedAgent} onClick={() => void sendCommand("pause")}>Pause selected agent</button>
          <button type="button" className={btnGhost + btnSm} disabled={busy || !canRun || !selectedAgent} onClick={() => void sendCommand("resume")}>Resume selected agent</button>
          <p className="w-full text-sm text-fnt">{dirty ? 'Save or discard your changes before starting a run.' : stale ? 'Reload the pipeline to check your current settings before starting a run.' : !runnable ? 'Finish the setup checklist before starting a run.' : snapshot.settings.data.autoSubmit ? 'Saved mode: auto-submit eligible matches with your current permission. Jobs that need your input wait for review.' : 'Saved mode: review only. No automatic submissions.'} {selectedAgent && !readiness?.ready && ' A requested run will stay in the queue.'} {selectedAgent && !readiness?.online && 'Start the companion on that computer without creating a new pairing code.'}</p>
        </div>
        <details className="rounded-xl border border-line/10 p-4"><summary className="cursor-pointer font-semibold">Computer and sign-in tools</summary>
          <p className="my-2 text-sm text-fnt">Telegram is optional. Keep the paired computer online when you want it to process jobs.</p>
          <p className="text-xs text-mut">{selectedAgent ? `Worker version: ${selectedAgent.engineVersion ?? 'not reported'} · Last heartbeat: ${selectedAgent.heartbeatAt ? new Date(selectedAgent.heartbeatAt).toLocaleString() : 'never'}.` : 'No computer selected.'}</p>
          <details className="my-2 text-sm"><summary className="cursor-pointer">Manual installation instructions</summary><p>Install Chromium once with <code>npm run apply:setup</code>, then start <code>npm run apply:companion</code> on the computer that will process jobs. Only create a pairing code when the companion asks for one.</p></details>
        <section aria-label="Selected agent sessions" className="mt-3">
          <h4 className="text-[14px] font-bold">Sign-in and session checks · selected agent only</h4>
          <p className="mt-1 text-[11px] text-mut">Passwords, cookies and binding secrets never appear here. Sign in in the local browser yourself; session metadata is observed by that same agent, not by this web browser.</p>
          <p className="mt-1 text-[11px] text-mut">Portal commands use an eligible application belonging to this agent. Question review opens the exact application linked to that question; a sign-in command is not an application review or submission.</p>
          <div className="mt-2 flex flex-wrap items-end gap-2"><label className="text-[12px]">Exact portal<input className="inp mt-1 block" aria-label="Selected agent portal" list="pipeline-portals" value={portal} onChange={event => setPortal(event.target.value)} disabled={busy || !canRun || !selectedAgent} maxLength={200} /><datalist id="pipeline-portals">{portals.map(value => <option key={value} value={value} />)}</datalist></label>
            <button type="button" className={btnGhost + btnSm} disabled={busy || !canRun || !selectedAgent || !portal.trim()} onClick={() => void sendCommand("retry_login", portal.trim())}>Sign in on selected agent</button>
            <button type="button" className={btnGhost + btnSm} disabled={busy || !canRun || !selectedAgent || !portal.trim()} onClick={() => void sendCommand("check_session", portal.trim())}>Check selected agent session</button>
          </div>
          {sessions.length === 0 && <p className="mt-2 text-[12px] text-mut">No observed sessions for this selected agent.</p>}
          <ul className="mt-2 space-y-1 text-[12px]">{sessions.map(session => <li key={session.portal}>{session.portal} · {session.status === "authenticated" ? "Sign-in observed" : session.status.replaceAll("_", " ")} · Checked {new Date(session.checkedAt).toLocaleString()}{session.accountLabel ? ` · ${session.accountLabel}` : ""}</li>)}</ul>
          {command && <p className="mt-2 text-[11px] text-mut">Last command: {command.type.replaceAll("_", " ")} · {command.status}. Session verification must be observed separately.</p>}
        </section></details>
        {privateData ? <>
          <section aria-label="Pipeline action needed" className="rounded-xl border border-line/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[14px] font-bold">Action needed · answer once in the same context</h4>
              <CollapseButton open={actionOpen} onToggle={toggleAction} label="Action needed" controls={panelBodyId("pipeline.action")} />
            </div>
            <CollapsibleBody id={panelBodyId("pipeline.action")} open={actionOpen}>
              <p className="mt-1 text-[12px] text-mut">Unknown answers stay blank. The backend batches the same meaning, control, offered options and context. No blanket global answer or legal consent is inferred.</p>
              {!bindingId ? <p className="mt-2 text-[12px]">Select the agent whose applications you want to review.</p> : questions.length === 0 ? <p className="mt-2 text-[12px]">No new questions waiting for this agent.</p> : <div className="mt-3 space-y-3">{questions.map(question => <PipelineQuestionCard key={`${question.id}:${question.profileRevision}`} question={question} tasks={tasks} busy={busy} canAnswer={canRun}
                onAnswer={async input => { await operation(client => client.answerQuestion(question, input), () => "Answer confirmed for the displayed scope. Matching tasks may resume after all their required questions are resolved."); }}
                onOpen={async () => { await sendCommand("open_question", undefined, question.id); }} />)}</div>}
            </CollapsibleBody>
          </section>
          <section aria-label="Manual queue and match learning" className="rounded-xl border border-line/10 p-4">
            <details open={manualQueueOpen} onToggle={event => { const next = event.currentTarget.open; if (next !== manualQueueOpen) setManualQueueOpen(next); }}>
            <summary className="cursor-pointer text-[14px] font-bold">Manual queue and match learning · selected agent</summary>
            <p className="mt-1 text-[12px] text-mut">Skipped, filtered and close-match jobs are retained, not deleted. Apply/skip choices are scoped preferences only; they never grant submission permission or override factual vetoes. A yes to a skill-gap question only suggests a manual profile update and exact resume reapproval.</p>
            {privateData.learningError && <p className="mt-2 text-[12px] text-warn">{privateData.learningError} Learning actions and manual-open commands are disabled. Existing controls and exact job links remain available.</p>}
            {!bindingId ? <p className="mt-2 text-[12px]">Select an agent to inspect its retained candidates.</p> : !tasks.length ? <p className="mt-2 text-[12px]">No retained tasks for this agent.</p> : <div className="mt-3 space-y-3">{tasks.filter(task => !!task.matchDecision || ["manual_actionable", "waiting_match_answer", "manual_applied", "user_skipped", "filtered", "waiting_review", "unsupported", "unverified"].includes(task.status)).map(task => <PipelineMatchLearningCard
              key={`${bindingId}:${task.id}:${task.profileRevision}:${task.settingsRevision}:${privateData.profile?.revision}:${snapshot.settings.revision}:${task.matchDecision?.status}:${privateData.learning ? "available" : "unavailable"}`}
              task={task} euHandoff={euHandoff(task)} outcomeLabel={describeTaskOutcome(task, runs.find(run => run.id === task.runId), readiness, privateData.learning?.receipts ?? []).label} learning={privateData.learning} profileRevision={privateData.profile?.revision} settingsRevision={snapshot.settings.revision} busy={busy} canEdit={canRun}
              onFeedback={async input => { await operation(client => client.recordMatchFeedback(input), () => "Match preference recorded for the displayed scope and revisions. Nothing was submitted or authorized; factual vetoes still apply."); }}
              onQuestion={async input => { await operation(client => client.answerMatchQuestion(input), () => input.answer === "yes" ? "Match answer recorded. Manually edit your verified profile and reapprove your exact resume before reconsideration. No skill was added and nothing was submitted." : "Match answer recorded. No profile facts or application permissions were created."); }}
              onReport={async input => { await operation(client => client.reportManualApplication(input), () => "Manual application self-report recorded. It is not observed evidence and gives no autonomy graduation credit."); }}
              onGrant={async input => { await operation(client => client.grantMatchAutonomy(input), () => "Scoped autonomy granted after server checks, bound to this similarity, portal, revisions and expiry. Pipeline settings were not enabled; factual safety checks still apply."); }}
              onOpen={async () => {
                const eu = needsGreenhouseExactReview(task.job.jobUrl);
                if (parseManualCaptureUrl(task.job.jobUrl)) { setMessage("Use the original posting link. A private manual capture has no local-agent handoff."); return; }
                if (eu && !euHandoff(task)) { setMessage("Use the original posting link; a current compatible computer is required for handoff."); return; }
                const result = await operation(client => client.requestCommand(bindingId, "open_manual", { taskId: task.id }), () => eu
                  ? "Manual link handoff requested. No application was sent and no receipt was recorded."
                  : "Exact manual-open command queued. The local agent may only open this job, never fill or click Apply. An independently observed manual receipt is required; queue acknowledgement is not submission proof.");
                if (result) setCommand(result);
              }}
            />)}</div>}
            <h5 className="mt-4 text-[13px] font-bold">Learning history · this account</h5>
            <p className="mt-1 text-[11px] text-mut">History spans your own agents; grants/preferences only apply at their exact profile/settings revisions. Revocation remains available without auto-apply access.</p>
            {privateData.learning && <>
              {!privateData.learning.feedback.length && !privateData.learning.grants.length && <p className="mt-2 text-[12px]">No saved match preferences or autonomy grants.</p>}
              <ul className="mt-2 space-y-2">{privateData.learning.feedback.map(feedback => <li key={feedback.id} className="rounded-lg border border-line/10 p-3 text-[12px]">
                <b>User preference: {feedback.verdict} · {feedback.scope === "exact" ? "exact job only" : "similarity fingerprint"}</b>
                <p className="mt-1 break-all text-[11px]">{feedback.similarityKey} · Portal: {feedback.portal || "unverified"}</p>
                <a className="mt-1 inline-block underline" href={feedback.jobUrl} target="_blank" rel="noopener noreferrer">View preference job</a>
                <p className="mt-1 text-[11px] text-mut">Profile {feedback.profileRevision} / Preferences {feedback.settingsRevision} · {feedback.revokedAt ? "Revoked · not applicable" : feedback.profileRevision !== privateData.profile?.revision || feedback.settingsRevision !== snapshot.settings.revision ? "Stale revisions · not applicable" : "Current preference only · not permission to apply"}</p>
                {!feedback.revokedAt && <button type="button" className={btnDanger + btnSm + " mt-2"} disabled={busy} onClick={() => void operation(client => client.revokeLearning({ feedbackId: feedback.id }), () => "Match preference revoked. Future decisions must reread the learning ledger.", true)}>Revoke match preference</button>}
              </li>)}</ul>
              <ul className="mt-2 space-y-2">{privateData.learning.grants.map(grant => <li key={grant.id} className="rounded-lg border border-line/10 p-3 text-[12px]">
                <b>Explicit autonomy grant · {grant.portal}</b><p className="mt-1 break-all text-[11px]">{grant.similarityKey}</p>
                <p className="mt-1 text-[11px] text-mut">Profile {grant.profileRevision} / Preferences {grant.settingsRevision} · Expires {new Date(grant.expiresAt).toLocaleString()} · {grant.revokedAt ? "Revoked · not applicable" : Date.parse(grant.expiresAt) <= Date.now() ? "Expired · not applicable" : grant.profileRevision !== privateData.profile?.revision || grant.settingsRevision !== snapshot.settings.revision ? "Stale revisions · not applicable" : "Current scoped grant · factual gates still required"}</p>
                {!grant.revokedAt && <button type="button" className={btnDanger + btnSm + " mt-2"} disabled={busy} onClick={() => void operation(client => client.revokeLearning({ grantId: grant.id }), () => "Scoped autonomy grant revoked. Future submissions must recheck permission.", true)}>Revoke autonomy grant</button>}
              </li>)}</ul>
            </>}
            </details>
          </section>
          <section aria-label="Pipeline answer bank" className="rounded-xl border border-line/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[14px] font-bold">Verified answer bank · revision {privateData.answersRevision}</h4>
              <CollapseButton open={answersOpen} onToggle={toggleAnswers} label="Verified answer bank" controls={panelBodyId("pipeline.answers")} />
            </div>
            <CollapsibleBody id={panelBodyId("pipeline.answers")} open={answersOpen}>
              <p className="mt-1 text-[11px] text-mut">Revoking an answer invalidates pending approvals. Expired or prior-profile answers are not reusable.</p>
              {!privateData.answers.length && <p className="mt-2 text-[12px]">No confirmed answers saved.</p>}
              <ul className="mt-2 space-y-2">{privateData.answers.map(answer => <li key={answer.id} className="rounded-lg border border-line/10 p-3 text-[12px]">
                <b>{answer.questionText}</b><p className="mt-1 whitespace-pre-wrap break-words">{answer.answer}</p><p className="mt-1 text-[11px] text-mut">User-confirmed · {answer.scope}{answer.scopeKey ? `: ${answer.scopeKey}` : ""} · Profile revision {answer.profileRevision} · Confirmed {new Date(answer.confirmedAt).toLocaleString()} · Expires {answer.expiresAt ? new Date(answer.expiresAt).toLocaleString() : "no expiry"}</p>
                <p className="mt-1 text-[11px] text-mut">{answer.revokedAt ? "Revoked · not reusable" : answer.expiresAt && Date.parse(answer.expiresAt) <= Date.now() ? "Expired · not reusable" : answer.profileRevision !== privateData.profile?.revision ? "Profile changed · not reusable" : "Confirmed for this scope and exact question context"}</p>
                {!answer.revokedAt && <button type="button" className={btnDanger + btnSm + " mt-2"} disabled={busy} onClick={() => void operation(client => client.revokeAnswer(answer.id), () => "Saved answer revoked. Pending approvals must be checked again.", true)}>Revoke saved answer</button>}
              </li>)}</ul>
            </CollapsibleBody>
          </section>
          <section aria-label="Private board discovery" className="rounded-xl border border-line/10 p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h4 className="text-[14px] font-bold">Add a private discovery candidate</h4>
              <CollapseButton open={boardsOpen} onToggle={toggleBoards} label="Private board discovery" controls={panelBodyId("pipeline.boards")} />
            </div>
            <CollapsibleBody id={panelBodyId("pipeline.boards")} open={boardsOpen}>
              <p className="mt-1 text-[12px] text-mut">Adding a board does not approve it for auto-submit. New boards remain discovery candidates; unsupported forms require manual review.</p>
              <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void operation(client => client.addBoard(boardUrl.trim(), boardLabel), () => "Private board added as a discovery candidate, not an auto-submit site."); }}>
                <label className="flex-1 text-[12px]">Public HTTPS board URL<input className="inp mt-1 w-full" aria-label="Private discovery board URL" value={boardUrl} onChange={event => setBoardUrl(event.target.value)} disabled={busy || !canRun} maxLength={2048} /></label>
                <label className="text-[12px]">Label<input className="inp mt-1 block" aria-label="Private discovery board label" value={boardLabel} onChange={event => setBoardLabel(event.target.value)} disabled={busy || !canRun} maxLength={200} /></label>
                <button type="submit" className={btnGhost + btnSm} disabled={busy || !canRun || !boardUrl.trim()}>Add discovery candidate</button>
              </form>
              <ul className="mt-2 text-[12px]">{privateData.boards.map(board => <li key={board.id}>{board.label} · {board.status} · {board.host} · discovery only</li>)}</ul>
            </CollapsibleBody>
          </section>
        </> : <p className="text-[12px] text-mut">Loading your own verified profile, questions and answer bank…</p>}
        <section aria-label="Pipeline task timeline" className="rounded-xl border border-line/10 p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h4 className="text-[14px] font-bold">Task timeline · selected agent</h4>
            <CollapseButton open={timelineOpen} onToggle={toggleTimeline} label="Task timeline" controls={panelBodyId("pipeline.timeline")} />
          </div>
          <CollapsibleBody id={panelBodyId("pipeline.timeline")} open={timelineOpen}>
            <p className="mt-1 text-[11px] text-mut">{selectedAgent?.exactOnly ? "This computer processes only individually approved postings. A review-only task waits for you, not for automatic submission." : "With enabled preferences, the selected worker can continue matching new jobs after your first broad run. Cancel stops that run only; turn the pipeline off to stop future cycles."} A completed run means processing ended, not that a job was submitted.</p>
            {!bindingId ? <p className="mt-2 text-[12px]">Select an agent to inspect its runs and tasks.</p> : !runs.length ? <p className="mt-2 text-[12px]">No recorded runs for this agent.</p> : <ul className="mt-3 space-y-2">{runs.map(run => {
              const runTasks = tasks.filter(task => task.runId === run.id), exact = run.scope === "exact";
              const canCancel = ["queued", "running"].includes(run.status) && (!exact || runTasks.some(task => ["queued", "in_progress", "waiting_review", "waiting_login", "waiting_answer", "waiting_match_answer"].includes(task.status)));
              return <TimelineRun key={run.id} run={run} runTasks={runTasks} exact={exact} canCancel={canCancel} busy={busy}
                readiness={readiness} receipts={privateData?.learning?.receipts ?? []}
                onCancel={() => void operation(client => client.cancelRun(run.id), () => "Run cancelled. Attempts that may have crossed submission remain unverified; do not retry them blindly.", true)}
                onLoadDetails={() => { detailedRun.current = run.id; void reload(true); }} />;
            })}</ul>}
          </CollapsibleBody>
        </section>
      </>}
    </div>}
  </section>;
}
