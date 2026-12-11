import { assertEquals, assertRejects } from "jsr:@std/assert";
import { fetchGreenhouseListings, requestFeed, fetchWorkdayListings } from "./sources.ts";

Deno.test("Greenhouse uses first_published from matching detail and never certifies an update", async () => {
  const changed = "2026-12-08T08:00:00Z";
  const requests: string[] = [];
  const { jobs } = await fetchGreenhouseListings("acme", async (url) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path.endsWith("/acme")) return Response.json({ name: "Acme" });
    if (path.endsWith("/jobs")) return Response.json({ jobs: [
      { id: 31, title: "Engineer", absolute_url: "https://boards.greenhouse.io/acme/jobs/31", updated_at: changed },
      { id: 32, title: "Designer", absolute_url: "https://boards.greenhouse.io/acme/jobs/32", updated_at: changed },
      { id: 33, title: "Writer", absolute_url: "https://boards.greenhouse.io/acme/jobs/33", updated_at: changed },
    ] });
    if (path.endsWith("/31")) return Response.json({ id: 31, first_published: "2026-12-06T09:00:00-05:00", updated_at: changed });
    if (path.endsWith("/32")) return Response.json({ id: 32, first_published: "not a timestamp", updated_at: changed });
    return Response.json({ id: 999, first_published: "2026-12-07T11:00:00Z" });
  });
  assertEquals(jobs.map(j => ({ id: j.id, postedAt: j.postedAt, meta: j.meta })), [
    { id: 31, postedAt: "2026-12-06T14:00:00.000Z", meta: { postedAtSource: "first_published" } },
    { id: 32, postedAt: null, meta: {} },
    { id: 33, postedAt: null, meta: {} },
  ]);
  assertEquals(requests.filter(p => /\/jobs\/\d+$/.test(p)).length, 3);
});

Deno.test("an unrecognized RSS destination is rejected before any request", async () => {
  await assertRejects(() => requestFeed("rss", "https://unknown.example.test/jobs.rss", {}, async () => {
    throw new Error("unexpected network request");
  }), Error, "destination not allowed");
});

Deno.test("Workday reports an invalid CXS response separately from a genuine empty board", async () => {
  const ref = "mastercard/CorporateCareers";
  await assertRejects(() => fetchWorkdayListings(ref, async () => Response.json({ total: 10 })), Error, "invalid Workday jobs payload");
  assertEquals(await fetchWorkdayListings(ref, async (_url, init) => {
    assertEquals(init?.method, "POST");
    assertEquals(init?.maxRedirects, 0);
    assertEquals(JSON.parse(init?.body ?? ""), { appliedFacets: {}, limit: 20, offset: 0 });
    return Response.json({ total: 0, jobPostings: [] });
  }), { company: "mastercard", jobs: [] });
});
