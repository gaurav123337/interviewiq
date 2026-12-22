// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PipelineManualCapture } from "../components/jobs/PipelineManualCapture";
import { describeTaskOutcome } from "../components/jobs/PipelineTaskOutcome";
import type { ExactPostingPreview, ManualCapture, PipelineRun, PipelineTask } from "../services/applyPipeline";

afterEach(cleanup);
const userId = "00000000-0000-4000-8000-000000000001", bindingId = "10000000-0000-4000-8000-000000000001";
const jobUrl = "https://www.linkedin.com/jobs/view/1234567890";
const now = new Date().toISOString();
const capture: ManualCapture = { id: "20000000-0000-4000-8000-000000000001", portal: "linkedin", jobUrl, title: "Frontend Engineer", company: "Acme",
  location: "Bengaluru", country: "IN", description: "TypeScript required.", postedAt: null, remote: false, version: 1, savedAt: now, updatedAt: now };
const preview: ExactPostingPreview = { id: "30000000-0000-4000-8000-000000000001", version: 1, bindingId,
  job: { jobUrl, title: "Frontend Engineer", company: "Acme", description: "TypeScript required.", skills: ["typescript"], location: "Bengaluru", country: "IN", source: "manual_capture", externalId: "1234567890", portal: "linkedin" },
  state: "needs_review", score: null, reason: "posting_age_unknown_or_stale", matched: [["typescript"]], missing: [],
  profileRevision: 1, settingsRevision: 1, answersRevision: 1, maxAgeDays: 14, autoAllowed: false, needsExactSwitch: false, reviewPolicy: "manual_only", provenance: "user_provided" };
const shortlistPreview: ExactPostingPreview = { ...preview, state: "shortlist", reason: null, score: 100,
  job: { ...preview.job, postedAt: new Date(Date.now() - 3600_000).toISOString() } };
const run: PipelineRun = { id: "40000000-0000-4000-8000-000000000001", bindingId, scope: "exact", mode: "review", status: "queued", profileRevision: 1, settingsRevision: 1, answersRevision: 1, candidateCount: 1, taskCount: 1, createdAt: now, startedAt: null, finishedAt: null };

function renderCapture(overrides: Partial<Parameters<typeof PipelineManualCapture>[0]> = {}) {
  const props = {
    userId, bindingId, agentLabel: "Test PC", busy: false, canQueue: true, profileRevision: 1, settingsRevision: 1, answersRevision: 1,
    onList: vi.fn(async () => [capture]), onSave: vi.fn(async () => capture), onPreview: vi.fn(async () => preview), onSwitch: vi.fn(async () => shortlistPreview), onQueue: vi.fn(async () => run),
    ...overrides,
  };
  return { props, ...render(<PipelineManualCapture {...props} />) };
}

describe("private manual capture for gated portals", () => {
  it("lists owner captures as user-provided and unverified with an original-posting link", async () => {
    renderCapture();
    expect(await screen.findByText("Frontend Engineer · Acme · Bengaluru")).toBeTruthy();
    expect(screen.getAllByText("User-provided · unverified").length).toBeGreaterThan(0);
    expect(screen.getByRole("link", { name: "View original posting" }).getAttribute("href")).toBe(jobUrl);
    expect(screen.getByText(/Posting version: 1/)).toBeTruthy();
  });

  it("saves a canonical direct link with details and never calls the portal or queues", async () => {
    const { props } = renderCapture({ onList: vi.fn(async () => []) });
    await screen.findByText("No private captures yet.");
    fireEvent.change(screen.getByLabelText("Naukri or LinkedIn posting URL"), { target: { value: "https://LinkedIn.com:443/jobs/view/software-engineer-1234567890/?trackingId=x#frag" } });
    fireEvent.change(screen.getByLabelText("Manual capture title"), { target: { value: "Frontend Engineer" } });
    fireEvent.change(screen.getByLabelText("Manual capture employer"), { target: { value: "Acme" } });
    fireEvent.change(screen.getByLabelText("Manual capture location"), { target: { value: "Bengaluru" } });
    fireEvent.change(screen.getByLabelText("Manual capture country"), { target: { value: "IN" } });
    fireEvent.click(screen.getByRole("button", { name: "Save private capture" }));
    await waitFor(() => expect(props.onSave).toHaveBeenCalledWith({ url: jobUrl, title: "Frontend Engineer", company: "Acme", location: "Bengaluru", country: "IN", remote: false }));
    expect(await screen.findByText("Private capture saved. Nothing was queued or submitted.")).toBeTruthy();
    expect(props.onQueue).not.toHaveBeenCalled();
  });

  it("rejects a search/listing link and a missing title or employer before calling save", async () => {
    const { props } = renderCapture({ onList: vi.fn(async () => []) });
    await screen.findByText("No private captures yet.");
    fireEvent.change(screen.getByLabelText("Naukri or LinkedIn posting URL"), { target: { value: "https://www.linkedin.com/jobs/search/?currentJobId=1234567890" } });
    expect(screen.getByText(/not a search or listing page/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Manual capture title"), { target: { value: "T" } });
    fireEvent.change(screen.getByLabelText("Manual capture employer"), { target: { value: "C" } });
    fireEvent.click(screen.getByRole("button", { name: "Save private capture" }));
    expect(await screen.findByText(/direct HTTPS link/)).toBeTruthy();
    expect(props.onSave).not.toHaveBeenCalled();
  });

  it("shows manual-only provenance and no misleading percentage when a capture has no date", async () => {
    const { props } = renderCapture();
    await screen.findByText("Frontend Engineer · Acme · Bengaluru");
    fireEvent.click(screen.getByRole("button", { name: "Preview match" }));
    await waitFor(() => expect(props.onPreview).toHaveBeenCalledWith(capture.id));
    expect(await screen.findByText(/User-provided LinkedIn capture · unverified/)).toBeTruthy();
    expect(screen.getByText(/Nothing was fetched from the portal/)).toBeTruthy();
    expect(screen.getByText(/does not provide a publication date/)).toBeTruthy();
    expect(screen.getByText(/Confirmed skill match: Not scored/)).toBeTruthy();
    expect(screen.queryByText(/Confirmed skill match: 0%/)).toBeNull();
    // A needs-review capture offers no approval controls at all.
    expect(screen.queryByRole("button", { name: "Queue this posting" })).toBeNull();
    expect(screen.queryByRole("radio", { name: "Auto-submit this posting" })).toBeNull();
  });

  it("queues only after explicit review-only confirmation and never offers auto", async () => {
    const onQueue = vi.fn(async (_post: ExactPostingPreview, _mode: "review" | "auto", _approvalId: string) => run);
    const { props } = renderCapture({ onPreview: vi.fn(async () => shortlistPreview), onQueue });
    await screen.findByText("Frontend Engineer · Acme · Bengaluru");
    fireEvent.click(screen.getByRole("button", { name: "Preview match" }));
    const queue = await screen.findByRole<HTMLButtonElement>("button", { name: "Queue this posting" });
    expect(queue.disabled).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Auto-submit this posting" }).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText("I approve this exact posting for manual review only."));
    expect(queue.disabled).toBe(false);
    fireEvent.click(queue);
    await waitFor(() => expect(onQueue).toHaveBeenCalledWith(shortlistPreview, "review", expect.any(String)));
    expect(onQueue.mock.calls[0][1]).toBe("review");
    expect(props.onQueue).toBe(onQueue);
  });

  it("marks a manual-capture task as ready for manual review without a local-agent handoff", () => {
    const task: PipelineTask = { id: "50000000-0000-4000-8000-000000000001", runId: run.id, bindingId, status: "waiting_review",
      profileRevision: 1, settingsRevision: 1, answersRevision: 1, score: 100, reason: "Manual review only; nothing was submitted.",
      job: { jobUrl, title: "Frontend Engineer", company: "Acme", description: "TypeScript required.", skills: ["typescript"], location: "Bengaluru", source: "manual_capture", externalId: "1234567890", portal: "linkedin" } };
    const outcome = describeTaskOutcome(task, run, { online: true, ready: true }, []);
    expect(outcome.label).toBe("Ready for manual review");
    expect(outcome.next).toMatch(/User-provided capture · unverified/);
    expect(outcome.next).toMatch(/no local-agent handoff/);
  });
});
