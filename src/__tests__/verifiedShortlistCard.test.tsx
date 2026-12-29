// @vitest-environment jsdom
/* Verified shortlist card: rejected → manual review override and stale decision UI. */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { PipelineClient, VerifiedJobShortlist } from "../services/applyPipeline";

const mocks = vi.hoisted(() => ({
  listVerifiedShortlist: vi.fn(), listSavedReviewPostings: vi.fn(), saveReviewPosting: vi.fn(),
  getProfile: vi.fn(), getSettings: vi.fn(), dispose: vi.fn()
}));

vi.mock("../services/cloud", () => ({
  getCloudState: () => ({ user: { id: "00000000-0000-4000-8000-000000000001" } }),
  getSupabaseClient: async () => null
}));

vi.mock("../services/jobs", () => ({ getJobFeedStatus: async () => [] }));

vi.mock("../services/applyPipeline", async original => {
  const actual = await original<typeof import("../services/applyPipeline")>();
  return {
    ...actual,
    createPipelineClient: () => ({ ...mocks, check: () => {} }) as unknown as PipelineClient
  };
});

import { VerifiedJobShortlistCard } from "../components/jobs/VerifiedJobShortlistCard";

const userId = "00000000-0000-4000-8000-000000000001";
const baseJob = {
  jobUrl: "https://boards.greenhouse.io/example/jobs/1", title: "Confirmed match", company: "Acme",
  description: "TypeScript required.", skills: ["typescript"], location: "Remote", source: "greenhouse"
};
const ready: VerifiedJobShortlist = {
  state: "ready", scanned: 3, hasMore: false, profileRevision: 2, settingsRevision: 3,
  items: [
    { id: "1", job: baseJob, state: "shortlist", score: 100, reason: null, matched: [["typescript"]], missing: [] },
    { id: "2", job: { ...baseJob, title: "Rejected role" }, state: "rejected", score: null, reason: "role_filter", matched: [], missing: [] }
  ]
};

function renderCard() {
  return render(<VerifiedJobShortlistCard userId={userId} canDiscover matchRevision={0} onReview={vi.fn()} />);
}

afterEach(() => {
  cleanup();
  for (const mock of Object.values(mocks)) if (typeof mock === "function" && "mockReset" in mock) mock.mockReset();
});

describe("VerifiedJobShortlistCard", () => {
  it("moves a rejected item to manual review without making it approvable or shortlisted", async () => {
    mocks.listVerifiedShortlist.mockResolvedValue(ready);
    mocks.getProfile.mockResolvedValue({ revision: 2 });
    mocks.getSettings.mockResolvedValue({ revision: 3 });
    mocks.listSavedReviewPostings.mockResolvedValue([]);
    renderCard();
    await screen.findByRole("region", { name: "Shortlist" });
    fireEvent.click(screen.getByText("Rejected (1)"));
    const rejectedRow = screen.getByText("Rejected role").closest("li")!;
    expect(within(rejectedRow).queryByRole("button", { name: "Review this posting" })).toBeNull();
    fireEvent.click(within(rejectedRow).getByRole("button", { name: "Move to manual review" }));
    const reviewRegion = screen.getByRole("region", { name: "Needs review" });
    expect(within(reviewRegion).getByText("Moved to manual review for this session · Still a rejected match · No approval or submission is authorized.")).toBeTruthy();
    // A moved rejected item still has no exact-review or approval control.
    expect(within(reviewRegion).queryByRole("button", { name: "Review this posting" })).toBeNull();
    expect(screen.getByRole("region", { name: "Shortlist" }).textContent).not.toContain("Rejected role");
    fireEvent.click(within(reviewRegion).getByRole("button", { name: "Return to rejected" }));
    expect(screen.getByRole("region", { name: "Needs review" }).textContent).not.toContain("Rejected role");
  });

  it("shows a stale-decision notice when the shortlist revisions differ from the current ones", async () => {
    mocks.listVerifiedShortlist.mockResolvedValue(ready);
    mocks.getProfile.mockResolvedValue({ revision: 5 });
    mocks.getSettings.mockResolvedValue({ revision: 3 });
    mocks.listSavedReviewPostings.mockResolvedValue([]);
    renderCard();
    expect(await screen.findByText(/These decisions are stale: your confirmed profile changed/)).toBeTruthy();
    expect(screen.getByText(/A stale decision never authorizes approval or submission/)).toBeTruthy();
  });

  it("does not claim staleness when the revisions match", async () => {
    mocks.listVerifiedShortlist.mockResolvedValue(ready);
    mocks.getProfile.mockResolvedValue({ revision: 2 });
    mocks.getSettings.mockResolvedValue({ revision: 3 });
    mocks.listSavedReviewPostings.mockResolvedValue([]);
    renderCard();
    await screen.findByRole("region", { name: "Shortlist" });
    await waitFor(() => expect(mocks.getSettings).toHaveBeenCalled());
    expect(screen.queryByText(/These decisions are stale/)).toBeNull();
  });
});
