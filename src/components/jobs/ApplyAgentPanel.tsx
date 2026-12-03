import { useCallback, useEffect, useState } from "react";
import { APPLY_AGENT_BINDINGS_CHANGED, createPairingCode, listAgentBindings, revokeAgentBinding, type ApplyAgentBinding, type PairingCode } from "../../services/applyAgent";
import { checkLocalApplyAgent, type LocalAgentState } from "../../services/applyAgentBridge";
import { btnDanger, btnGhost, btnPrimary, btnSm, Chip } from "../ui";
import { CompanionSetupApproval, companionInstallerUrl, useCompanionSetupId } from "./CompanionSetupApproval";

const WINDOWS_INSTALLER = companionInstallerUrl(import.meta.env.VITE_APPLY_WINDOWS_INSTALLER_URL);

export default function ApplyAgentPanel({ canPair }: { canPair: boolean }) {
  const [bindings, setBindings] = useState<ApplyAgentBinding[] | null>(null);
  const [pairing, setPairing] = useState<PairingCode | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [local, setLocal] = useState<LocalAgentState | "checking" | null>(null);
  const setupId = useCompanionSetupId();
  const windows = /Windows/i.test(navigator.userAgent);
  const onlyRevoked = !!bindings?.length && bindings.every(binding => binding.revoked_at);
  const refresh = useCallback(async (notify = false) => {
    try {
      setBindings(await listAgentBindings());
      if (notify) window.dispatchEvent(new Event(APPLY_AGENT_BINDINGS_CHANGED));
    }
    catch (e) { setError(e instanceof Error ? e.message : "Agent service unavailable"); }
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);
  const onPaired = useCallback(() => { void refresh(true); }, [refresh]);
  useEffect(() => {
    if (!pairing) return;
    const timer = setTimeout(() => setPairing(null), Math.max(0, +new Date(pairing.expires_at) - Date.now()));
    return () => clearTimeout(timer);
  }, [pairing]);

  const create = async () => {
    setBusy(true); setError(null);
    try { setPairing(await createPairingCode()); }
    catch (e) { setError(e instanceof Error ? e.message : "Pairing unavailable"); }
    finally { setBusy(false); }
  };
  const revoke = async (id: string) => {
    setBusy(true); setError(null);
    try { await revokeAgentBinding(id); await refresh(true); }
    catch (e) { setError(e instanceof Error ? e.message : "Revocation failed"); }
    finally { setBusy(false); }
  };

  return (
    <section id="personal-agent-setup" tabIndex={-1} className="mt-4 rounded-xl border border-line/10 bg-deep/40 p-4" aria-label="Personal agent">
      <h4 className="text-[14px] font-bold">🔗 Your personal agent</h4>
      <p className="mt-1 text-[12px] text-fnt">Pair your local runner with this account. It gets a revocable token—not the project service key. Browser sessions and reports stay in its private local directory.</p>
      {canPair && setupId && <CompanionSetupApproval key={setupId} id={setupId} onPaired={onPaired} />}
      {canPair && windows && WINDOWS_INSTALLER && <div className="mt-3 space-y-2 text-[12px]">
        <a className={btnPrimary + btnSm} href={WINDOWS_INSTALLER}>Set up on Windows</a>
        <p>Open the downloaded InterviewIQ installer once. It includes everything the companion needs, and opens Jobs to approve this computer. No terminal commands.</p>
        <p>Already installed? Open InterviewIQ Companion from Start. For a revoked device, use InterviewIQ Companion (Repair) after revoking that device in Jobs.</p>
      </div>}
      {(!windows || !WINDOWS_INSTALLER) && <div className="mt-3 flex flex-wrap gap-2">
        <button className={btnPrimary + btnSm} disabled={busy || !canPair} onClick={() => void create()}>Create pairing code</button>
      </div>}
      <div className="mt-3 flex flex-wrap gap-2">
        <button className={btnGhost + btnSm} disabled={busy} onClick={() => { setError(null); void refresh(true); }}>Refresh agents</button>
      </div>
      {canPair && <div className="mt-3 space-y-2 text-[12px]">
        {(!windows || !WINDOWS_INSTALLER) && <>
          <p>Install Chromium once with <code>npm run apply:setup</code>, then run <code>npm run apply:companion</code> on the computer that will process jobs.</p>
          {onlyRevoked ? <p>The old binding stays revoked. To pair again, run <code>npm run apply:companion -- --repair</code> and give it a new one-time code.</p> : <p>If this computer is already paired to this account, restart the companion without a new code.</p>}
        </>}
        <button className={btnGhost + btnSm} disabled={local === "checking"} onClick={async () => { setLocal("checking"); setLocal(await checkLocalApplyAgent()); }}>Check this computer</button>
        {local && <p role="status">{{ checking: "Looking for the companion…", available: "Local companion detected. Refresh agents to check your account pairing and worker status.", incompatible: "Local companion version is incompatible. Update the companion and try again.", unreachable: "Local companion could not be reached. Start it and check your browser’s local-network permission. Your cloud pairing has not changed." }[local]}</p>}
      </div>}
      {!canPair && <p className="mt-2 text-[12px] text-mut">An active auto-apply grant is required to pair or run. You can still revoke existing agents.</p>}
      {pairing && (
        <div className="mt-3 space-y-2 rounded-lg border border-ok/30 bg-ok/10 p-3 text-[12px]">
          <p>Paste this single-use code into the companion’s terminal prompt, then select <b>Refresh agents</b>:</p>
          <code className="block break-all font-mono font-bold">{pairing.code}</code>
          <p>Expires {new Date(pairing.expires_at).toLocaleTimeString()}. Do not share it or paste it into chat.</p>
          <button className={btnGhost + btnSm} onClick={() => void navigator.clipboard.writeText(pairing.code).catch(() => setError("Clipboard unavailable; select the code to copy."))}>Copy pairing code</button>
        </div>
      )}
      {error && <p role="alert" className="mt-3 text-[12px] text-red-400">{error}</p>}
      <div className="mt-3 space-y-2">
        {bindings?.length === 0 && <p className="text-[12px] text-mut">No paired agents yet.</p>}
        {bindings?.map(binding => (
          <div key={binding.binding_id} className="flex flex-wrap items-center gap-2 text-[12px]">
            <span className="font-semibold">{binding.label}</span>
            <span className="text-mut">ID ending in {binding.binding_id.slice(-8)}</span>
            <Chip tone={binding.revoked_at ? "default" : "ok"}>{binding.revoked_at ? "revoked" : "paired"}</Chip>
            <span className="text-mut">{binding.last_used_at ? `Last used ${new Date(binding.last_used_at).toLocaleString()}` : "Not used yet"}</span>
            {!binding.revoked_at && <button className={btnDanger + btnSm} disabled={busy} onClick={() => void revoke(binding.binding_id)}>Revoke agent</button>}
          </div>
        ))}
      </div>
    </section>
  );
}
