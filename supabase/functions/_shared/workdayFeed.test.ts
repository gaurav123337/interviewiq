/* Deno tests for the Workday CXS feed parser (Phase 4 cloud collectors).
   Pure, CI-run via `deno test supabase/functions/_shared/`. */

import { assertEquals, assert } from "jsr:@std/assert";
import { parseWorkdayRef, parseWorkdayPostings, proseAgeToHours } from "./workdayFeed.ts";

Deno.test("a tenant/site ref names the CXS POST endpoint", () => {
  const ref = parseWorkdayRef("mastercard/CorporateCareers");
  assert(ref !== null);
  assertEquals(ref.apiUrl, "https://mastercard.wd1.myworkdayjobs.com/wday/cxs/mastercard/CorporateCareers/jobs");
});

Deno.test("a ref that already names its data-center host keeps the host, drops the suffix from the cxs path", () => {
  const ref = parseWorkdayRef("kla.wd1/Penang_Semicon");
  assert(ref !== null);
  assertEquals(ref.apiUrl, "https://kla.wd1.myworkdayjobs.com/wday/cxs/kla/Penang_Semicon/jobs");
});

Deno.test("garbage refs stay null (no guessed boards — fail-closed)", () => {
  assertEquals(parseWorkdayRef("mastercard"), null); // no site — unlistable
  assertEquals(parseWorkdayRef("mastercard/Corporate Careers"), null); // space never reaches the feed
  assertEquals(parseWorkdayRef("mastercard/CorporateCareers/extra"), null);
});

Deno.test("prose age stamps become honest hour estimates", () => {
  assertEquals(proseAgeToHours("Posted Today"), 0);
  assertEquals(proseAgeToHours("Posted 3 Hours Ago"), 3);
  assertEquals(proseAgeToHours("Posted 30+ Days Ago"), 30 * 24);
  assertEquals(proseAgeToHours("Posted Yesterday"), 24);
  assertEquals(proseAgeToHours("Posted Someday"), null);
});

Deno.test("postings parse: identity, location, remote, estimated posted_at", () => {
  const now = 1_700_000_000_000;
  const plan = parseWorkdayRef("wd/External");
  assert(plan !== null);
  const rows = parseWorkdayPostings(
    {
      jobPostings: [
        { title: "Senior Software Engineer", externalId: "R1724210-1", locationsText: "San Francisco, United States", postedOn: "Posted Today", canonicalPostingUrl: "https://wd.wd1.myworkdayjobs.com/en-US/External/job/Senior_R1724210-1" },
        { title: "Backend Engineer", externalId: "R1723999", locationsText: "Remote - India", postedOn: "Posted 30+ Days Ago", externalPath: "/job/Backend_R1723999" },
        { title: "No posting path (skip)", externalId: "3" },
      ],
    },
    { now, plan }
  );
  assertEquals(rows.length, 2);
  assertEquals(rows[0].externalId, "R1724210-1");
  assertEquals(rows[0].url, "https://wd.wd1.myworkdayjobs.com/en-US/External/job/Senior_R1724210-1");
  assertEquals(rows[0].postedAt, new Date(now).toISOString()); // posted today
  assertEquals(rows[1].remote, true);
  assertEquals(rows[1].postedAt, new Date(now - 30 * 24 * 3_600_000).toISOString());
});

Deno.test("CXS uses externalPath as the posting identity when externalId is absent", () => {
  const plan = parseWorkdayRef("mastercard/CorporateCareers");
  assert(plan !== null);
  const externalPath = "/job/Pune-India/Senior-Software-Engineer_R1724210-1";
  const rows = parseWorkdayPostings({ jobPostings: [
    { title: "Senior Software Engineer", externalPath, bulletFields: ["R1724210-1"], locationsText: "Pune, India", postedOn: "Posted Today" },
  ] }, { now: 1_700_000_000_000, plan });
  assertEquals(rows, [{
    externalId: externalPath,
    title: "Senior Software Engineer",
    location: "Pune, India",
    remote: false,
    url: "https://mastercard.wd1.myworkdayjobs.com/en-US/CorporateCareers/job/Pune-India/Senior-Software-Engineer_R1724210-1",
    postedAt: "2023-11-14T22:13:20.000Z",
  }]);
});

Deno.test("Workday drops misdirected URLs without discarding good siblings", () => {
  const plan = parseWorkdayRef("mastercard/CorporateCareers");
  assert(plan !== null);
  const rows = parseWorkdayPostings({ jobPostings: [
    { title: "Not this tenant", externalId: "1", canonicalPostingUrl: "https://other.wd1.myworkdayjobs.com/CorporateCareers/job/Not-this-board" },
    { title: "Wrong site", externalId: "2", canonicalPostingUrl: "https://mastercard.wd1.myworkdayjobs.com/Other/job/Not-this-board" },
    { title: "Wrong protocol", externalId: "3", canonicalPostingUrl: "file:///job/not-a-web-page" },
    { title: "Not a posting path", externalId: "4", externalPath: "/job/../other" },
    { title: "Good canonical", externalId: "5", canonicalPostingUrl: "https://mastercard.wd1.myworkdayjobs.com/en-US/CorporateCareers/job/Engineer_R5" },
  ] }, { plan });
  assertEquals(rows.map(r => r.externalId), ["5"]);
});

Deno.test("Workday treats extreme age stamps as unknown rather than crashing the board", () => {
  assertEquals(proseAgeToHours("  Posted Yesterday  "), 24);
  assertEquals(proseAgeToHours("Posted 99999999999999999999 Days Ago"), null);
});

Deno.test("the parser never manufactures rows for an absent postings array", () => {
  const plan = parseWorkdayRef("mastercard/CorporateCareers");
  assert(plan !== null);
  assertEquals(parseWorkdayPostings(null, { plan }), []);
  assertEquals(parseWorkdayPostings({ total: 5 }, { plan }), []);
});
