/* Deno tests for the gated-portal posting identity helper. Pure, CI-run via
   `deno test supabase/functions/_shared/` without network permissions. */

import { assertEquals } from "jsr:@std/assert";
import { parseManualCaptureUrl } from "./manualCaptureUrl.ts";

Deno.test("LinkedIn direct posting links canonicalise by numeric ID", () => {
  assertEquals(parseManualCaptureUrl("https://www.linkedin.com/jobs/view/1234567890"), {
    portal: "linkedin", externalId: "1234567890", url: "https://www.linkedin.com/jobs/view/1234567890"
  });
  assertEquals(parseManualCaptureUrl("https://LinkedIn.com:443/jobs/view/software-engineer-1234567890/?trackingId=token%2Fsample#anchor"), {
    portal: "linkedin", externalId: "1234567890", url: "https://www.linkedin.com/jobs/view/1234567890"
  });
  assertEquals(parseManualCaptureUrl("https://linkedin.com/jobs/view/1234567890?utm_source=second")?.url, "https://www.linkedin.com/jobs/view/1234567890");
});

Deno.test("Naukri direct posting links canonicalise by the ID-bearing slug", () => {
  assertEquals(parseManualCaptureUrl("https://www.naukri.com/job-listings-software-engineer-1234567890"), {
    portal: "naukri", externalId: "1234567890", url: "https://www.naukri.com/job-listings-software-engineer-1234567890"
  });
  assertEquals(parseManualCaptureUrl("https://naukri.com/job-listings-software-engineer-1234567890/?src=tracking#fragment"), {
    portal: "naukri", externalId: "1234567890", url: "https://www.naukri.com/job-listings-software-engineer-1234567890"
  });
  assertEquals(parseManualCaptureUrl("https://www.naukri.com/job-listings-updated-slug-1234567890")?.externalId, "1234567890");
});

Deno.test("search, listing and malformed links are rejected", () => {
  for (const bad of [
    "", "not a url", "http://www.linkedin.com/jobs/view/1234567890",
    "https://www.linkedin.com.example.com/jobs/view/1234567890",
    "https://www.linkedin.com@evil.example/jobs/view/1234567890",
    "https://user@linkedin.com/jobs/view/1234567890",
    "https://www.linkedin.com:444/jobs/view/1234567890",
    "https://www.linkedin.com/jobs/search/?currentJobId=1234567890",
    "https://linkedin.com/redirect?url=https://www.linkedin.com/jobs/view/1234567890",
    "https://www.linkedin.com/jobs/view/no-id",
    "https://www.linkedin.com/jobs/view/x%2F1234567890",
    "https://linkedin.com/jobs/view/../1234567890",
    "https://www.naukri.com/job-listings-engineer-123",
    "https://www.naukri.com/software-engineer-jobs",
    "https://naukri.com.evil.invalid/job-listings-engineer-1234567890",
    "https://boards.greenhouse.io/example/jobs/1234567890",
    "https://www.linkedin.com/jobs/view/1234567890?track=\nunsafe"
  ]) assertEquals(parseManualCaptureUrl(bad), null, `must reject ${JSON.stringify(bad)}`);
  assertEquals(parseManualCaptureUrl(1234), null);
  assertEquals(parseManualCaptureUrl(null), null);
});
