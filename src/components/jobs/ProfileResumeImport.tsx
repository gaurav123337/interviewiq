import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { extractContacts } from "../../services/autoApply";
import { extractFileText } from "../../services/pdf";
import type { VerifiedFact } from "../../services/applyPipeline";
import { btnGhost, btnSm } from "../ui";

export type ImportDraft = { values: Record<string, VerifiedFact["value"]>; resumeText: string };
const fileTypes: Record<string, string> = {
  pdf: "application/pdf", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", txt: "text/plain",
};
function fileProblem(file: File) {
  const extension = /\.(pdf|docx|txt)$/i.exec(file.name)?.[1].toLowerCase();
  if (!extension || (file.type && file.type !== fileTypes[extension] && file.type !== "application/octet-stream")) return "Choose a PDF, DOCX, or TXT resume, or paste its text instead.";
  if (!file.size) return "This file is empty. Choose another file or paste the text.";
  if (file.size > 10 * 1024 * 1024) return "Choose a file of 10 MB or less, or paste its exact text instead.";
}
export function ProfileResumeImport({ onImport, onApply, onPaste, hasResumeDraft, resumeText, version }: {
  onImport: () => Promise<ImportDraft | null>; onApply: (draft: ImportDraft) => void; onPaste: () => void;
  hasResumeDraft: boolean; resumeText: string; version: RefObject<number>;
}) {
  const [status, setStatus] = useState("");
  const [candidate, setCandidate] = useState<{ draft: ImportDraft; version: number } | null>(null);
  const request = useRef(0);
  // Switching account, binding or revision unmounts this picker. Neither a late parser nor an
  // earlier account read may write into the replacement editor or notify its parent.
  useLayoutEffect(() => () => { request.current++; }, []);
  const load = async (file?: File) => {
    const id = ++request.current, atStart = version.current;
    setCandidate(null);
    const failure = file && fileProblem(file);
    if (failure) { setStatus(failure); return; }
    setStatus(file ? "Reading the selected file on this device…" : "Looking for a saved draft in your account…");
    try {
      let draft: ImportDraft | null;
      if (file) {
        const text = await extractFileText(file);
        const contacts = Object.fromEntries(Object.entries(extractContacts(text)).filter(([, value]) => value));
        draft = { resumeText: text, values: contacts };
      } else draft = await onImport();
      if (request.current !== id) return;
      if (version.current !== atStart) { setStatus("Your draft changed while loading. Nothing was imported. Try again if needed."); return; }
      if (!draft) { setStatus("Could not load a saved draft. Try again, choose a file, or paste the text. Your entries are unchanged."); return; }
      const hasText = !!draft.resumeText.trim();
      if (!hasText && file) { setStatus("No readable text was found. Choose another file or paste the resume text."); return; }
      if (hasText && hasResumeDraft && draft.resumeText !== resumeText) {
        setCandidate({ draft, version: atStart });
        setStatus("Your current resume is unchanged. Review the imported text before replacing it."); return;
      }
      onApply(draft);
      setStatus(hasText ? "Review the exact resume and suggested fields below. Existing entries were kept." : "No saved resume was found in this account. Available details fill untouched blanks. Choose a file or paste your resume text.");
    } catch {
      if (request.current === id) setStatus(file ? "Could not read this file. Choose another PDF, DOCX, or TXT file, or paste the text." : "Could not load your saved draft. Try again or enter it manually. Your entries are unchanged.");
    }
  };
  const current = candidate?.version === version.current ? candidate.draft : null;
  return <div className="space-y-2 rounded-lg border border-line/10 p-3">
    <h5 className="text-[13px] font-bold">Start with your resume</h5>
    <p className="text-[12px] text-mut">Use the draft from your signed-in account, read a file on this device, or paste text. Nothing is confirmed by importing.</p>
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" className={btnGhost + btnSm} onClick={() => void load()}>Import my saved profile draft</button>
      <button type="button" className={btnGhost + btnSm} onClick={() => { request.current++; setStatus(""); setCandidate(null); onPaste(); }}>Paste resume text</button>
    </div>
    <label className="block text-[12px]">Choose a resume file (PDF, DOCX, TXT · up to 10 MB)
      <input type="file" className="inp mt-1 block w-full" accept=".pdf,.docx,.txt" onChange={event => {
        const file = event.currentTarget.files?.[0]; event.currentTarget.value = "";
        if (file) void load(file);
      }} />
    </label>
    <p role="status" className="text-[12px] text-fnt">{candidate && !current ? "Your newer edits were kept. Choose a file or import again to review another version." : status}</p>
    {current && <div className="space-y-2">
      <label className="block text-[12px]">Imported resume preview<textarea className="inp mt-1 w-full" rows={5} readOnly value={current.resumeText} /></label>
      <button type="button" className={btnGhost + btnSm} onClick={() => { onApply(current); setCandidate(null); setStatus("Review your imported resume below before approving it."); }}>Use imported resume text</button>{" "}
      <button type="button" className={btnGhost + btnSm} onClick={() => { setCandidate(null); setStatus("Kept your current resume and entries."); }}>Keep current draft</button>
    </div>}
  </div>;
}
