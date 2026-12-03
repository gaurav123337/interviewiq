import { getCloudState, getSupabaseClient } from "./cloud";

// Bindings can change outside the pipeline panel, including after CLI pairing.
export const APPLY_AGENT_BINDINGS_CHANGED = "interviewiq:apply-agent-bindings-changed";

export interface ApplyAgentBinding {
  binding_id: string;
  label: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

export interface PairingCode {
  id: string;
  code: string;
  expires_at: string;
}

async function control(operation: string, extra: Record<string, unknown> = {}): Promise<Record<string, unknown>> {
  if (!getCloudState().user) throw new Error("Sign in to manage your personal agent");
  const client = await getSupabaseClient();
  if (!client) throw new Error("cloud not configured");
  const { data, error } = await client.functions.invoke("apply-agent", { body: { operation, ...extra } });
  if (error) throw new Error(error.message);
  if (!data?.ok) throw new Error(String(data?.error ?? "Personal agent service unavailable"));
  return data as Record<string, unknown>;
}

export interface CompanionSetup { label: string; repair: boolean; approved: boolean; paired: boolean }

async function companionSetup(operation: "setup.view" | "setup.approve", id: string, accountId: string | undefined): Promise<Record<string, unknown>> {
  const client = await getSupabaseClient();
  const session = (await client?.auth.getSession())?.data.session;
  if (!client || !accountId || session?.user.id !== accountId || getCloudState().user?.id !== accountId) {
    throw new Error("Sign in to the account that should own this computer.");
  }
  // Pin the authorization to the account shown before approval, even if the
  // Supabase client refreshes or switches accounts in another tab.
  const { data, error } = await client.functions.invoke("apply-agent", {
    headers: { Authorization: `Bearer ${session.access_token}` }, body: { operation, id },
  });
  if (getCloudState().user?.id !== accountId) throw new Error("Your account changed. Reopen the companion to try again.");
  if (error || !data?.ok || !data.setup) throw new Error("Setup is unavailable, expired, or belongs to another account. Check your account and reopen the companion.");
  return data.setup as Record<string, unknown>;
}

export async function viewCompanionSetup(id: string, accountId: string | undefined): Promise<CompanionSetup> {
  const setup = await companionSetup("setup.view", id, accountId);
  if (typeof setup.label !== "string" || typeof setup.repair !== "boolean" || typeof setup.approved !== "boolean" || typeof setup.paired !== "boolean") {
    throw new Error("The setup service returned an invalid response.");
  }
  return { label: setup.label, repair: setup.repair, approved: setup.approved, paired: setup.paired };
}

export async function approveCompanionSetup(id: string, accountId: string | undefined): Promise<void> {
  if ((await companionSetup("setup.approve", id, accountId)).approved !== true) throw new Error("The setup service did not approve this device.");
}

export async function createPairingCode(): Promise<PairingCode> {
  return (await control("pair.create")).pairing as PairingCode;
}

export async function listAgentBindings(): Promise<ApplyAgentBinding[]> {
  return ((await control("bindings.list")).bindings as ApplyAgentBinding[]) ?? [];
}

export async function revokeAgentBinding(id: string): Promise<void> {
  await control("bindings.revoke", { binding_id: id });
}

/** Probe only the own-row RPC; a missing migration never falls back to admin. */
export async function personalApplyReady(): Promise<void> {
  const client = await getSupabaseClient();
  if (!client) throw new Error("cloud not configured");
  const { error } = await client.rpc("my_apply_action", { p_action: "results.list", p_args: { limit: 1 } });
  if (error) throw new Error("Personal application data is unavailable until the tenant migration is applied.");
}
