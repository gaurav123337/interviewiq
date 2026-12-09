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

const openfxAlias = "https://my.greenhouse.io/jobs/openfx/4512345008";
const openfxLink = "https://job-boards.greenhouse.io/openfx/jobs/4512345008";
const openfxFixture = { ...fixture, id: 4512345008, absolute_url: openfxLink, company_name: "OpenFX" };

test("imports an OpenFX-style dashboard alias through the fixed public posting API only", async () => {
  const load = await importer();
  const requests = [];
  const result = await load(`${openfxAlias}?gh_src=fixture#details`, async (url, options) => {
    requests.push([url, options.maxRedirects]);
    return Response.json(openfxFixture);
  });
  deepEqual(requests, [["https://boards-api.greenhouse.io/v1/boards/openfx/jobs/4512345008", 0]]);
  equal(result.board, "openfx");
  equal(result.externalId, "4512345008");
  equal(result.job.jobUrl, openfxLink);
  equal(result.job.company, "OpenFX");
});

test("rejects unsupported dashboard URLs without fetching", async () => {
  const load = await importer();
  let requests = 0;
  const fetcher = async () => { requests += 1; return Response.json(openfxFixture); };
  for (const url of [
    "http://my.greenhouse.io/jobs/openfx/4512345008",
    "https://my.greenhouse.io.evil.example/jobs/openfx/4512345008",
    "https://user:pass@my.greenhouse.io/jobs/openfx/4512345008",
    "https://my.greenhouse.io:8443/jobs/openfx/4512345008",
    "https://my.greenhouse.io/jobs/openfx?gh_jid=4512345008",
    "https://my.greenhouse.io/openfx/jobs/4512345008",
    "https://my.greenhouse.io/jobs/OpenFX/4512345008",
    "https://my.greenhouse.io/jobs/openfx/04512345008",
    "https://my.greenhouse.io/jobs/openfx/./4512345008",
    `${openfxAlias}/edit`,
  ]) {
    await rejects(load(url, fetcher), { status: 400 }, url);
  }
  equal(requests, 0);
});

test("requires a public provider URL with a canonical posting ID even for dashboard input", async () => {
  const load = await importer();
  for (const overrides of [
    { absolute_url: openfxAlias },
    { absolute_url: "https://job-boards.greenhouse.io/openfx/jobs/04512345008" },
    { id: "04512345008" },
  ]) {
    await rejects(load(openfxAlias, async () => Response.json({ ...openfxFixture, ...overrides })),
      { status: 502, message: /posting identity/i });
  }
});

test("the shared parser recognizes dashboard aliases only with an explicit opt-in", async () => {
  const { parseGreenhousePostingUrl } = await import("../../supabase/functions/_shared/greenhousePostingUrl.ts");
  equal(parseGreenhousePostingUrl(openfxAlias), null);
  deepEqual(parseGreenhousePostingUrl(openfxAlias, true), { board: "openfx", externalId: "4512345008", url: openfxLink });
  for (const host of ["boards.greenhouse.io", "job-boards.greenhouse.io"]) {
    const url = `https://${host}/openfx/jobs/4512345008`;
    deepEqual(parseGreenhousePostingUrl(`${url}/?gh_src=fixture#details`), { board: "openfx", externalId: "4512345008", url });
  }
  equal(parseGreenhousePostingUrl(null, true), null);
});
