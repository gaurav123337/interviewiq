/* Admin config writes — remote config, job salary enrichment, fetch reports.
   RLS enforces is_admin server-side for every write. */

import { getSupabaseClient } from "../cloud";
import { type RemoteConfig } from "../remoteConfig";
import { refreshAdminData } from "./state";

export async function saveRemoteConfig(patch: Partial<RemoteConfig>): Promise<void> {
  const client = await getSupabaseClient();
  if (!client) throw new Error("Cloud not configured");
  const now = Date.now();
  const rows = Object.entries(patch)
    .filter(([, v]) => v !== undefined)
    .map(([key, value]) => ({ key, value, updated_at: now }));
  if (!rows.length) return;
  const { error } = await client.from("app_config").upsert(rows, { onConflict: "key" });
  if (error) throw new Error(error.message);
  await refreshAdminData().catch(() => {});
}

/** Job salary enrichment — separate app_config row so jobs-fetch can read it. */
export async function saveJobSalaryEnrichment(cfg: { provider: string; country: string; cap: number }): Promise<void> {
  const client = await getSupabaseClient();
  if (!client) throw new Error("Cloud not configured");
  const { error } = await client.from("app_config").upsert(
    { key: "job_salary_enrichment", value: cfg, updated_at: Date.now() },
    { onConflict: "key" }
  );
  if (error) throw new Error(error.message);
}

/** Latest jobs-fetch refresh report. */
export interface JobsFetchReport {
  id: number;
  ran_at: string;
  added: number;
  updated: number;
  total: number;
  per_source: unknown;
  errors: unknown;
}

export interface JobFetchSourceResult {
  source: string;
  state: "healthy" | "empty" | "failed" | "unknown";
  found: number | null;
  error: string | null;
}

function objectRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Admin-only detail. ATS reports are keyed by board; the browser collector
    writes an array of target results. Zero jobs is not itself a failure. */
export function classifyJobsFetchReport(report: Pick<JobsFetchReport, "per_source" | "errors">): JobFetchSourceResult[] {
  const errors = new Map(Object.entries(objectRecord(report.errors)));
  const rows = new Map<string, { found: unknown; error?: unknown }>();
  if (Array.isArray(report.per_source)) {
    for (const value of report.per_source) {
      const { targetId, found, error } = objectRecord(value);
      if (typeof targetId === "string" && targetId.trim()) rows.set(targetId, { found, error });
    }
  } else {
    for (const [source, found] of Object.entries(objectRecord(report.per_source))) rows.set(source, { found });
  }
  for (const source of errors.keys()) {
    if (!rows.has(source)) rows.set(source, { found: null });
  }
  return [...rows].map(([source, row]) => {
    const found = typeof row.found === "number" && Number.isSafeInteger(row.found) && row.found >= 0 ? row.found : null;
    const error = [row.error, errors.get(source)].find((value): value is string => typeof value === "string" && !!value.trim()) ?? null;
    const state = error ? "failed" : found === null ? "unknown" : found > 0 ? "healthy" : "empty";
    return { source, state, found, error };
  });
}

export async function getLastJobsFetchReport(): Promise<JobsFetchReport | null> {
  const client = await getSupabaseClient();
  if (!client) throw new Error("Cloud not configured");
  const { data, error } = await client
    .from("jobs_fetch_reports")
    .select("id, ran_at, added, updated, total, per_source, errors")
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as JobsFetchReport | null;
}
