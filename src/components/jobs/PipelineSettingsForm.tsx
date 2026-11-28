import { useId, useLayoutEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { btnGhost, btnPrimary, btnSm } from "../ui";
import type { PipelineSettings } from "../../services/applyPipeline";

const bounds = { threshold: [0, 100], maxAgeDays: [1, 90], dailyCap: [0, 100], weeklyCap: [0, 500], employerDailyCap: [0, 20] } as const;
const lists = { roles: [30, 200], locations: [30, 200], countries: [30, 100], excludeCompanies: [100, 200] } as const;
const onePerLine = (key: string) => key === "excludeCompanies" || key === "locations";
const formatList = (value: PipelineSettings, key: keyof typeof lists) => value[key].join(onePerLine(key) ? "\n" : ", ");
function toDraft(value: PipelineSettings) {
  return {
    enabled: value.enabled, autoSubmit: value.autoSubmit, requireWorkAuthorization: value.requireWorkAuthorization, allowSponsorship: value.allowSponsorship,
    roles: formatList(value, "roles"), locations: formatList(value, "locations"), countries: formatList(value, "countries"), excludeCompanies: formatList(value, "excludeCompanies"),
    threshold: String(value.threshold), maxAgeDays: String(value.maxAgeDays), dailyCap: String(value.dailyCap), weeklyCap: String(value.weeklyCap), employerDailyCap: String(value.employerDailyCap),
    salary: value.minimumSalary?.value.toString() ?? "", currency: value.minimumSalary?.currency ?? "", period: value.minimumSalary?.period ?? "",
    quietFrom: value.quietFrom ?? "", quietTo: value.quietTo ?? "", timeZone: value.timeZone,
  };
}
type Draft = ReturnType<typeof toDraft>;
type TextField = { [K in keyof Draft]: Draft[K] extends string ? K : never }[keyof Draft];

function readDraft(draft: Draft, saved: PipelineSettings) {
  const errors: Partial<Record<TextField, string>> = {};
  const settings = { ...saved, enabled: draft.enabled, autoSubmit: draft.autoSubmit, requireWorkAuthorization: draft.requireWorkAuthorization,
    allowSponsorship: draft.allowSponsorship, timeZone: draft.timeZone.trim() };
  for (const key of Object.keys(lists) as (keyof typeof lists)[]) {
    if (draft[key] === formatList(saved, key)) continue;
    // Commas in company names and cities are data, not extra employers or locations to match.
    const items = draft[key].split(onePerLine(key) ? "\n" : ",").map(s => s.trim()).filter(Boolean);
    settings[key] = [...new Set(key === "countries" ? items.map(s => s.toUpperCase()) : items)];
    const [count, length] = lists[key];
    if (settings[key].length > count) errors[key] = `Reduce this list to ${count} entries or fewer.`;
    else if (settings[key].some(s => s.length > length)) errors[key] = `Shorten each entry to ${length} characters or fewer.`;
    else if (settings[key].some(s => /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(s))) errors[key] = "Remove control characters from the pasted text.";
  }
  for (const key of Object.keys(bounds) as (keyof typeof bounds)[]) {
    const [min, max] = bounds[key], n = Number(draft[key]);
    if (!draft[key].trim() || !Number.isSafeInteger(n) || n < min || n > max) errors[key] = `Enter a whole number from ${min} to ${max}.`;
    settings[key] = n;
  }
  delete settings.minimumSalary;
  const amount = draft.salary.trim(), n = Number(amount), currency = draft.currency.trim().toUpperCase(), period = draft.period;
  if (amount || currency || period) {
    if (!/^(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(amount) || !Number.isFinite(n) || n > 1_000_000_000) errors.salary = "Enter a salary from 0 to 1,000,000,000, or clear all three salary fields.";
    if (!/^[A-Z]{3}$/.test(currency)) errors.currency = "Enter a three-letter currency code, such as USD or INR.";
    if (period !== "hour" && period !== "month" && period !== "year") errors.period = "Choose whether the amount is per hour, per month or per year.";
    else settings.minimumSalary = { value: n, currency, period };
  }
  try { new Intl.DateTimeFormat("en", { timeZone: settings.timeZone }); }
  catch { errors.timeZone = "Enter a time zone such as Europe/London or UTC."; }
  delete settings.quietFrom; delete settings.quietTo;
  if (draft.quietFrom || draft.quietTo) {
    for (const key of ["quietFrom", "quietTo"] as const) {
      if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(draft[key])) errors[key] = "Enter both the start and end time in hours and minutes, or leave both blank.";
      settings[key] = draft[key];
    }
  }
  return { settings, errors };
}

export function PipelineSettingsForm({ value, busy, canEdit, onSave, onDirtyChange, saving = false }: {
  value: PipelineSettings; busy: boolean; canEdit: boolean; onSave: (settings: PipelineSettings) => Promise<void>;
  onDirtyChange?: (dirty: boolean) => void; saving?: boolean;
}) {
  // The parent keys this form by binding and saved revision. Polling that same revision must not reset local edits.
  const [saved] = useState(() => toDraft(value));
  const [draft, setDraft] = useState(saved);
  const [attempt, setAttempt] = useState(0);
  const form = useRef<HTMLFormElement>(null), id = useId();
  const dirty = (Object.keys(saved) as (keyof Draft)[]).some(key => draft[key] !== saved[key]);
  const disabled = busy || saving || !canEdit;
  const errors = attempt ? readDraft(draft, value).errors : {};
  const errorCount = Object.keys(errors).length;
  useLayoutEffect(() => { onDirtyChange?.(dirty); }, [dirty, onDirtyChange]);
  useLayoutEffect(() => {
    if (!attempt || !form.current) return;
    const invalid = form.current.querySelectorAll<HTMLElement>('[aria-invalid="true"]');
    for (const input of invalid) {
      const details = input.closest("details");
      if (details) details.open = true;
    }
    invalid[0]?.focus();
  }, [attempt]);
  function update<K extends keyof Draft>(key: K, next: Draft[K]) { setDraft(old => ({ ...old, [key]: next })); }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (disabled || !dirty) return;
    const result = readDraft(draft, value);
    if (Object.keys(result.errors).length) { setAttempt(n => n + 1); return; }
    // A resolved callback is not a saved revision: the panel can catch a failed request. Keep the draft until confirmed.
    void onSave(result.settings);
  }
  function field(key: TextField, label: string, options: { name?: string; hint?: string; placeholder?: string } = {}) {
    const fieldId = `${id}-${key}`, error = errors[key];
    const props = { id: fieldId, name: key, className: "inp mt-1 w-full", value: draft[key], "aria-label": options.name,
      "aria-invalid": error ? true : undefined, "aria-describedby": [error && `${fieldId}-error`, options.hint && `${id}-${options.hint}`].filter(Boolean).join(" ") || undefined,
      onChange: (e: ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => update(key, e.target.value),
    };
    const range = bounds[key as keyof typeof bounds];
    return <div><label htmlFor={fieldId}>{label}</label>
      {key === "period" ? <select {...props}><option value="">Choose a pay period</option><option value="hour">Per hour</option><option value="month">Per month</option><option value="year">Per year</option></select>
        : onePerLine(key) ? <textarea {...props} rows={2} placeholder={options.placeholder} />
        : <input {...props} type={range ? "number" : key === "quietFrom" || key === "quietTo" ? "time" : "text"} min={range?.[0]} max={range?.[1]}
            inputMode={key === "salary" ? "decimal" : undefined} placeholder={options.placeholder} />}
      {error && <p id={`${fieldId}-error`} className="mt-1 text-warn">{error}</p>}
    </div>;
  }
  const grid = "grid gap-3 sm:grid-cols-2", section = "rounded-lg border border-line/10 p-3", summary = "cursor-pointer font-bold", hint = "text-[12px] text-mut";
  return <section className="rounded-xl border border-line/10 bg-deep/30 p-4" aria-label="Pipeline preferences">
    <h4 className="text-[14px] font-bold">Application preferences</h4>
    <form ref={form} noValidate onSubmit={submit} aria-busy={saving} className="mt-3 space-y-3 text-[13px]">
      <fieldset disabled={disabled} className="min-w-0 space-y-3">
        <legend className="sr-only">Job matching and application preferences</legend>
        <label className="flex items-center gap-2"><input type="checkbox" checked={draft.enabled} onChange={e => update("enabled", e.target.checked)} aria-describedby={`${id}-scope`} />Enable the application pipeline for my account</label>
        <p id={`${id}-scope`} className={hint}>These preferences apply to all your paired computers. The selected computer is used only for the run you start.</p>
        <fieldset className="space-y-2"><legend className="font-bold">How should the worker handle matches?</legend>
          <label className="flex items-center gap-2"><input type="radio" name={`${id}-mode`} checked={!draft.autoSubmit} onChange={() => update("autoSubmit", false)} aria-describedby={`${id}-review`} />Review matches myself</label>
          <p id={`${id}-review`} className={hint}>The worker finds matches for you. It does not open, fill or submit applications for you.</p>
          <label className="flex items-center gap-2"><input type="radio" name={`${id}-mode`} checked={draft.autoSubmit} onChange={() => update("autoSubmit", true)} aria-describedby={`${id}-auto`} />Auto-submit eligible matches</label>
          <p id={`${id}-auto`} className={hint}>The worker can send an application without asking again only with your separate, current permission for similar jobs on that site. Choosing this mode does not grant that permission. Your facts, sign-in, site rules and application limits must still pass checks. Unfamiliar forms, legal consent and demographic questions still need your review.</p>
        </fieldset>
        <div className={grid}>
          {field("roles", "Target roles", { name: "Pipeline target roles", hint: "matches", placeholder: "e.g. Analyst, Researcher" })}
          {field("locations", "Locations", { name: "Pipeline locations", hint: "matches", placeholder: "Paris, France\nRemote" })}
        </div>
        <p id={`${id}-matches`} className={hint}>Separate target roles with commas. Enter one location per line, keeping any commas in the location name. Matching uses the skills you confirmed, not skills guessed from a job description.</p>
        <details className={section}><summary className={summary}>Advanced job filters</summary><div className="mt-3 space-y-3">
          <p id={`${id}-filter-lists`} className={hint}>Separate country codes with commas (for example, IN, US). Enter one exact employer name per line. Keep commas in names such as Acme, Inc.</p>
          <div className={grid}>
            {field("countries", "Countries", { name: "Pipeline countries", hint: "filter-lists", placeholder: "IN, US" })}
            {field("excludeCompanies", "Excluded employers", { hint: "filter-lists" })}
            {field("threshold", "Minimum confirmed skill match (%)")}
            {field("maxAgeDays", "Maximum posting age (days)")}
          </div>
          <fieldset><legend className="font-bold">Salary filter</legend>
            <p id={`${id}-salary-help`} className={hint}>Enter an amount, its currency and its pay period, or leave all three blank. Jobs need salary data in the same currency and period; amounts are not converted.</p>
            <div className="mt-2 grid gap-3 sm:grid-cols-3">{field("salary", "Minimum salary", { hint: "salary-help" })}
              {field("currency", "Salary currency", { name: "Pipeline salary currency", hint: "salary-help", placeholder: "e.g. USD" })}
              {field("period", "Pay period", { hint: "salary-help" })}</div>
          </fieldset>
          <label className="flex items-start gap-2"><input type="checkbox" checked={draft.requireWorkAuthorization} onChange={e => update("requireWorkAuthorization", e.target.checked)} />Require confirmed country-specific work authorization</label>
          <label className="flex items-start gap-2"><input type="checkbox" checked={draft.allowSponsorship} onChange={e => update("allowSponsorship", e.target.checked)} />Include roles requiring sponsorship where I have separately confirmed that requirement</label>
          <p className={hint}>Citizenship and sponsorship are not proof of work authorization.</p>
        </div></details>
        <details className={section}><summary className={summary}>Application limits</summary>
          <p className={`mt-2 ${hint}`}>These limits apply to automatic submissions. A limit of zero stops them.</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">{field("dailyCap", "Daily cap", { name: "Pipeline daily cap" })}
            {field("weeklyCap", "Weekly cap", { name: "Pipeline weekly cap" })}{field("employerDailyCap", "Daily limit per employer")}</div>
        </details>
        <details className={section}><summary className={summary}>Quiet hours and time zone</summary>
          <p id={`${id}-quiet-help`} className={`mt-2 ${hint}`}>Use this time zone for limits and quiet hours. To pause automatic submissions every day, enter both times. An earlier end time means the next morning; identical times pause submissions all day. Leave both blank for no quiet hours.</p>
          <div className="mt-2 grid gap-3 sm:grid-cols-3">{field("timeZone", "Time zone", { name: "Pipeline time zone", hint: "quiet-help" })}
            {field("quietFrom", "Quiet hours start", { hint: "quiet-help" })}{field("quietTo", "Quiet hours end", { hint: "quiet-help" })}</div>
        </details>
      </fieldset>
      <p className={hint}>AI assistance is not available. No AI provider receives your resume, and saving preferences does not give AI consent.</p>
      {errorCount > 0 && <p role="alert" className="text-warn">Check {errorCount === 1 ? "the highlighted field" : `the ${errorCount} highlighted fields`} before saving. Nothing was sent.</p>}
      {dirty && <p className="text-warn">Unsaved changes. Save or discard them before starting a run.</p>}
      <div className="flex flex-wrap gap-2">
        <button className={btnPrimary + btnSm} disabled={disabled || !dirty} type="submit">{saving ? "Saving preferences…" : "Save pipeline preferences"}</button>
        <button className={btnGhost + btnSm} disabled={!dirty || busy || saving} type="button" onClick={() => { setDraft(saved); setAttempt(0); }}>Discard changes</button>
      </div>
    </form>
  </section>;
}
