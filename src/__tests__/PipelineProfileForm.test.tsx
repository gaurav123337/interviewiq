// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PipelineProfileForm } from "../components/jobs/PipelineProfileForm";
import type { ComponentProps } from "react";

type Props = ComponentProps<typeof PipelineProfileForm>;
const resume = "Synthetic Reader\nreader@example.invalid\n  Exact synthetic history.\n";
const future = new Date(Date.now() + 7 * 86400000).toISOString().slice(0, 10);
const draft = { values: { name: "Synthetic Reader", email: "reader@example.invalid", skills: ["Testing"] }, resumeText: resume };
function setup(props: Partial<Props> = {}) {
  const onConfirm = vi.fn<Props["onConfirm"]>(async () => {});
  const view = render(<PipelineProfileForm profile={null} busy={false} canEdit onConfirm={onConfirm} onImport={async () => draft} {...props} />);
  return { ...view, onConfirm };
}
const field = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const change = (label: string | RegExp, value: string) => fireEvent.change(field(label), { target: { value } });
const importAccount = () => fireEvent.click(screen.getByRole("button", { name: "Import my saved profile draft" }));
const approve = () => fireEvent.click(field(/^I approve this exact resume/));
const attest = () => fireEvent.click(field(/^I checked every populated fact/));
const save = () => fireEvent.click(screen.getByRole("button", { name: "Confirm my profile" }));
function chooseFile(file: File) { fireEvent.change(field(/Choose a resume file/i), { target: { files: [file] } }); }
function textFile(read: () => Promise<string>, name = "synthetic.txt", type = "text/plain") {
  const file = new File(["synthetic"], name, { type });
  // jsdom lacks Blob.text(). The picker, real extractor dispatch and contact extraction still run.
  Object.defineProperty(file, "text", { value: read });
  return file;
}
afterEach(cleanup);

describe("guided application profile", () => {
  it("imports an explicitly selected file as editable suggestions and saves only the reviewed version", async () => {
    const { onConfirm } = setup();
    expect(field("Current role").closest("details")?.open).toBe(false);
    chooseFile(textFile(async () => resume));
    await waitFor(() => expect(field("Exact resume text").value).toBe(resume));
    expect(field("Full name").value).toBe("Synthetic Reader");
    expect(field("Email").value).toBe("reader@example.invalid");
    expect(field(/Verified skills/).value).toBe("");
    expect(field(/^I approve this exact resume/).checked).toBe(false);
    expect(field(/^I checked every populated fact/).checked).toBe(false);
    change(/Verified skills/, "Testing"); approve(); attest();
    const corrected = resume + "Correction.  ";
    change("Exact resume text", corrected);
    expect(field(/^I checked every populated fact/).checked).toBe(false);
    expect(field(/^I approve this exact resume/).checked).toBe(false);
    expect(onConfirm).not.toHaveBeenCalled();
    approve(); attest(); save();
    expect(onConfirm.mock.calls[0][0].resumeText).toBe(corrected);
    expect(Object.keys(onConfirm.mock.calls[0][0].facts).sort()).toEqual(["email", "name", "skills"]);
  });

  it("fills only untouched blanks and recovers when the account has no resume", async () => {
    setup({ onImport: async () => ({ values: draft.values, resumeText: "" }) });
    change("Full name", "Typed Name"); change("Email", "deleted@example.invalid"); change("Email", "");
    importAccount();
    await waitFor(() => expect(field(/Verified skills/).value).toBe("Testing"));
    expect(field("Full name").value).toBe("Typed Name");
    expect(field("Email").value).toBe("");
    expect(screen.getByRole("status").textContent).toMatch(/no saved resume/i);
    fireEvent.click(screen.getByRole("button", { name: /Paste resume text/i }));
    expect(document.activeElement).toBe(field("Exact resume text"));
  });

  it("does not replace existing resume text until the user chooses the imported version", async () => {
    setup(); change("Exact resume text", "My typed text");
    chooseFile(textFile(async () => resume));
    const replace = await screen.findByRole("button", { name: /Use imported resume text/i });
    expect(field("Exact resume text").value).toBe("My typed text");
    fireEvent.click(replace);
    expect(field("Exact resume text").value).toBe(resume);
    expect(field(/^I approve this exact resume/).checked).toBe(false);
  });

  it("validates file type and size before reading and leaves a failed extraction recoverable", async () => {
    setup(); change("Exact resume text", "Keep typed draft");
    const read = vi.fn(async () => resume);
    chooseFile(textFile(read, "test.exe"));
    expect(screen.getByRole("status").textContent).toMatch(/pdf.*docx.*txt/i);
    chooseFile(textFile(read, "test.txt", "application/x-msdownload"));
    expect(read).not.toHaveBeenCalled();
    const tooBig = textFile(read); Object.defineProperty(tooBig, "size", { value: 50 * 1024 * 1024 }); chooseFile(tooBig);
    expect(screen.getByRole("status").textContent).toMatch(/MB/i); expect(read).not.toHaveBeenCalled();
    chooseFile(textFile(async () => { throw new Error("private parser detail"); }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/could not read/i));
    expect(screen.queryByText(/private parser detail/)).toBeNull();
    chooseFile(textFile(async () => "  "));
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/no readable text/i));
    expect(field("Exact resume text").value).toBe("Keep typed draft");
  });

  it("keeps oversized imports intact and lets the user shorten the exact text", async () => {
    setup(); chooseFile(textFile(async () => "x".repeat(12001)));
    await waitFor(() => expect(field("Exact resume text").value).toHaveLength(12001));
    expect(field("Exact resume text").getAttribute("aria-invalid")).toBe("true");
    expect(field(/^I approve this exact resume/).disabled).toBe(true);
    change("Exact resume text", resume);
    expect(field(/^I approve this exact resume/).disabled).toBe(false);
  });

  it("ignores an import completed after a newer edit and after a scope unmount", async () => {
    let finish!: (s: string) => void;
    const pending = () => new Promise<string>(r => { finish = r; });
    const dirty = vi.fn(); const first = setup({ onDirtyChange: dirty });
    chooseFile(textFile(pending)); change("Exact resume text", "Typed after file selection");
    await act(async () => finish(resume));
    expect(field("Exact resume text").value).toBe("Typed after file selection");
    expect(field("Email").value).toBe(""); expect(dirty).toHaveBeenCalledWith(true);
    chooseFile(textFile(pending)); first.unmount(); dirty.mockClear(); setup();
    await act(async () => finish(resume));
    expect(field("Exact resume text").value).toBe(""); expect(dirty).not.toHaveBeenCalled();
  });

  it("reports clean again after reverting edits; facts alone can save without resume or portal consent", async () => {
    const dirty = vi.fn(); const { onConfirm } = setup({ onDirtyChange: dirty });
    expect(dirty).toHaveBeenLastCalledWith(false);
    change("Exact skill", "Testing"); expect(dirty).toHaveBeenLastCalledWith(true);
    change("Exact skill", ""); expect(dirty).toHaveBeenLastCalledWith(false);
    change("Full name", "Verified Name"); attest(); save();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0]).toMatchObject({ resumeApproved: false, resumeText: "", facts: { name: { value: "Verified Name" } } });
    expect(Object.keys(onConfirm.mock.calls[0][0].facts)).toEqual(["name"]);
    expect(dirty).toHaveBeenLastCalledWith(true);
  });

  it("links a malformed email to an inline correction and preserves the draft through a failed save", async () => {
    const onConfirm = vi.fn(async () => { throw new Error("private server detail"); }); setup({ onConfirm });
    change("Email", "mistyped"); attest(); save();
    expect(document.activeElement).toBe(field("Email")); expect(field("Email").getAttribute("aria-invalid")).toBe("true");
    expect(onConfirm).not.toHaveBeenCalled(); change("Email", "fixed@example.invalid"); attest(); save();
    await screen.findByRole("alert"); expect(field("Email").value).toBe("fixed@example.invalid");
    expect(screen.queryByText(/private server detail/)).toBeNull(); expect(field(/^I checked every populated fact/).checked).toBe(true);
  });

  it("never imports legal facts or skill years and only saves explicitly added skill-specific experience", async () => {
    const { onConfirm } = setup({ onImport: async () => ({ values: { name: "Verified Name", yearsExperience: 6, workAuthorization: true, requiresSponsorship: false, "skillYears:testing": 6 }, resumeText: resume }) });
    importAccount(); await waitFor(() => expect(field("Total years of experience").value).toBe("6"));
    expect(field("Legally authorized to work in this country").value).toBe("");
    expect(field("Requires sponsorship in this country").value).toBe("");
    const skill = field("Exact skill"); skill.closest("details")!.open = true;
    change("Exact skill", "Testing"); change("Verified skill years", "0");
    fireEvent.click(screen.getByRole("button", { name: "Add verified skill years" })); attest(); save();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0].facts["skillYears:testing"].value).toBe(0);
    expect(onConfirm.mock.calls[0][0].facts.workAuthorization).toBeUndefined();
  });

  it("opens the affected skill row, explains its expired years, and allows removal before saving", async () => {
    const fact = { source: "user" as const, confirmedAt: "2020-01-01T00:00:00.000Z" };
    const { onConfirm } = setup({ profile: { revision: 1, answersRevision: 1, resumeText: "", resumeApproved: false, facts: {
      "skillYears:typescript": { ...fact, value: 4 },
      "skillYears:unit testing": { ...fact, value: 2, validUntil: "2021-01-01T00:00:00.000Z" },
    } } });
    const details = field("Exact skill").closest("details")!;
    expect(details.open).toBe(false); attest(); save();
    expect(onConfirm).not.toHaveBeenCalled(); expect(details.open).toBe(true);
    const remove = screen.getByRole("button", { name: "Remove unit testing years" });
    expect(document.activeElement).toBe(remove);
    const description = remove.getAttribute("aria-describedby");
    expect(description).toMatch(/^\S+$/);
    expect(remove.parentElement?.contains(document.getElementById(description!))).toBe(true);
    expect(document.getElementById(description!)?.textContent).toMatch(/expired/i);
    fireEvent.click(remove); attest(); save();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(Object.keys(onConfirm.mock.calls[0][0].facts)).toEqual(["skillYears:typescript"]);
  });

  it("preserves exact stored lists and scopes when reviewing an unrelated edit", async () => {
    const { onConfirm } = setup({ profile: { revision: 1, answersRevision: 1, resumeText: "", resumeApproved: false, facts: {
      locations: { value: ["Portland, OR"], scope: { employer: "Synthetic employer" }, source: "user", confirmedAt: new Date().toISOString() },
    } } });
    change("Current role", "Editor"); attest(); save();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0].facts.locations).toMatchObject({ value: ["Portland, OR"], scope: { employer: "Synthetic employer" } });
  });

  it("does not extend an existing legal fact's exact expiry when another field changes", async () => {
    const exact = `${future}T09:30:00.000Z`;
    const { onConfirm } = setup({ profile: { revision: 1, answersRevision: 1, resumeText: "", resumeApproved: false, facts: {
      requiresSponsorship: { value: false, scope: { country: "US", employer: "Synthetic employer" }, source: "user", confirmedAt: new Date().toISOString(), validUntil: exact },
    } } });
    change("Full name", "Verified Name"); attest(); save();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0].facts.requiresSponsorship).toMatchObject({ value: false, scope: { country: "US", employer: "Synthetic employer" }, validUntil: exact });
  });

  it("offers retry or manual entry after an account import failure without changing typed values", async () => {
    const onImport = vi.fn<Props["onImport"]>().mockRejectedValueOnce(new Error("private account detail")).mockResolvedValueOnce(draft);
    setup({ onImport }); change("Full name", "Keep This Name"); importAccount();
    await waitFor(() => expect(screen.getByRole("status").textContent).toMatch(/try again/i));
    expect(field("Full name").value).toBe("Keep This Name"); expect(screen.queryByText(/private account detail/)).toBeNull();
    importAccount(); await waitFor(() => expect(field("Exact resume text").value).toBe(resume));
    expect(field("Full name").value).toBe("Keep This Name");
  });

  it("locks the editor while a parent save is in progress", () => {
    setup({ saving: true });
    expect(field("Full name").matches(":disabled")).toBe(true);
    expect(screen.getByRole("button", { name: /Saving profile/ }).matches(":disabled")).toBe(true);
  });

  it.each(["file", "account"])("ignores an outstanding %s import after edit access is lost and restored", async source => {
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    const props: Props = { profile: null, busy: false, canEdit: true, onConfirm: vi.fn(), onImport: async () => { await pending; return draft; } };
    const view = render(<PipelineProfileForm {...props} />);
    change("Full name", "Keep typed name");
    if (source === "account") importAccount(); else chooseFile(textFile(async () => { await pending; return resume; }));
    view.rerender(<PipelineProfileForm {...props} canEdit={false} />);
    view.rerender(<PipelineProfileForm {...props} />);
    await act(async () => finish());
    expect(field("Exact resume text").value).toBe(""); expect(field("Email").value).toBe("");
    expect(field("Full name").value).toBe("Keep typed name");
    expect(screen.queryByLabelText("Imported resume preview")).toBeNull();
    importAccount(); await waitFor(() => expect(field("Exact resume text").value).toBe(resume));
  });

  it("shows approval expiry only for the portal account entered", () => {
    setup(); const account = "naukri approved account identity", expiry = "naukri approval expiry";
    expect(screen.queryByLabelText(expiry)).toBeNull(); change(account, "synthetic-portal");
    change(expiry, "2000-01-01");
    expect(document.getElementById(field(expiry).getAttribute("aria-describedby")!)?.textContent).toMatch(/Naukri approval:.*future expiry/);
    change(account, ""); expect(screen.queryByLabelText(expiry)).toBeNull();
    change(account, "synthetic-portal"); expect(field(expiry).value).toBe("2000-01-01");
    expect(screen.queryByLabelText("instahyre approval expiry")).toBeNull();
  });

  it.each([["Current salary", "0"], ["Requires sponsorship in this country", "false"]])("shows and retains qualifiers only while %s is answered", (label, answer) => {
    setup();
    const country = `${label} country scope`, expiry = `${label} valid until`;
    expect(screen.queryByLabelText(country)).toBeNull(); expect(screen.queryByLabelText(expiry)).toBeNull();
    change(label, answer); change(country, "CA"); change(expiry, future);
    expect(screen.queryByLabelText("Expected salary valid until")).toBeNull();
    change(label, "");
    expect(screen.queryByLabelText(country)).toBeNull(); expect(screen.queryByLabelText(expiry)).toBeNull();
    change(label, answer); expect(field(country).value).toBe("CA"); expect(field(expiry).value).toBe(future);
  });

  it("saves a time-sensitive fact without an expiry date", async () => {
    const { onConfirm } = setup(); importAccount(); await waitFor(() => expect(field("Full name").value).toBe("Synthetic Reader"));
    change("Notice period / availability", "30 days");
    approve(); attest(); save();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledOnce());
    expect(onConfirm.mock.calls[0][0].facts.noticePeriod).not.toHaveProperty("validUntil");
  });

  it.each([
    ["Notice period / availability", "30 days", "Notice period"], ["Current salary", "120", "Current salary"], ["Expected salary", "140", "Expected salary"],
    ["Salary currency (ISO code)", "USD", "Salary currency"], ["Legally authorized to work in this country", "true", "Work authorization"], ["Requires sponsorship in this country", "false", "Sponsorship"],
  ])("opens and focuses an invalid expiry for %s without confirming it, and accepts a future date", async (label, value, errorLabel) => {
    const { onConfirm } = setup(); importAccount(); await waitFor(() => expect(field("Full name").value).toBe("Synthetic Reader"));
    change(label, value);
    if (label !== "Notice period / availability") change(`${label} country scope`, "US");
    if (label === "Current salary" || label === "Expected salary") {
      change("Salary currency (ISO code)", "USD"); change("Salary currency (ISO code) country scope", "US"); change("Salary currency (ISO code) valid until", future);
    }
    change(`${label} valid until`, "2000-01-01");
    approve(); attest(); save();
    const control = field(`${label} valid until`);
    expect(control.closest("details")?.open).toBe(true); expect(document.activeElement).toBe(control);
    expect(control.getAttribute("aria-invalid")).toBe("true");
    expect(document.getElementById(control.getAttribute("aria-describedby")!)?.textContent).toMatch(new RegExp(`^${errorLabel}:.*future expiry`, "i"));
    expect(onConfirm).not.toHaveBeenCalled();
    change(`${label} valid until`, future); approve(); attest(); save(); expect(onConfirm).toHaveBeenCalledOnce();
  });
});
