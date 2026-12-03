import { useEffect, useState } from "react";
import { getCloudState } from "../../services/cloud";
import { approveCompanionSetup, viewCompanionSetup, type CompanionSetup } from "../../services/applyAgent";
import { btnPrimary, btnSm } from "../ui";

export function companionInstallerUrl(value: unknown): string | null {
  return typeof value === "string" && /^https:\/\/github\.com\/gaurav123337\/interviewiq\/releases\/download\/apply-companion-v\d+\.\d+\.\d+\/InterviewIQ-Companion-Windows-x64\.exe$/.test(value) ? value : null;
}

export function useCompanionSetupId() {
  const read = () => /^#\/jobs\?companionSetup=([0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.exec(window.location.hash)?.[1] ?? null;
  const [id, setId] = useState(read);
  useEffect(() => {
    const update = () => setId(read());
    window.addEventListener("hashchange", update);
    return () => window.removeEventListener("hashchange", update);
  }, []);
  return id;
}

export function CompanionSetupApproval({ id, onPaired }: { id: string; onPaired: () => void }) {
  const [account] = useState(() => getCloudState().user);
  const [setup, setSetup] = useState<CompanionSetup | null>(null);
  const [matched, setMatched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = Date.now() + 5 * 60_000;
    const poll = async () => {
      try {
        const next = await viewCompanionSetup(id, account?.id);
        if (!active) return;
        setSetup(next);
        if (next.paired) { onPaired(); return; }
        if (Date.now() < deadline) timer = setTimeout(poll, next.approved ? 2000 : 5000);
      } catch (failure) { if (active) setError(failure instanceof Error ? failure.message : "Companion setup is unavailable."); }
    };
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [id, onPaired, account?.id]);
  return <div className="mt-3 space-y-2 rounded-lg border border-line/30 p-3 text-sm" aria-label="Connect this computer">
    <p className="font-bold">Connect this computer to InterviewIQ</p>
    {error && <p role="alert">{error}</p>}
    {!setup && !error && <p role="status">Checking the installation request…</p>}
    {setup?.paired ? <p role="status">Cloud pairing created. Checking for the worker’s first heartbeat. No application was started by pairing.</p> : setup?.approved ?
      <p role="status">Approved. Waiting for the companion to finish pairing…</p> : setup && !error && <>
        <p>{setup.label} · {account?.email ?? "Your signed-in InterviewIQ account"}</p>
        {setup.repair && <p>This replaces this account’s revoked pairing. It does not reuse the old portal sessions.</p>}
        <p>Only continue if you just opened the companion and its Windows window shows <strong>{id.slice(-6).toUpperCase()}</strong>.</p>
        <label className="block"><input type="checkbox" checked={matched} onChange={event => setMatched(event.target.checked)} /> The code matches the Windows setup window.</label>
        <button className={btnPrimary + btnSm} disabled={!matched || busy} onClick={async () => {
          setBusy(true);
          try { await approveCompanionSetup(id, account?.id); setSetup(previous => previous ? { ...previous, approved: true } : previous); }
          catch (failure) { setError(failure instanceof Error ? failure.message : "Approval failed."); }
          finally { setBusy(false); }
        }}>Connect and start companion</button>
      </>}
  </div>;
}
