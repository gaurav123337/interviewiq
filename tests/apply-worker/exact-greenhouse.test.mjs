import { deepEqual, equal, rejects } from "node:assert/strict";
import { test } from "node:test";

const link = "https://job-boards.greenhouse.io/example/jobs/42";
const fixture = {
  id: 42, absolute_url: link, title: "TypeScript Developer", company_name: "Example",
  location: { name: "Remote" }, content: "&lt;p&gt;TypeScript and PostgreSQL&lt;/p&gt;",
  updated_at: "2026-12-03T00:00:00Z"
};

async function importer() {
  try { return (await import("../../supabase/functions/_shared/exactGreenhouse.ts")).loadExactGreenhouse; }
  catch (error) { if (error.code === "ERR_MODULE_NOT_FOUND") return null; throw error; }
}

test("requests only the fixed single-posting API and does not substitute an update date", async () => {
  const load = await importer();
  equal(typeof load, "function", "exact Greenhouse import is available");
  const requests = [];
  const result = await load(`${link}?gh_src=tracker`, async (url, options) => {
    requests.push([url, options.maxRedirects]);
    return Response.json(fixture);
  });
  deepEqual(requests, [["https://boards-api.greenhouse.io/v1/boards/example/jobs/42", 0]]);
  equal(result.job.jobUrl, link);
  equal(result.job.company, "Example");
  equal(result.job.postedAt, null);
  equal(result.job.description, "TypeScript and PostgreSQL");
});

test("never fetches an unsupported link or accepts a different posting", async () => {
  const load = await importer();
  equal(typeof load, "function", "exact Greenhouse import is available");
  let requests = 0;
  const fetcher = async () => { requests += 1; return Response.json(fixture); };
  for (const url of ["http://boards.greenhouse.io/example/jobs/42", "https://boards.greenhouse.io.evil.example/example/jobs/42", "https://boards.greenhouse.io/example", "https://127.0.0.1/example/jobs/42", "https://boards.greenhouse.io:1234/example/jobs/42"]) {
    await rejects(load(url, fetcher));
  }
  equal(requests, 0);
  await rejects(load(link, async () => Response.json({ ...fixture, id: 43 })), /posting identity/i);
  await rejects(load(link, async () => Response.json({ ...fixture, absolute_url: "https://job-boards.greenhouse.io/other/jobs/42" })), /posting identity/i);
  await rejects(load(link, async () => new Response(null, { status: 404 })), /closed|unavailable/i);
});
