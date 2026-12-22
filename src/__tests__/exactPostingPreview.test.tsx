// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PipelineExactPosting } from "../components/jobs/PipelineExactPosting";
import type { ExactPostingPreview } from "../services/applyPipeline";

const jobUrl = "https://job-boards.eu.greenhouse.io/valtech/jobs/5036466101";
afterEach(cleanup);
const postedAt = new Date(Date.now() - 25 * 86_400_000).toISOString();
const preview: ExactPostingPreview = {
  id: "50000000-0000-4000-8000-000000000003", version: 1, bindingId: "50000000-0000-4000-8000-000000000001",
  job: { jobUrl, title: "Frontend Developer", company: "Valtech", description: "", skills: ["react"],
    location: "Bengaluru", country: "IN", postedAt, source: "greenhouse", externalId: "5036466101" },
  state: "rejected", score: null, reason: "posting_age_unknown_or_stale", matched: [["react"]], missing: [],
  profileRevision: 1, settingsRevision: 4, answersRevision: 1, maxAgeDays: 30,
  autoAllowed: false, needsExactSwitch: false, reviewPolicy: "manual_only", provenance: "provider_verified",
};

function renderPreview(value: ExactPostingPreview) {
  return render(<PipelineExactPosting agentLabel="Test PC" busy={false} canQueue={false} profileRevision={1}
    settingsRevision={4} answersRevision={1} onImport={async () => value} onSwitch={async () => null} onQueue={async () => null} />);
}

async function open(value: ExactPostingPreview) {
  const container = renderPreview(value).container;
  fireEvent.change(screen.getByLabelText("Greenhouse posting URL"), { target: { value: jobUrl } });
  fireEvent.click(screen.getByRole("button", { name: "Preview posting" }));
  await screen.findByText(/Confirmed skill match:/);
  return container;
}

describe("exact preview explanations", () => {
  it("shows Not scored with the posting age and saved limit instead of 0%", async () => {
    const container = await open(preview);
    expect(screen.getByText(/Not scored/)).toBeTruthy();
    expect(screen.getByText(/25 days ago; your limit is 30 days/)).toBeTruthy();
    expect(container.textContent).not.toContain("0%");
    expect(container.textContent).toContain("Country: IN");
  });

  it("keeps a genuinely scored zero visible", async () => {
    const container = await open({ ...preview, score: 0, reason: "below_threshold" });
    expect(screen.getByText(/Confirmed skill match: 0%/)).toBeTruthy();
    expect(screen.getByText(/below your threshold/)).toBeTruthy();
    expect(container.textContent).not.toContain("Not scored");
  });

  it("says when the publication date is missing", async () => {
    const { postedAt: _postedAt, ...job } = preview.job;
    await open({ ...preview, job });
    expect(screen.getByText(/does not provide a publication date/)).toBeTruthy();
  });
});
