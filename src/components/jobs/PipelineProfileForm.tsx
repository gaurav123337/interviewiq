import { useId, useLayoutEffect, useRef, useState, type FormEvent } from "react";
import { btnGhost, btnPrimary, btnSm } from "../ui";
import { MAX_PIPELINE_RESUME, validateProfileConfirmation, type PipelineProfile } from "../../services/applyPipeline";
import { ProfileResumeImport, type ImportDraft } from "./ProfileResumeImport";
import { applySuggestion, suggestionLines, type DraftField } from "./profileSuggestions";
import { BOOLEAN_KEYS, COUNTRY_KEYS, EXPIRING_KEYS, GROUPS, LABELS, NUMBER_KEYS, checkSkill, display, portalExpiryProblem, resumeProblem, reviewProfile,
  type Confirmation, type FactKey, type Fields, type PortalRow } from "./profileFormFields";

const inputClass = "inp mt-1 block w-full";
const disclosure = "space-y-2 rounded-lg border border-line/10 p-3";
const summary = "cursor-pointer text-[13px] font-bold";
const BASICS = ["name", "email", "skills"] as const;
// Only these career/contact suggestions exist in the account import contract. Salary, legal,
// skill-specific years and portal attestations must never originate from resume extraction.
const IMPORTABLE = [...BASICS, "phone", "role", "location", "locations", "yearsExperience"];

export function PipelineProfileForm({ profile, busy, saving = false, canEdit, onConfirm, onImport, onDirtyChange }: {
  profile: PipelineProfile | null; busy: boolean; saving?: boolean; canEdit: boolean; onDirtyChange?: (dirty: boolean) => void;
  onConfirm: (input: Confirmation) => Promise<void>; onImport: () => Promise<ImportDraft | null>;
}) {
  const initial = Object.entries(profile?.facts ?? {});
  const [values, setValues] = useState<Fields>(() => Object.fromEntries(initial.map(([key, fact]) => [key, display(fact.value)])));
  const [countries, setCountries] = useState<Fields>(() => Object.fromEntries(initial.map(([key, fact]) => [key, fact.scope?.country ?? ""])));
  const [expires, setExpires] = useState<Fields>(() => Object.fromEntries(initial.map(([key, fact]) => [key, fact.validUntil?.slice(0, 10) ?? ""])));
  const [resumeText, setResumeText] = useState(profile?.resumeText ?? "");
  const [resumeApproved, setResumeApproved] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [errors, setErrors] = useState<Fields>({});
  const [skillName, setSkillName] = useState("");
  const [skillYears, setSkillYears] = useState("");
  const [portals, setPortals] = useState<Record<string, PortalRow>>(() => Object.fromEntries(["naukri", "instahyre"].map(portal => {
    const approval = profile?.facts[`portalProfileApproved:${portal}`];
    return [portal, { scope: approval?.scope?.portal ?? `${portal}:www.${portal}.com/candidate`, account: display(profile?.facts[`portalAccountIdentity:${portal}`]?.value), expiry: approval?.validUntil?.slice(0, 10) ?? "", approved: false }];
  })));
  const form = useRef<HTMLFormElement>(null), resume = useRef<HTMLTextAreaElement>(null), version = useRef(0);
  const touched = useRef(new Set<string>()), savingNow = useRef(false);
  const [baseline] = useState(() => ({ values, countries, expires, portals, resumeText }));
  const originalLists = useRef<Record<string, string[]>>(Object.fromEntries(initial.flatMap(([key, fact]) => Array.isArray(fact.value) ? [[key, fact.value]] : [])));
  const modified = (current: Fields, original: Fields) => Object.entries(current).some(([key, value]) => value !== (original[key] ?? ""));
  const dirty = confirmed || resumeApproved || !!skillName || !!skillYears || resumeText !== baseline.resumeText || modified(values, baseline.values) ||
    modified(countries, baseline.countries) || modified(expires, baseline.expires) || Object.entries(portals).some(([k, row]) => {
      const saved = baseline.portals[k]; return row.approved || row.account !== saved.account || row.scope !== saved.scope || row.expiry !== saved.expiry;
    });
  useLayoutEffect(() => { onDirtyChange?.(dirty); }, [onDirtyChange, dirty]);
  const [reviewed, setReviewed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const prefix = useId(), disabled = busy || saving || submitting || !canEdit;
  useLayoutEffect(() => () => { version.current++; }, []);
  const markDirty = () => {
    version.current++;
    setErrors({});
  };
  const clearPortalConsents = () => setPortals(old => Object.fromEntries(Object.entries(old).map(([k, row]) => [k, { ...row, approved: false }])));
  const changed = () => { markDirty(); setConfirmed(false); setResumeApproved(false); clearPortalConsents(); };
  const changeValue = (key: string, value: string) => { touched.current.add(key); changed(); setValues(old => ({ ...old, [key]: value })); };
  const applyDraft = (draft: ImportDraft) => {
    const additions = Object.fromEntries(Object.entries(draft.values)
      .filter(([key, value]) => IMPORTABLE.includes(key) && !touched.current.has(key) && !values[key]?.trim() && display(value).trim())
      .map(([key, value]) => [key, display(value)]));
    const newResume = !!draft.resumeText.trim() && draft.resumeText !== resumeText;
    if (!Object.keys(additions).length && !newResume) return;
    for (const key of Object.keys(additions)) {
      const source = draft.values[key]; if (Array.isArray(source)) originalLists.current[key] = source;
    }
    changed(); setValues(old => ({ ...old, ...additions }));
    if (newResume) setResumeText(draft.resumeText);
  };
  const setPortal = (portal: string, patch: Partial<PortalRow>) => {
    markDirty(); setConfirmed(false);
    setPortals(old => ({ ...old, [portal]: { ...old[portal], approved: false, ...patch } }));
  };
  const report = (problems: Fields) => {
    setErrors(problems);
    for (const control of Array.from(form.current?.elements ?? [])) {
      if (!(control instanceof HTMLElement) || !problems[control.getAttribute("name") ?? ""]) continue;
      const group = control.closest("details"); if (group) group.open = true;
      control.focus(); break;
    }
  };
  const addSkill = () => {
    const problems = checkSkill(skillName, skillYears);
    if (Object.keys(problems).length) { report(problems); return; }
    changeValue(`skillYears:${skillName.trim().toLowerCase()}`, skillYears); setSkillName(""); setSkillYears("");
  };
  const review = () => {
    const result = reviewProfile(profile, values, countries, expires, resumeText, resumeApproved, portals, originalLists.current);
    if (skillName.trim() || skillYears.trim()) result.errors.skillName = "Add these verified skill years, or clear both inputs to leave them out.";
    return result;
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (disabled || !confirmed || savingNow.current) return;
    const { errors: problems, input } = review();
    if (Object.keys(problems).length) { setReviewed(true); report(problems); return; }
    const fallback = validateProfileConfirmation(input);
    if (fallback) { setErrors({ form: fallback }); return; }
    const atSave = ++version.current;
    savingNow.current = true; setSubmitting(true); setErrors({});
    try { await onConfirm(input); }
    catch { if (version.current === atSave) setErrors({ form: "Profile save was not confirmed. Your entries are still here; check your connection and try again." }); }
    finally { if (version.current === atSave) { savingNow.current = false; setSubmitting(false); } }
    // Only a new saved revision from the parent clears dirty state; a resolved callback alone
    // can also mean an operation failed and the parent is displaying its error.
  };
  const resumeIssue = resumeProblem(resumeText);
  const visibleErrors = { ...(reviewed ? review().errors : {}), ...errors };
  for (const [portal, row] of Object.entries(portals)) {
    const issue = row.expiry && portalExpiryProblem(portal, row.expiry);
    if (issue) visibleErrors[`${portal}-expiry`] = issue;
  }
  if (resumeText.length && resumeIssue && (resumeText.trim() || resumeText.length > MAX_PIPELINE_RESUME)) visibleErrors.resume = resumeIssue;
  const errorId = (key: string) => `${prefix}-${encodeURIComponent(key)}-error`;
  const attrs = (key: string) => ({ name: key, "aria-invalid": visibleErrors[key] ? true : undefined, "aria-describedby": visibleErrors[key] ? errorId(key) : undefined });
  const errorFor = (key: string) => visibleErrors[key] && <p className="text-[12px] text-red-400" id={errorId(key)}>{visibleErrors[key]}</p>;
  const factField = (key: FactKey) => {
    const label = LABELS[key], saved = profile?.facts[key], answered = !!values[key]?.trim();
    const qualifiers = Object.entries(saved?.scope ?? {}).filter(([kind]) => kind !== "country" || !COUNTRY_KEYS.includes(key));
    return <div key={key} className="space-y-1 text-[12px] text-fnt">
      <label className="block">{label}
        {BOOLEAN_KEYS.includes(key) ? <select {...attrs(key)} aria-label={label} className={inputClass} value={values[key] ?? ""} onChange={e => changeValue(key, e.target.value)}>
          <option value="">Unknown / not confirmed</option><option value="true">Yes</option><option value="false">No</option>
        </select> : <input {...attrs(key)} aria-label={label} className={inputClass} value={values[key] ?? ""} maxLength={key === "skills" ? 10000 : 500}
          type={key === "email" ? "email" : key === "phone" ? "tel" : NUMBER_KEYS.includes(key) ? "number" : "text"} min={NUMBER_KEYS.includes(key) ? 0 : undefined} step="any"
          onChange={e => changeValue(key, e.target.value)} />}
      </label>{errorFor(key)}
      {answered && COUNTRY_KEYS.includes(key) && <><label className="block text-mut">Country scope (ISO code)
        <input {...attrs(`${key}-country`)} className={inputClass} aria-label={`${label} country scope`} maxLength={2} placeholder="e.g. IN" value={countries[key] ?? ""}
          onChange={e => { const value = e.target.value; changed(); setCountries(old => ({ ...old, [key]: value })); }} />
      </label>{errorFor(`${key}-country`)}</>}
      {answered && EXPIRING_KEYS.includes(key) && <><label className="block text-mut">Valid until (UTC) · optional
        <input {...attrs(`${key}-expiry`)} className={inputClass} type="date" aria-label={`${label} valid until`} value={expires[key] ?? ""}
          onChange={e => { const value = e.target.value; changed(); setExpires(old => ({ ...old, [key]: value })); }} />
      </label>{errorFor(`${key}-expiry`)}</>}
      {answered && qualifiers.length > 0 && <p className="text-mut">Applies only to {qualifiers.map(([kind, value]) => `${kind}: ${value}`).join(" · ")}</p>}
      {answered && saved?.validUntil && expires[key] === saved.validUntil.slice(0, 10) && <p className="text-mut">Saved expiry: {saved.validUntil}</p>}
    </div>;
  };
  const skillRows = Object.entries(values).filter(([key, v]) => key.startsWith("skillYears:") && v.trim());
  /* Résumé-context suggestions are derived from the exact text above and are
     never applied automatically: each one needs an explicit click, resets
     confirmation, and marks the field as user-edited. */
  const suggestions = suggestionLines(resumeText);
  const takeSuggestion = (field: DraftField, value: string) => {
    const patch = applySuggestion(field, value, { skills: values.skills ?? "", yearsExperience: values.yearsExperience ?? "", role: values.role ?? "" });
    for (const key of Object.keys(patch) as (keyof typeof patch)[]) {
      touched.current.add(key);
      if (key === "skills") delete originalLists.current.skills;
      const next = patch[key] ?? "";
      changed(); setValues(old => ({ ...old, [key]: next }));
    }
  };
  return <section aria-label="Verified application profile" className="rounded-xl border border-line/10 bg-deep/30 p-4">
    <h4 className="text-[14px] font-bold">Your verified application profile</h4>
    <p className="mt-1 text-[12px] text-mut">Start with your name, email, skills and resume. Blank answers stay unknown. You can save verified facts without approving a resume, but the pipeline won’t be ready to run.</p>
    <form ref={form} noValidate onSubmit={event => void submit(event)} className="mt-3">
      <fieldset disabled={disabled} className="min-w-0 space-y-4">
        {/* Losing edit access discards in-flight imports and previews, not the user's typed fields. */}
        <ProfileResumeImport key={canEdit ? "editable" : "read-only"} onImport={onImport} onApply={applyDraft} version={version} resumeText={resumeText} hasResumeDraft={!!resumeText || touched.current.has("resume")} onPaste={() => resume.current?.focus()} />
        <div className="space-y-2">
          <h5 className="text-[13px] font-bold">Review your basics</h5>
          <div className="grid gap-3 sm:grid-cols-2">{BASICS.map(factField)}</div>
          <label className="block text-[12px] text-fnt">Exact resume text
            <textarea {...attrs("resume")} aria-label="Exact resume text" ref={resume} className="inp mt-1 min-h-40 w-full" value={resumeText}
              onChange={e => { touched.current.add("resume"); changed(); setResumeText(e.target.value); }} />
          </label>
          <p className="text-[11px] text-mut">{resumeText.length.toLocaleString()} / 12,000 characters. Check for extraction errors. Confirming saves this text to your account; approval below permits its use in applications.</p>
          {errorFor("resume")}
          {suggestions.length > 0 && <div className="space-y-1 rounded-lg border border-line/10 p-3" aria-label="Résumé context suggestions">
            <p className="text-[12px] text-mut">Suggestions read from your résumé text. Nothing is added until you choose it, and each still needs your confirmation.</p>
            <ul className="space-y-2">
              {suggestions.map(suggestion => <li key={suggestion.field} className="text-[12px]">
                <p>{suggestion.label}: <b>{suggestion.value}</b></p>
                <p className="text-mut">Context: “{suggestion.evidence}”</p>
                <button type="button" className={btnGhost + btnSm} onClick={() => takeSuggestion(suggestion.field, suggestion.value)}>Add {suggestion.field === "yearsExperience" ? "total years" : suggestion.field} from résumé</button>
              </li>)}
            </ul>
          </div>}
          <label className="flex items-start gap-2 text-[12px]"><input type="checkbox" disabled={!!resumeIssue} checked={resumeApproved} onChange={e => {
            markDirty(); setConfirmed(false); setResumeApproved(e.target.checked); if (!e.target.checked) clearPortalConsents();
          }} />I approve this exact resume for applications. No AI rewriting is authorized.</label>
        </div>
        <div className="space-y-2">
          <h5 className="text-[13px] font-bold">Optional details</h5>
          <p className="text-[12px] text-mut">Open a section to review or add facts. Leave anything you haven’t verified blank.</p>
          {GROUPS.map(group => <details key={group.title} className={disclosure}>
            <summary className={summary}>{group.title} <span className="font-normal text-mut">· {group.keys.filter(k => values[k]?.trim()).length} provided</span></summary>
            {group.keys.some(k => EXPIRING_KEYS.includes(k)) && <p className="text-[12px] text-mut">Salary, availability, work authorization and sponsorship change over time. Set a <b>Valid until</b> date to reuse a fact only until then — after that date it is ignored and the worker asks you again. Leave it blank to keep the fact until you change it. Salary amounts, work authorization and sponsorship also need a country.</p>}
            <div className="grid gap-3 sm:grid-cols-2">{group.keys.map(factField)}</div>
          </details>)}
          <details className={disclosure}>
            <summary className={summary}>Skill-specific experience <span className="font-normal text-mut">· {skillRows.length} provided</span></summary>
            <p className="text-[12px] text-mut">Total experience never answers a question about a specific skill.</p>
            <div className="flex flex-wrap items-end gap-2">
              <label className="text-[12px]">Exact skill<input {...attrs("skillName")} className="inp mt-1 block" aria-label="Exact skill" value={skillName} maxLength={80} onChange={e => { changed(); setSkillName(e.target.value); }} /></label>
              <label className="text-[12px]">Verified years<input {...attrs("skillYears")} className="inp mt-1 block w-28" type="number" min="0" max="100" step="any" aria-label="Verified skill years" value={skillYears} onChange={e => { changed(); setSkillYears(e.target.value); }} /></label>
              <button type="button" className={btnGhost + btnSm} onClick={addSkill}>Add verified skill years</button>
            </div>{errorFor("skillName")}{errorFor("skillYears")}
            {skillRows.map(([key, value]) => <div className="flex flex-wrap items-center gap-2 text-[12px]" key={key}>
              <span>{key.slice(11)} · {value} years</span><button {...attrs(key)} type="button" className={btnGhost + btnSm} onClick={() => changeValue(key, "")}>Remove {key.slice(11)} years</button>
              {errorFor(key)}
            </div>)}
          </details>
          <details className={disclosure}>
            <summary className={summary}>Optional in-place portal profile approval</summary>
            <p className="text-[12px] text-mut">Naukri and Instahyre can send the profile and resume already on the portal. A login is not approval. Update the real portal first, then verify its exact account and resume below. Unknown portals and fresh legal or demographic questions still require human review.</p>
            {Object.entries(portals).map(([portal, row]) => <div key={portal} className="space-y-2 rounded-lg border border-line/10 p-3 text-[12px]">
              <h5 className="font-bold">{portal === "naukri" ? "Naukri" : "Instahyre"}</h5>
              <label className="block">Exact portal identity<select aria-label={`${portal} approval portal`} className={inputClass} value={row.scope} onChange={e => setPortal(portal, { scope: e.target.value })}>
                <option value={`${portal}:www.${portal}.com/candidate`}>{portal}:www.{portal}.com/candidate</option><option value={`${portal}:${portal}.com/candidate`}>{portal}:{portal}.com/candidate</option>
              </select></label>
              <label className="block">Actual account identity on this portal<input {...attrs(`${portal}-account`)} className={inputClass} aria-label={`${portal} approved account identity`} maxLength={500} value={row.account} onChange={e => setPortal(portal, { account: e.target.value })} /></label>{errorFor(`${portal}-account`)}
              {!!row.account.trim() && <><label className="block">Approval valid until (UTC, within 30 days)<input {...attrs(`${portal}-expiry`)} type="date" className={inputClass} aria-label={`${portal} approval expiry`} value={row.expiry} onChange={e => setPortal(portal, { expiry: e.target.value })} /></label>{errorFor(`${portal}-expiry`)}</>}
              <label className="flex items-start gap-2"><input type="checkbox" disabled={!resumeApproved || !row.account.trim() || !!portalExpiryProblem(portal, row.expiry)} checked={row.approved} onChange={e => setPortal(portal, { approved: e.target.checked })} />I verified this {portal} account and updated its stored profile and resume to the exact approved resume above. I approve in-place applications using that portal profile until this expiry.</label>
            </div>)}
          </details>
        </div>
        <p className="text-[12px] text-mut">Confirming a new revision invalidates previous saved answers and pending approvals. A saved profile does not start a run.</p>
        <label className="flex items-start gap-2 text-[12px]"><input type="checkbox" checked={confirmed} onChange={e => { markDirty(); setConfirmed(e.target.checked); }} />I checked every populated fact and its scope/expiry; these are my factual answers.</label>
        {errors.form && <p role="alert" className="text-[12px] text-red-400">{errors.form}</p>}
        <button type="submit" className={btnPrimary + btnSm} disabled={disabled || !confirmed}>{saving || submitting ? "Saving profile…" : "Confirm my profile"}</button>
      </fieldset>
    </form>
  </section>;
}
