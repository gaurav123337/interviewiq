/* Verified shortlist view rules — rejected → manual review override and
   stale-decision detection. Pure helpers exercised by the client suite. */

import { describe, expect, it } from "vitest";
import { decisionStaleness, partitionShortlist } from "../components/jobs/shortlistView";
import type { VerifiedJobMatch } from "../services/applyPipeline";

const base: VerifiedJobMatch = {
  id: "1", state: "shortlist", score: 90, reason: null, matched: [["typescript"]], missing: [],
  job: { jobUrl: "https://boards.greenhouse.io/example/jobs/1", title: "Engineer", company: "Acme", description: "", skills: ["typescript"], location: "Remote", source: "greenhouse" }
};
const rejected: VerifiedJobMatch = { ...base, id: "2", state: "rejected", score: null, reason: "role_filter" };
const needsReview: VerifiedJobMatch = { ...base, id: "3", state: "needs_review", score: null, reason: "posting_age_unknown_or_stale" };

describe("partitionShortlist", () => {
  it("groups by state and keeps rejected items out of the default shortlist", () => {
    const view = partitionShortlist([base, needsReview, rejected]);
    expect(view.shortlisted.map(i => i.id)).toEqual(["1"]);
    expect(view.needsReview.map(i => i.id)).toEqual(["3"]);
    expect(view.rejected.map(i => i.id)).toEqual(["2"]);
  });

  it("moves a rejected item into manual review without promoting it to the shortlist", () => {
    const view = partitionShortlist([base, needsReview, rejected], { "2": true });
    expect(view.shortlisted.map(i => i.id)).toEqual(["1"]);
    expect(view.needsReview.map(i => i.id)).toEqual(["3", "2"]);
    expect(view.rejected).toEqual([]);
    expect(view.needsReview.find(i => i.id === "2")?.state).toBe("rejected");
  });

  it("only moves rejected items: a marker on a shortlisted item changes nothing", () => {
    const view = partitionShortlist([base, rejected], { "1": true });
    expect(view.shortlisted.map(i => i.id)).toEqual(["1"]);
    expect(view.needsReview).toEqual([]);
    expect(view.rejected.map(i => i.id)).toEqual(["2"]);
  });
});

describe("decisionStaleness", () => {
  const ready = { state: "ready" as const, profileRevision: 2, settingsRevision: 3 };

  it("reports a stale decision when the profile or preferences changed", () => {
    expect(decisionStaleness(ready, 2, 3)).toEqual({ stale: false, profile: false, settings: false });
    expect(decisionStaleness(ready, 4, 3)).toEqual({ stale: true, profile: true, settings: false });
    expect(decisionStaleness(ready, 2, 5)).toEqual({ stale: true, profile: false, settings: true });
    expect(decisionStaleness(ready, 4, 5)).toEqual({ stale: true, profile: true, settings: true });
  });

  it("never claims staleness when revisions are missing or the shortlist is not ready", () => {
    expect(decisionStaleness(ready, null, null).stale).toBe(false);
    expect(decisionStaleness({ state: "ready", profileRevision: null, settingsRevision: null }, 1, 1).stale).toBe(false);
    expect(decisionStaleness({ state: "setup_required", profileRevision: 1, settingsRevision: 1 }, 9, 9).stale).toBe(false);
    expect(decisionStaleness({ state: "unavailable", profileRevision: 1, settingsRevision: 1 }, 9, 9).stale).toBe(false);
  });
});
