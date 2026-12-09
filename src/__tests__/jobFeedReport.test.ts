import { describe, expect, it } from "vitest";
import { classifyJobsFetchReport } from "../services/admin/config";

describe("admin job feed reports", () => {
  it("distinguishes a failed zero, a successful zero, and a positive ATS count", () => {
    expect(classifyJobsFetchReport({ per_source: {
      "workday:private-board": 0, "rss:https://feed.example.test/jobs": 0, "lever:board": 7,
    }, errors: { "workday:private-board": "HTTP 503", "ashby:errors-only": "timeout" } })).toEqual([
      { source: "workday:private-board", state: "failed", found: 0, error: "HTTP 503" },
      { source: "rss:https://feed.example.test/jobs", state: "empty", found: 0, error: null },
      { source: "lever:board", state: "healthy", found: 7, error: null },
      { source: "ashby:errors-only", state: "failed", found: null, error: "timeout" },
    ]);
  });

  it("uses each browser target's ID and failure instead of iterating array indices", () => {
    expect(classifyJobsFetchReport({ per_source: [
      { targetId: "ok-target", host: "boards.example.test", found: 7, added: 0 },
      { targetId: "empty-target", host: "boards.example.test", found: 0, added: 0 },
      { targetId: "blocked-target", host: "other.example.test", found: 0, added: 0, error: "HTTP 403" },
      { targetId: "error-map-target", found: 3 },
      { targetId: "malformed-count", found: "0" },
      null,
    ], errors: { "error-map-target": "Navigation timed out" } })).toEqual([
      { source: "ok-target", state: "healthy", found: 7, error: null },
      { source: "empty-target", state: "empty", found: 0, error: null },
      { source: "blocked-target", state: "failed", found: 0, error: "HTTP 403" },
      { source: "error-map-target", state: "failed", found: 3, error: "Navigation timed out" },
      { source: "malformed-count", state: "unknown", found: null, error: null },
    ]);
  });
});
