// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PipelineSettingsForm } from "../components/jobs/PipelineSettingsForm";
import { DEFAULT_PIPELINE_SETTINGS, type PipelineSettings } from "../services/applyPipeline";

afterEach(cleanup);
const field = (label: RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const change = (label: RegExp, value: string) => fireEvent.change(field(label), { target: { value } });
const save = () => fireEvent.click(screen.getByRole("button", { name: /save pipeline preferences/i }));
function description(input: HTMLElement) {
  return (input.getAttribute("aria-describedby") ?? "").split(/\s+/).map(id => document.getElementById(id)?.textContent).join(" ");
}
function setup(value: PipelineSettings = DEFAULT_PIPELINE_SETTINGS) {
  const props = { value, busy: false, canEdit: true, onDirtyChange: vi.fn(), onSave: vi.fn(async (_: PipelineSettings) => {}) };
  return { ...render(<PipelineSettingsForm {...props} />), props };
}

describe("pipeline preferences", () => {
  it("shows the essentials first and saves a mode preference, not a grant or other consent", () => {
    const value: PipelineSettings = { ...DEFAULT_PIPELINE_SETTINGS, roles: ["Analyst"], locations: ["Paris, France"], countries: ["FR"], excludeCompanies: ["Example, Inc."], minimumSalary: { value: 3200, currency: "EUR", period: "month" }, quietFrom: "22:30", quietTo: "07:15", weeklyCap: 37, requireWorkAuthorization: true, allowSponsorship: false };
    const { props } = setup(value);
    const review = screen.getByRole<HTMLInputElement>("radio", { name: /review/i });
    const auto = screen.getByRole<HTMLInputElement>("radio", { name: /auto-submit/i });
    expect(review.checked).toBe(true);
    expect(description(review)).toMatch(/does not open, fill or submit/i);
    expect(description(auto)).toMatch(/separate.*permission.*similar jobs.*site/i);
    expect(auto.closest("details")).toBeNull();
    expect(field(/target roles/i).closest("details")).toBeNull();
    for (const name of [/advanced.*filters/i, /application limits/i, /quiet hours/i]) {
      const disclosure = screen.getByText(name, { selector: "summary" }).closest("details");
      expect(disclosure?.open).toBe(false);
    }
    fireEvent.click(auto);
    expect(props.onSave).not.toHaveBeenCalled();
    save();
    expect(props.onSave.mock.calls).toEqual([[{ ...value, autoSubmit: true }]]);
  });

  it("preserves punctuation when appending an employer exclusion", () => {
    const { props } = setup({ ...DEFAULT_PIPELINE_SETTINGS, excludeCompanies: ["Example, Inc.", "North & West"] });
    fireEvent.click(screen.getByText(/advanced.*filters/i, { selector: "summary" }));
    const employers = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Excluded employers" });
    expect(employers.value).toBe("Example, Inc.\nNorth & West");
    expect(description(employers)).toMatch(/one.*per line/i);
    fireEvent.change(employers, { target: { value: employers.value + "\nAcme, Inc." } });
    save();
    expect(props.onSave.mock.calls[0][0].excludeCompanies).toEqual(["Example, Inc.", "North & West", "Acme, Inc."]);
  });

  it("treats a comma in a new employer or city as part of that entry", () => {
    const { props } = setup({ ...DEFAULT_PIPELINE_SETTINGS, locations: ["Paris, France", "Remote"] });
    fireEvent.click(screen.getByText(/advanced.*filters/i, { selector: "summary" }));
    change(/excluded employers/i, "Acme, Inc.");
    const locations = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Pipeline locations" });
    expect(locations.value).toBe("Paris, France\nRemote");
    expect(description(locations)).toMatch(/one location per line/i);
    fireEvent.change(locations, { target: { value: locations.value + "\nAustin, TX" } });
    save();
    expect(props.onSave.mock.calls[0][0]).toMatchObject({ excludeCompanies: ["Acme, Inc."], locations: ["Paris, France", "Remote", "Austin, TX"] });
  });

  it("identifies enablement as account-wide and computer selection as per run", () => {
    const { props } = setup();
    const enable = screen.getByRole("checkbox", { name: "Enable the application pipeline for my account" });
    expect(description(enable)).toMatch(/all.*paired computers/i);
    expect(description(enable)).toMatch(/selected computer.*only.*run/i);
    fireEvent.click(enable);
    expect(props.onSave).not.toHaveBeenCalled();
    save();
    expect(props.onSave.mock.calls).toEqual([[{ ...DEFAULT_PIPELINE_SETTINGS, enabled: true }]]);
  });

  it("opens a closed filter, focuses the first error, and requires an explicit currency and pay period", () => {
    const { props } = setup();
    const disclosure = screen.getByText(/advanced.*filters/i, { selector: "summary" });
    fireEvent.click(disclosure);
    change(/minimum salary/i, "30");
    fireEvent.click(disclosure);
    save();
    const currency = field(/salary currency/i), period = screen.getByLabelText(/pay period/i);
    expect(props.onSave).not.toHaveBeenCalled();
    expect(disclosure.closest("details")?.open).toBe(true);
    expect(document.activeElement).toBe(currency);
    expect(currency.getAttribute("aria-invalid")).toBe("true");
    expect(description(currency)).toMatch(/three-letter.*USD/i);
    expect(period.getAttribute("aria-invalid")).toBe("true");
    expect(description(period)).toMatch(/choose.*hour.*month.*year/i);
    change(/salary currency/i, "usd");
    fireEvent.change(period, { target: { value: "hour" } });
    save();
    expect(props.onSave.mock.calls).toEqual([[{ ...DEFAULT_PIPELINE_SETTINGS, minimumSalary: { value: 30, currency: "USD", period: "hour" } }]]);
  });

  it.each([["start", "end"], ["end", "start"]])("blocks a quiet %s time without its %s and accepts an overnight pair", (given, missing) => {
    const { props } = setup();
    fireEvent.click(screen.getByText(/quiet hours/i, { selector: "summary" }));
    change(new RegExp(`quiet hours ${given}`, "i"), given === "start" ? "22:30" : "07:15");
    save();
    const input = field(new RegExp(`quiet hours ${missing}`, "i"));
    expect(document.activeElement).toBe(input);
    expect(description(input)).toMatch(/both.*blank/i);
    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(props.onSave).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: missing === "end" ? "07:15" : "22:30" } });
    save();
    expect(props.onSave.mock.calls).toEqual([[{ ...DEFAULT_PIPELINE_SETTINGS, quietFrom: "22:30", quietTo: "07:15" }]]);
  });

  it("keeps blank caps and invalid time zones actionable instead of sending a zero or a bad zone", () => {
    const { props } = setup();
    fireEvent.click(screen.getByText(/application limits/i, { selector: "summary" }));
    change(/daily cap/i, "");
    fireEvent.click(screen.getByText(/quiet hours/i, { selector: "summary" }));
    change(/time zone/i, "Nowhere/Here");
    save();
    expect(description(field(/daily cap/i))).toMatch(/whole number.*0.*100/i);
    expect(description(field(/time zone/i))).toMatch(/UTC/);
    expect(props.onSave).not.toHaveBeenCalled();
    change(/daily cap/i, "0");
    change(/time zone/i, "UTC");
    save();
    expect(props.onSave.mock.calls).toEqual([[{ ...DEFAULT_PIPELINE_SETTINGS, dailyCap: 0 }]]);
  });

  it("removes cleared optional filters without changing unrelated permissions", () => {
    const { props } = setup({ ...DEFAULT_PIPELINE_SETTINGS, enabled: true, autoSubmit: true, aiConsent: true,
      minimumSalary: { value: 25, currency: "USD", period: "hour" }, quietFrom: "22:00", quietTo: "07:00" });
    fireEvent.click(screen.getByText(/advanced.*filters/i, { selector: "summary" }));
    change(/minimum salary/i, ""); change(/salary currency/i, ""); change(/pay period/i, "");
    fireEvent.click(screen.getByText(/quiet hours/i, { selector: "summary" }));
    change(/quiet hours start/i, ""); change(/quiet hours end/i, "");
    save();
    expect(props.onSave.mock.calls).toEqual([[{ ...DEFAULT_PIPELINE_SETTINGS, enabled: true, autoSubmit: true, aiConsent: true }]]);
  });

  it("retains edits across an equivalent refresh and discards the entire draft without saving", () => {
    const value: PipelineSettings = { ...DEFAULT_PIPELINE_SETTINGS, roles: ["Engineer"], autoSubmit: true };
    const { props, rerender } = setup(value);
    change(/target roles/i, "Designer");
    fireEvent.click(screen.getByRole("radio", { name: /review/i }));
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    rerender(<PipelineSettingsForm {...props} value={{ ...value, roles: [...value.roles] }} />);
    expect(field(/target roles/i).value).toBe("Designer");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /review/i }).checked).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: /discard changes/i }));
    expect(field(/target roles/i).value).toBe("Engineer");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: /auto-submit/i }).checked).toBe(true);
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("locks edits during a save and does not mark the draft saved until the parent confirms a new revision", () => {
    const { props, rerender } = setup();
    change(/target roles/i, "Analyst");
    save();
    rerender(<PipelineSettingsForm {...props} saving />);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /saving preferences/i }).disabled).toBe(true);
    expect(field(/target roles/i).matches(":disabled")).toBe(true);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: /discard changes/i }).disabled).toBe(true);
    rerender(<PipelineSettingsForm {...props} />);
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(true);
    rerender(<PipelineSettingsForm key="revision-2" {...props} value={{ ...props.value, roles: ["Analyst"] }} />);
    expect(field(/target roles/i).value).toBe("Analyst");
    expect(props.onDirtyChange).toHaveBeenLastCalledWith(false);
  });
});
