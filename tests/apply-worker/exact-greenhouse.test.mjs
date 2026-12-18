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
  deepEqual(parseGreenhousePostingUrl(openfxAlias, true), { board: "openfx", externalId: "4512345008", region: null, url: null });
  for (const host of ["boards.greenhouse.io", "job-boards.greenhouse.io"]) {
    const url = `https://${host}/openfx/jobs/4512345008`;
    deepEqual(parseGreenhousePostingUrl(`${url}/?gh_src=fixture#details`), { board: "openfx", externalId: "4512345008", region: "us", url });
  }
  equal(parseGreenhousePostingUrl(null, true), null);
});

const eu = "https://job-boards.eu.greenhouse.io/valtech/jobs/5036466101";
const alias = "https://my.greenhouse.io/jobs/valtech/5036466101?from_recommendation=true";
const euJob = { id: 5036466101, title: "Frontend Developer", company_name: "Valtech", location: { name: "Bengaluru" },
  content: "<p>TypeScript required.</p>", absolute_url: `${eu}?gh_src=fixture`, first_published: "2026-11-18T02:16:43-05:00" };

test("Valtech's direct EU posting and region-neutral recommendation resolve to one canonical job", async () => {
  const load = await importer(), requests = [];
  const get = async (url, options) => { requests.push([url, options.maxRedirects]); return Response.json(euJob); };
  const direct = await load(`${eu}/?utm_source=test#details`, get);
  deepEqual(await load(alias, get), direct);
  equal(direct.job.jobUrl, eu); equal(direct.job.title, "Frontend Developer"); equal(direct.job.company, "Valtech");
  equal(direct.job.location, "Bengaluru"); equal(direct.job.postedAt, "2026-11-18T07:16:43.000Z");
  deepEqual(requests, Array(2).fill(["https://boards-api.greenhouse.io/v1/boards/valtech/jobs/5036466101", 0]));
});

test("direct links cannot silently change regions, and dashboard responses never attest a posting", async () => {
  const load = await importer(), us = eu.replace("job-boards.eu.", "job-boards.");
  for (const [input, returned] of [[eu, us], [us, eu], [alias, alias], [eu, eu.replace("valtech", "other")], [alias, eu.replace("5036466101", "42")]]) {
    await rejects(load(input, async () => Response.json({ ...euJob, absolute_url: returned })), { status: 502 });
  }
  await rejects(load(eu, async () => new Response(null, { status: 410 })), /closed|unavailable/i);
  for (const input of [eu.replace("https:", "http:"), eu.replace(".io/", ".io.example.com/"), eu.replace("valtech/", "other/../valtech/"), eu.replace(".io/", ".io:8443/"), `${eu}/apply`, eu.replace("job-boards.eu.greenhouse.io", "localhost")]) {
    let calls = 0; await rejects(load(input, async () => { calls++; return Response.json(euJob); }), { status: 400 }); equal(calls, 0);
  }
});

test("configured EU feed rows use regional storage IDs and are not US automation board registrations", async () => {
  const { fetchGreenhouseListings } = await import("../../supabase/functions/jobs-fetch/sources.ts");
  const feed = async jobs => fetchGreenhouseListings("valtech", async url => Response.json(url.endsWith("/jobs") ? { jobs } : { name: "Valtech" }));
  const one = await feed([euJob]);
  equal(one.canRegisterApplyBoard, false); equal(one.jobs[0].externalId, "eu:valtech:5036466101"); equal(one.jobs[0].absolute_url, eu);
  const both = await feed([euJob, { ...euJob, absolute_url: eu.replace("job-boards.eu.", "boards.") }]);
  deepEqual(both.jobs.map(job => job.externalId), ["eu:valtech:5036466101", "5036466101"]); equal(both.canRegisterApplyBoard, true);
  await rejects(feed([{ ...euJob, absolute_url: eu.replace("/valtech/", "/other/") }]), /no usable postings/);
});

const euOffices = [
  { id: 4022151101, name: "Ahmedabad", location: null, parent_id: 4021939101, child_ids: [] },
  { id: 4021940101, name: "Bengaluru", location: null, parent_id: 4021939101, child_ids: [] },
  { id: 4021997101, name: "Gurgaon", location: null, parent_id: 4021939101, child_ids: [] },
  { id: 4021941101, name: "Pune", location: null, parent_id: 4021939101, child_ids: [] },
];
const indiaOffice = { id: 4021939101, name: "India", location: null, parent_id: 4021933101,
  child_ids: euOffices.map(office => office.id) };

test("resolves a country only through an exact office match and its attested parent", async () => {
  const load = await importer(), requests = [];
  const get = async url => {
    requests.push(url);
    if (url.endsWith("/jobs/5036466101")) return Response.json({ ...euJob, offices: euOffices });
    if (url.endsWith("/offices/4021939101")) return Response.json(indiaOffice);
    throw new Error(`unexpected ${url}`);
  };
  const { job } = await load(eu, get);
  equal(job.country, "IN");
  deepEqual(requests, ["https://boards-api.greenhouse.io/v1/boards/valtech/jobs/5036466101",
    "https://boards-api.greenhouse.io/v1/boards/valtech/offices/4021939101"]);
});

test("leaves country unknown when the office match is absent, ambiguous or unlinked", async () => {
  const load = await importer();
  const cases = [
    { offices: [], read: 0 },
    { offices: [euOffices[1], { ...euOffices[1], id: 4021940102 }], read: 0 },
    { offices: [euOffices[1]], parent: { ...indiaOffice, child_ids: [999] }, read: 1 },
    { offices: [euOffices[1]], parent: { ...indiaOffice, name: "APAC", parent_id: null }, read: 1 },
    { offices: [euOffices[1]], parent: { ...indiaOffice, name: "Georgia", parent_id: null }, read: 1 },
  ];
  for (const item of cases) {
    let reads = 0;
    const get = async url => {
      if (url.endsWith("/jobs/5036466101")) return Response.json({ ...euJob, offices: item.offices });
      reads += 1;
      if (item.parent && url.endsWith("/offices/4021939101")) return Response.json(item.parent);
      throw new Error(`unexpected ${url}`);
    };
    const { job } = await load(eu, get);
    equal(job.country, undefined);
    equal(reads, item.read);
  }
});

test("uses an explicit provider country before office enrichment", async () => {
  const load = await importer(), requests = [];
  const get = async url => { requests.push(url); return Response.json({ ...euJob, country: "India", offices: euOffices }); };
  const { job } = await load(eu, get);
  equal(job.country, "IN");
  equal(requests.length, 1);
});

test("accepts a country directly attested by the matched office", async () => {
  const load = await importer();
  const office = { id: 4021940101, name: "Bengaluru", location: { name: "India" }, parent_id: null, child_ids: [] };
  const { job } = await load(eu, async () => Response.json({ ...euJob, offices: [office] }));
  equal(job.country, "IN");
});

test("ambiguous country names require an explicit provider country field", async () => {
  const { greenhouseCountry } = await import("../../supabase/functions/_shared/greenhouseCountry.ts");
  equal(greenhouseCountry("India"), "IN");
  equal(greenhouseCountry("IN"), "IN");
  equal(greenhouseCountry("Georgia"), null);
  equal(greenhouseCountry("Georgia", true), "GE");
  equal(greenhouseCountry("Bengaluru"), null);
});
