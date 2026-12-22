import { test, expect, signIn } from "./fixtures";
import type { Locator, Page } from "@playwright/test";
import type { FixtureBackend } from "./backend";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { startApplyAgentServer } from "../scripts/apply-agent-server.js";
import { FIXTURE_ORIGIN } from "../scripts/virtual-tester-lib.js";

/* Strict synthetic UI contract coverage only. No real employer, agent, login,
   Supabase migration, RLS proof or live application is involved. */
const USER_A = "00000000-0000-4000-8000-000000000001", USER_B = "00000000-0000-4000-8000-000000000002";
const AGENT_A = "10000000-0000-4000-8000-000000000001", AGENT_B = "10000000-0000-4000-8000-000000000002";
const RUN_A = "20000000-0000-4000-8000-000000000001", RUN_B = "20000000-0000-4000-8000-000000000002";
const TASK_A = "30000000-0000-4000-8000-000000000001", TASK_A2 = "30000000-0000-4000-8000-000000000003", TASK_B = "30000000-0000-4000-8000-000000000002";
const QUESTION_A = "40000000-0000-4000-8000-000000000001";
const defaults = { enabled: true, autoSubmit: false, threshold: 60, dailyCap: 10, weeklyCap: 50, employerDailyCap: 2, timeZone: "UTC", roles: ["TypeScript Engineer"], locations: ["Remote"], countries: ["US"], excludeCompanies: [], requireWorkAuthorization: false, allowSponsorship: true, maxAgeDays: 14, aiConsent: false };
function seedAgent(backend: FixtureBackend, userId = USER_A, label = "Alpha", online = true) {
  const now = new Date().toISOString(), binding_id = userId === USER_A ? AGENT_A : AGENT_B;
  backend.agentBindings.push({ user_id: userId, binding_id, label: `Synthetic ${label} laptop`, created_at: now, last_used_at: null, revoked_at: null });
  backend.pipelineAgents.push({ user_id: userId, binding_id, label: `Synthetic ${label} laptop`, engine_version: online ? "paired-worker/1.0.0" : null, capabilities: online ? ["leased-tasks", "verified-answer-bank", "job-bound-receipts", "human-signin", "session-check"] : [], status: online ? "ready" : null, profile_metadata: {}, heartbeat_at: online ? now : null, revoked_at: null, last_used_at: null });
  return binding_id;
}
function seedSetup(backend: FixtureBackend, userId = USER_A, label = "Alpha", online = true) {
  const now = new Date().toISOString(), binding_id = seedAgent(backend, userId, label, online);
  backend.pipelineProfiles.set(userId, { revision: 1, answers_revision: 1, facts: { name: { value: `Synthetic ${label} User`, source: "user", confirmedAt: now }, email: { value: `${label.toLowerCase()}@example.invalid`, source: "user", confirmedAt: now }, skills: { value: ["typescript", "react"], source: "user", confirmedAt: now } }, resume_text: `Synthetic ${label} resume\nVerified TypeScript/React experience. User-approved fixture resume.`, resume_approved: true, confirmed_at: now, updated_at: now });
  backend.pipelineSettings.set(userId, { revision: 1, data: structuredClone(defaults), updated_at: now });
  return binding_id;
}
function seed(backend: FixtureBackend, userId = USER_A, label = "Alpha", online = true) {
  const now = new Date().toISOString(), binding_id = seedSetup(backend, userId, label, online), runId = userId === USER_A ? RUN_A : RUN_B;
  backend.pipelineRuns.push({ user_id: userId, id: runId, binding_id, mode: "review", status: "queued", profile_revision: 1, settings_revision: 1, answers_revision: 1, candidate_count: 2, task_count: 2, created_at: now, started_at: null, finished_at: null });
  for (const id of userId === USER_A ? [TASK_A, TASK_A2] : [TASK_B]) backend.pipelineTasks.push({ user_id: userId, id, run_id: runId, target_binding_id: binding_id, job: { jobUrl: `https://employer.example.com/job/${id}`, title: `Synthetic ${label} TypeScript role`, company: "Synthetic Company", description: "Synthetic fixture job", skills: ["typescript"], location: "Remote", country: "US", postedAt: now, portal: "employer.example.com" }, status: userId === USER_A ? "waiting_answer" : "queued", lease_version: 0, lease_until: null, profile_revision: 1, settings_revision: 1, answers_revision: 1, score: 100, reason: "no confirmed answer" });
}
function seedQuestion(backend: FixtureBackend, unknown = false) {
  const now = new Date().toISOString();
  backend.pipelineQuestions.push({ user_id: USER_A, id: QUESTION_A, question_key: "synthetic-same-context", meaning: unknown ? "unknown:why this team" : "noticePeriod", question_text: unknown ? "Why do you want this particular role?" : "What is your notice period?", control_type: unknown ? "textarea" : "select", options: unknown ? [] : ["Immediately", "30 days"], context: { employer: "Synthetic Company", portal: "employer.example.com", application: "https://employer.example.com/job/fixture" }, scope: unknown ? "application" : "employer", scope_key: unknown ? "https://employer.example.com/job/fixture" : "Synthetic Company", currency: null, reason: "No verified factual answer", profile_revision: 1, status: "pending", answer_id: null, task_ids: [TASK_A, TASK_A2], created_at: now, updated_at: now });
}
async function openPipeline(page: Page, bindingId = AGENT_A) {
  if (new URL(page.url()).hash !== "#/jobs") await page.goto("#/jobs");
  const panel = page.getByRole("region", { name: "Application pipeline", exact: true });
  await panel.getByRole("button", { name: "Open pipeline controls", exact: true }).click();
  await expect(panel.getByRole("region", { name: "Setup checklist" })).toBeVisible();
  const agent = panel.getByLabel("Pipeline agent", { exact: true });
  await expect(agent).toHaveValue("");
  await agent.selectOption(bindingId);
  await expect(agent).toHaveValue(bindingId);
  await expect(panel.getByRole("button", { name: "Reload pipeline", exact: true })).toBeEnabled();
  return panel;
}
function calls(backend: FixtureBackend, action: string) { return backend.calls.filter(call => call.path === "/rest/v1/rpc/my_apply_pipeline_action" && (call.body as { p_action?: string })?.p_action === action); }

 test("fresh paired user saves a reviewed resume and preferences without starting a run @integration @simulated", async ({ page, backend }, testInfo) => {
  const capture = async (section: Locator, name: string) => {
    const path = testInfo.outputPath(`${name}-${testInfo.project.name}.png`);
    await section.screenshot({ path, animations: "disabled", scale: "css" });
    await testInfo.attach(name, { path, contentType: "image/png" });
  };
  backend.persona = "addon"; seedAgent(backend);
  await signIn(page); const panel = await openPipeline(page);
  const run = panel.getByRole("button", { name: "Run my pipeline", exact: true });
  await expect(run).toBeDisabled();
  const resume = "Synthetic Reader\nreader@example.invalid\n  Synthetic TypeScript experience.\n";
  await panel.getByLabel(/Choose a resume file/).setInputFiles({ name: "synthetic-resume.txt", mimeType: "text/plain", buffer: Buffer.from(resume) });
  await expect(panel.getByLabel("Exact resume text", { exact: true })).toHaveValue(resume);
  await expect(panel.getByLabel("Full name", { exact: true })).toHaveValue("Synthetic Reader");
  await expect(panel.getByLabel("Email", { exact: true })).toHaveValue("reader@example.invalid");
  const approve = panel.getByLabel("I approve this exact resume for applications. No AI rewriting is authorized.", { exact: true });
  const attest = panel.getByLabel("I checked every populated fact and its scope/expiry; these are my factual answers.", { exact: true });
  const confirm = panel.getByRole("button", { name: "Confirm my profile", exact: true });
  await expect(approve).not.toBeChecked(); await expect(attest).not.toBeChecked();
  const skills = panel.getByLabel(/Verified skills/);
  await expect(skills).toHaveValue(""); await skills.fill("TypeScript");
  const availability = panel.locator("summary").filter({ hasText: "Availability and pay" });
  const notice = panel.getByLabel("Notice period / availability", { exact: true });
  await expect(notice).toBeHidden();
  await capture(panel.getByRole("heading", { name: "Review your basics", exact: true }).locator(".."), "profile-basics");
  await availability.click(); await notice.fill("30 days"); await availability.click();

  await approve.check(); await expect(confirm).toBeDisabled(); await attest.check(); await confirm.click();
  const expiry = panel.getByLabel("Notice period / availability valid until", { exact: true });
  await expect(expiry).toBeVisible(); await expect(expiry).toBeFocused();
  await expect(expiry).toHaveAccessibleDescription(/future expiry/i);
  await capture(availability.locator(".."), "availability-expiry-error");
  expect(calls(backend, "profile.confirm")).toHaveLength(0);
  await expiry.fill("2099-01-01");
  await expect(approve).not.toBeChecked(); await expect(attest).not.toBeChecked();
  await approve.check(); await attest.check(); await confirm.click();
  await expect(panel.getByText(/Profile saved · Resume approved/)).toBeVisible();
  await expect(panel.getByRole("button", { name: "Edit profile", exact: true })).toBeVisible();
  await expect(run).toBeDisabled();
  expect(backend.pipelineProfiles.get(USER_A)).toMatchObject({ revision: 1, resume_text: resume, resume_approved: true,
    facts: { name: { value: "Synthetic Reader" }, email: { value: "reader@example.invalid" }, skills: { value: ["TypeScript"] }, noticePeriod: { value: "30 days", validUntil: "2099-01-01T23:59:59.000Z" } } });

  const enable = panel.getByLabel("Enable the application pipeline for my account", { exact: true });
  await expect(enable).not.toBeChecked(); await enable.check();
  await expect(panel.getByRole("radio", { name: "Review matches myself", exact: true })).toBeChecked();
  await panel.getByLabel("Pipeline target roles", { exact: true }).fill("TypeScript Engineer");
  await panel.getByLabel("Pipeline locations", { exact: true }).fill("Remote");
  await expect(run).toBeDisabled();
  expect(calls(backend, "settings.put")).toHaveLength(0);
  await panel.getByRole("button", { name: "Save pipeline preferences", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Edit preferences", exact: true })).toBeVisible();
  await expect(run).toBeEnabled(); // Ready is not a run request.
  expect(backend.pipelineSettings.get(USER_A)).toMatchObject({ revision: 2, data: { enabled: true, autoSubmit: false, aiConsent: false, roles: ["TypeScript Engineer"], locations: ["Remote"] } });
  expect(backend.writes.filter(write => write.startsWith("pipeline:"))).toEqual(["pipeline:profile.confirm", "pipeline:settings.put"]);
  expect(calls(backend, "run.request")).toEqual([]);
  expect(backend.pipelineRuns).toHaveLength(0); expect(backend.pipelineTasks).toHaveLength(0);
 });

test("verified shortlist selects one posting and saves manual links without queueing @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon"; seed(backend);
  const selected = "https://job-boards.greenhouse.io/fixture/jobs/42";
  const manual = "https://www.linkedin.com/jobs/view/1234567890";
  const job = { jobUrl: selected, title: "First confirmed match", company: "Synthetic Employer", description: "TypeScript required.", skills: ["typescript"], location: "Remote", source: "greenhouse" };
  const fixture = { id: "1", job, state: "shortlist", score: 100, reason: null, matched: [["typescript"]], missing: [] };
  const now = new Date().toISOString();
  const items = [fixture,
    { ...fixture, id: "2", score: 80, job: { ...job, title: "Second confirmed match", jobUrl: "https://jobs.lever.co/synthetic/fixture", source: "lever" } },
    { ...fixture, id: "3", state: "needs_review", reason: "posting_age_unknown_or_stale", job: { ...job, title: "Unknown date role" } },
    { ...fixture, id: "4", state: "rejected", reason: "role_filter", job: { ...job, title: "Out-of-scope role" } }
  ];
  const calls: string[] = [];
  let saved: { id: string; portal: string; jobUrl: string; savedAt: string } | null = null;
  await page.route("**/rest/v1/rpc/job_feed_status", route => route.fulfill({ json: [{ source: "greenhouse", state: "healthy", attemptedAt: now, succeededAt: now }] }));
  await page.route("**/functions/v1/import-job", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    expect(route.request().postDataJSON()).toEqual({ url: selected, mode: "exact-greenhouse" });
    calls.push("import");
    await route.fulfill({ json: { ok: true, posting: { id: "50000000-0000-4000-8000-000000000001", version: 1 } } });
  });
  await page.route("**/rest/v1/rpc/my_apply_pipeline_action", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    const { p_action: action, p_args: args } = route.request().postDataJSON();
    calls.push(action);
    if (action === "feed.shortlist") return route.fulfill({ json: { state: "ready", scanned: 4, hasMore: false, profileRevision: 1, settingsRevision: 1, items } });
    if (action === "feed.review.list") return route.fulfill({ json: { items: saved ? [saved] : [] } });
    if (action === "feed.review.save") {
      expect(args).toEqual({ url: `${manual}?trk=fixture` });
      saved = { id: "60000000-0000-4000-8000-000000000001", portal: "linkedin", jobUrl: manual, savedAt: now };
      return route.fulfill({ json: { item: saved } });
    }
    if (action === "exact.preview") return route.fulfill({ json: { ...fixture, id: args.postingId, version: 1, bindingId: AGENT_A,
      profileRevision: 1, settingsRevision: 1, answersRevision: 1, autoAllowed: false, needsExactSwitch: true } });
    return route.fallback();
  });
  await signIn(page);
  await page.goto("#/jobs");
  const shortlist = page.getByRole("region", { name: "Verified shortlist", exact: true });
  const ranked = shortlist.getByRole("region", { name: "Shortlist", exact: true });
  await expect(ranked.getByRole("heading", { name: /confirmed match/ })).toHaveText(["First confirmed match", "Second confirmed match"]);
  const first = ranked.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "First confirmed match", exact: true }) });
  const second = ranked.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Second confirmed match", exact: true }) });
  await expect(first.getByLabel("Posting capabilities")).toContainText(/Exact preview.*Manual review.*Auto-submit requires separate permission/i);
  await expect(second.getByLabel("Posting capabilities")).toContainText(/View original.*No exact approval or submission/i);
  await expect(second.getByRole("button", { name: "Review this posting" })).toHaveCount(0);
  await expect(ranked.getByText("Matched: typescript").first()).toBeVisible();
  await expect(shortlist.getByText("Unknown date role", { exact: true })).toBeVisible();
  await expect(shortlist.getByText("Out-of-scope role", { exact: true })).toBeHidden();
  await shortlist.getByText("Rejected (1)", { exact: true }).click();
  const rejected = shortlist.getByRole("listitem").filter({ has: page.getByRole("heading", { name: "Out-of-scope role", exact: true }) });
  await expect(rejected.getByLabel("Posting capabilities")).toContainText(/View original.*Not eligible for approval/i);
  await expect(rejected.getByRole("button", { name: "Review this posting" })).toHaveCount(0);
  await expect(shortlist.getByText("Out-of-scope role", { exact: true })).toBeVisible();
  await expect(shortlist.getByText("Healthy", { exact: true })).toBeVisible();
  await ranked.getByRole("button", { name: "Review this posting", exact: true }).click();
  const panel = page.getByRole("region", { name: "Application pipeline", exact: true });
  const agent = panel.getByLabel("Pipeline agent", { exact: true });
  await expect(agent).toHaveValue("");
  await agent.selectOption(AGENT_A);
  const exact = panel.getByRole("region", { name: "Review one exact posting" });
  await expect(exact.getByLabel("Greenhouse posting URL")).toHaveValue(selected);
  expect(calls).not.toContain("import");
  await exact.getByRole("button", { name: "Preview posting" }).click();
  await expect(exact.getByRole("link", { name: job.title })).toHaveAttribute("href", selected);
  await shortlist.getByLabel("Naukri or LinkedIn posting URL").fill(`${manual}?trk=fixture`);
  await shortlist.getByRole("button", { name: "Save for review only" }).click();
  await expect(shortlist.getByText("User-provided · unverified", { exact: true })).toBeVisible();
  await expect(shortlist.getByRole("link", { name: "View LinkedIn posting", exact: true })).toHaveAttribute("href", manual);
  await page.reload();
  await expect(shortlist.getByRole("link", { name: "View LinkedIn posting", exact: true })).toHaveAttribute("href", manual);
  expect(calls.filter(action => ["run.request", "exact.switch", "exact.queue", "learning.grant"].includes(action))).toEqual([]);
  expect(calls.filter(action => action === "import")).toHaveLength(1);
});

test("exact Greenhouse preview queues only after explicit approval @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon"; seed(backend);
  const postingId = "50000000-0000-4000-8000-000000000001";
  const jobUrl = "https://boards.greenhouse.io/synthetic/jobs/42";
  const job = { jobUrl, title: "Exact TypeScript posting", company: "Synthetic Exact Company", description: "TypeScript required.", skills: ["typescript"], location: "Remote" };
  const now = new Date().toISOString();
  const approvals: unknown[] = [], imports: unknown[] = [];
  let exactOnly = false;
  await page.route("**/functions/v1/import-job", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    imports.push(route.request().postDataJSON());
    await route.fulfill({ json: { ok: true, posting: { id: postingId, version: 1 } } });
  });
  await page.route("**/rest/v1/rpc/my_apply_pipeline_action", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    const { p_action, p_args } = route.request().postDataJSON();
    if (p_action === "exact.switch") {
      expect(p_args).toEqual({ bindingId: AGENT_A, confirm: true });
      exactOnly = true;
      backend.pipelineAgents[0].exact_only = true;
      return route.fulfill({ json: { exactOnly: true } });
    }
    if (p_action === "exact.preview") {
      expect(p_args).toEqual({ postingId, bindingId: AGENT_A });
      return route.fulfill({ json: { id: postingId, version: 1, bindingId: AGENT_A, job, state: "shortlist", score: 100, reason: null,
        matched: [["typescript"]], missing: [], profileRevision: 1, settingsRevision: 1, answersRevision: 1, autoAllowed: false, needsExactSwitch: !exactOnly } });
    }
    if (p_action === "tasks.list" && approvals.length && !p_args.runId) {
      // A reused task can be older than the recent account-wide result window.
      return route.fulfill({ json: { tasks: backend.pipelineTasks.filter(t => t.user_id === USER_A && t.run_id !== RUN_B) } });
    }
    if (p_action !== "exact.queue") return route.fallback();
    approvals.push(p_args);
    const run = { id: RUN_B, binding_id: AGENT_A, scope: "exact", mode: "review", status: "queued", profile_revision: 1, settings_revision: 1,
      answers_revision: 1, candidate_count: 1, task_count: 1, created_at: now, started_at: null, finished_at: null };
    backend.pipelineRuns.unshift({ ...run, user_id: USER_A });
    backend.pipelineTasks.unshift({ user_id: USER_A, id: TASK_B, run_id: RUN_B, target_binding_id: AGENT_A, job, status: "waiting_review",
      profile_revision: 1, settings_revision: 1, answers_revision: 1, score: 100, reason: "Manual review only; nothing was submitted." });
    return route.fulfill({ json: { run } });
  });
  await signIn(page);
  const panel = await openPipeline(page);
  const exact = panel.getByRole("region", { name: "Review one exact posting" });
  await exact.getByLabel("Greenhouse posting URL").fill(jobUrl);
  await exact.getByRole("button", { name: "Preview posting" }).click();
  await expect(exact.getByRole("link", { name: job.title })).toHaveAttribute("href", jobUrl);
  await expect(exact.getByText("Matched: typescript")).toBeVisible();
  await expect(exact.getByText(`Greenhouse posting: ${jobUrl}`, { exact: true })).toBeVisible();
  await expect(exact.getByText("Posting version: 1 · Preferences: 1 · Answers: 1")).toBeVisible();
  expect(imports).toEqual([{ url: jobUrl, mode: "exact-greenhouse" }]);
  expect(approvals).toHaveLength(0);
  const switchButton = exact.getByRole("button", { name: "Switch this computer to exact postings only" });
  await expect(switchButton).toBeDisabled();
  await exact.getByLabel("Only process postings I approve individually on this computer.").check();
  await switchButton.click();
  await expect(panel.getByRole("button", { name: "Run my pipeline", exact: true })).toHaveCount(0);
  expect(approvals).toHaveLength(0);
  await expect(exact.getByRole("radio", { name: "Review only" })).toBeChecked();
  await expect(exact.getByRole("radio", { name: "Auto-submit this posting" })).toBeDisabled();
  const queue = exact.getByRole("button", { name: "Queue this posting" });
  await expect(queue).toBeDisabled();
  await exact.getByLabel("I approve this exact posting for manual review only.").check();
  await queue.click();
  await expect(panel.getByText("One exact posting is ready for manual review. Nothing was submitted.")).toBeVisible();
  expect(approvals).toEqual([{ postingId, version: 1, bindingId: AGENT_A, profileRevision: 1, settingsRevision: 1,
    answersRevision: 1, mode: "review", approvalId: expect.any(String), confirm: true }]);
  const timeline = panel.getByRole("region", { name: "Pipeline task timeline" });
  const exactRun = timeline.getByRole("listitem").filter({ has: page.getByText("Exact posting · Review only", { exact: true }) });
  await panel.getByRole("button", { name: "View approved posting in timeline" }).click();
  await expect(exactRun).toBeFocused();
  await expect(exactRun).toContainText(job.title);
  await expect(exactRun).toContainText("Ready for manual review");
  await expect(exactRun).not.toContainText("Queued · waiting for worker");
  await expect(exactRun.getByRole("link", { name: "View task job" })).toHaveAttribute("href", jobUrl);
  await page.reload(); await openPipeline(page);
  await exactRun.getByRole("button", { name: "Load posting details" }).click();
  await expect(exactRun).toContainText(job.title);
  expect(approvals).toHaveLength(1);
  expect(calls(backend, "run.request")).toHaveLength(0);
});

test.describe("Greenhouse EU manual review", () => {
  const jobUrl = "https://job-boards.eu.greenhouse.io/valtech/jobs/5036466101";
  const recommendation = "https://my.greenhouse.io/jobs/valtech/5036466101?from_recommendation=true";
  const postingId = "50000000-0000-4000-8000-000000000003", version = 3;
  const job = { jobUrl, externalId: "5036466101", source: "greenhouse", title: "Frontend Developer", company: "Valtech", description: "TypeScript required.", skills: ["typescript"], location: "Bengaluru", country: "IN", postedAt: new Date().toISOString() };
  const match = { job, state: "shortlist", score: 100, matched: [["typescript"]], missing: [], reason: null };
  const rpc = `${FIXTURE_ORIGIN}/rest/v1/rpc/my_apply_pipeline_action`;
  const openName = "Open exact job on local agent";

  function setup(backend: FixtureBackend) {
    backend.persona = "addon"; seedSetup(backend);
    backend.pipelineAgents[0].exact_only = true;
    (backend.pipelineAgents[0].capabilities as string[]).push("verified-match-learning"); // A ready P2 worker, not an EU-capable worker.
    backend.pipelineProfiles.get(USER_A)!.answers_revision = 4;
    Object.assign(backend.pipelineSettings.get(USER_A)!.data, { roles: [job.title], locations: [job.location], countries: [job.country] });
  }
  function addApprovedReview(backend: FixtureBackend) {
    const profile = backend.pipelineProfiles.get(USER_A)!, settings = backend.pipelineSettings.get(USER_A)!;
    const revisions = { profile_revision: profile.revision, settings_revision: settings.revision, answers_revision: profile.answers_revision };
    const run = { user_id: USER_A, id: RUN_A, binding_id: AGENT_A, scope: "exact", mode: "review", status: "queued", ...revisions,
      candidate_count: 1, task_count: 1, created_at: new Date().toISOString(), started_at: null, finished_at: null };
    backend.pipelineRuns.push(run);
    backend.pipelineTasks.push({ user_id: USER_A, id: TASK_A, run_id: RUN_A, target_binding_id: AGENT_A, job, ...revisions, status: "waiting_review",
      reason: "Manual review only; nothing was submitted.", score: 100, evidence: null, match_decision: { status: "eligible_review", eligible: true, score: 100,
        reason: "Confirmed match", codes: [], missingCore: [], requirements: [{ anyOf: ["typescript"], core: true, evidence: "TypeScript required." }],
        portal: "greenhouse:job-boards.eu.greenhouse.io/valtech", similarityKey: "synthetic-exact-valtech", jobUrl,
        profileRevision: profile.revision, settingsRevision: settings.revision, answersRevision: profile.answers_revision } });
    return run;
  }
  async function signedInSession(page: Page) {
    const [login] = await Promise.all([page.waitForResponse(r => r.request().method() === "POST" && r.url().startsWith(`${FIXTURE_ORIGIN}/auth/v1/token?`)), signIn(page)]);
    const { access_token } = await login.json();
    expect(typeof access_token).toBe("string");
    return `Bearer ${access_token}`;
  }
  function recordMutations(page: Page) {
    const writes: { p_action: string; p_args: Record<string, unknown> }[] = [];
    page.on("request", request => {
      if (request.method() !== "POST" || request.url() !== rpc) return;
      const body = request.postDataJSON();
      if (!/\.(?:get|list)$/.test(body.p_action) && !["feed.shortlist", "exact.preview"].includes(body.p_action)) writes.push(body);
    });
    return writes;
  }

  async function fixtureImports(page: Page, bearer: string) {
    const imports: unknown[] = [];
    await page.route(`${FIXTURE_ORIGIN}/functions/v1/import-job`, async route => {
      if (route.request().method() !== "POST" || await route.request().headerValue("authorization") !== bearer) return route.fallback();
      const body = route.request().postDataJSON(); imports.push(body);
      if (body.mode !== "exact-greenhouse" || ![jobUrl, recommendation].includes(body.url)) return route.fallback();
      return route.fulfill({ json: { ok: true, posting: { id: postingId, version } } });
    });
    return imports;
  }

  test("Valtech shortlist and recommendation preview the same exact posting; only explicit approval queues it @integration @simulated", async ({ page, backend }) => {
    setup(backend);
    const writes = recordMutations(page), bearer = await signedInSession(page);
    const imports = await fixtureImports(page, bearer), previews: unknown[] = [];
    await page.route(rpc, async route => {
      if (route.request().method() !== "POST" || await route.request().headerValue("authorization") !== bearer) return route.fallback();
      const { p_action, p_args } = route.request().postDataJSON(), settingsRevision = backend.pipelineSettings.get(USER_A)!.revision;
      if (p_action === "feed.shortlist") return route.fulfill({ json: { state: "ready", scanned: 1, hasMore: false, profileRevision: 1, settingsRevision, items: [{ id: "19", ...match }] } });
      if (p_action === "exact.preview") {
        previews.push(p_args);
        return route.fulfill({ json: { ...match, id: postingId, version, bindingId: AGENT_A, profileRevision: 1, settingsRevision, answersRevision: 4,
          reviewPolicy: "manual_only", autoAllowed: false, needsExactSwitch: false } });
      }
      if (p_action === "exact.queue" && p_args.mode === "review" && p_args.confirm === true) return route.fulfill({ json: { run: addApprovedReview(backend) } });
      return route.fallback();
    });
    await page.goto("#/jobs");
    const shortlist = page.getByRole("region", { name: "Verified shortlist", exact: true });
    const row = shortlist.getByRole("listitem").filter({ has: page.getByRole("heading", { name: job.title, exact: true }) });
    await expect(row.getByLabel("Posting capabilities")).toContainText(/Greenhouse EU.*Exact preview.*Manual review only.*No automatic submission/i);
    const original = row.getByRole("link", { name: "View original posting", exact: true });
    await expect(original).toBeVisible(); await expect(original).toHaveAttribute("href", jobUrl);
    await row.getByRole("button", { name: "Review this posting", exact: true }).click();
    const panel = page.getByRole("region", { name: "Application pipeline", exact: true });
    const agent = panel.getByLabel("Pipeline agent", { exact: true });
    await expect(agent).toHaveValue(""); await agent.selectOption(AGENT_A);
    const exact = panel.getByRole("region", { name: "Review one exact posting", exact: true });
    const url = exact.getByLabel("Greenhouse posting URL"), queue = exact.getByRole("button", { name: "Queue this posting", exact: true });
    await expect(url).toHaveValue(jobUrl);
    await panel.getByRole("button", { name: "Edit preferences", exact: true }).click();
    await panel.getByRole("radio", { name: "Auto-submit eligible matches", exact: true }).check();
    await panel.getByRole("button", { name: "Save pipeline preferences", exact: true }).click();
    await expect(panel.getByText(/Auto-submit eligible matches · Your permission/)).toBeVisible();
    expect(backend.pipelineSettings.get(USER_A)).toMatchObject({ revision: 2, data: { enabled: true, autoSubmit: true } });

    for (const [index, input] of [jobUrl, recommendation].entries()) {
      if (input === recommendation) {
        await page.getByRole("button", { name: /Add job from a link/i }).click();
        await expect(page.getByRole("heading", { name: /Add jobs from platforms/i })).toBeVisible();
        await page.getByPlaceholder(/Paste job links, one per line/).fill(input);
        await page.getByRole("button", { name: "Review this exact posting", exact: true }).click();
      }
      await expect(url).toHaveValue(input);
      expect(imports).toHaveLength(index); expect(previews).toHaveLength(index); // Selection/paste must only pre-fill the controls.
      await exact.getByRole("button", { name: "Preview posting", exact: true }).click();
      await expect(exact.getByRole("link", { name: job.title, exact: true })).toHaveAttribute("href", jobUrl);
      await expect(exact).toContainText(`Greenhouse EU posting: ${jobUrl}`);
      await expect(exact).toContainText(/Manual review only.*Auto-submit is unavailable/i);
      await expect(exact.getByRole("radio", { name: "Review only", exact: true })).toBeChecked();
      await expect(exact.getByRole("radio", { name: "Auto-submit this posting", exact: true })).toBeDisabled();
      await expect(queue).toBeDisabled();
      expect(writes.map(w => w.p_action)).toEqual(["settings.put"]);
      expect(backend.pipelineRuns).toHaveLength(0); expect(backend.pipelineTasks).toHaveLength(0);
    }
    expect(imports).toEqual([jobUrl, recommendation].map(url => ({ url, mode: "exact-greenhouse" })));
    expect(previews).toEqual([{ postingId, bindingId: AGENT_A }, { postingId, bindingId: AGENT_A }]);
    await exact.getByLabel("I approve this exact posting for manual review only.").check();
    await queue.click();
    const timeline = panel.getByRole("region", { name: "Pipeline task timeline" });
    await expect(timeline).toContainText("Exact posting · Review only");
    await expect(timeline).toContainText("Ready for manual review");
    await expect(timeline.getByRole("link", { name: "View task job" })).toHaveAttribute("href", jobUrl);
    const manual = panel.getByRole("region", { name: "Manual queue and match learning" });
    await expect(original).toBeVisible();
    await expect(manual.getByRole("link", { name: "View exact job", exact: true })).toHaveAttribute("href", jobUrl);
    await expect(manual.getByRole("button", { name: openName, disabled: false })).toHaveCount(0);
    expect(writes.map(w => w.p_action)).toEqual(["settings.put", "exact.queue"]);
    expect(writes[1].p_args).toEqual({ postingId, version, bindingId: AGENT_A, profileRevision: 1, settingsRevision: 2, answersRevision: 4,
      mode: "review", approvalId: expect.any(String), confirm: true });
    expect(backend.pipelineRuns).toMatchObject([{ scope: "exact", mode: "review", task_count: 1 }]);
    expect(backend.pipelineTasks).toMatchObject([{ id: TASK_A, status: "waiting_review", job: { jobUrl, externalId: "5036466101" }, evidence: null }]);
  });

  test("an exact preview without a consistent manual_only policy offers no approval @integration @simulated", async ({ page, backend }) => {
    setup(backend); backend.pipelineSettings.get(USER_A)!.data.autoSubmit = true;
    const writes = recordMutations(page), bearer = await signedInSession(page);
    await fixtureImports(page, bearer);
    const policies = [{ autoAllowed: false }, { reviewPolicy: "manual_only", autoAllowed: true }];
    let previews = 0;
    await page.route(rpc, async route => {
      const request = route.request();
      if (request.method() !== "POST" || request.postDataJSON().p_action !== "exact.preview" || await request.headerValue("authorization") !== bearer) return route.fallback();
      return route.fulfill({ json: { ...match, id: postingId, version, bindingId: AGENT_A, profileRevision: 1, settingsRevision: 1, answersRevision: 4,
        needsExactSwitch: false, ...policies[previews++] } });
    });
    const panel = await openPipeline(page), exact = panel.getByRole("region", { name: "Review one exact posting" });
    await exact.getByLabel("Greenhouse posting URL").fill(jobUrl);
    for (let i = 0; i < policies.length; i++) {
      await exact.getByRole("button", { name: "Preview posting", exact: true }).click();
      await expect(panel.getByRole("alert")).toContainText(/review.only verification is unavailable/i);
      expect(previews).toBe(i + 1);
      await expect(exact.getByRole("button", { name: "Queue this posting", exact: true })).toHaveCount(0);
    }
    expect(writes).toEqual([]); expect(backend.pipelineRuns).toEqual([]); expect(backend.pipelineTasks).toEqual([]);
  });

  test("an older or offline PC keeps the exact link; only the ready capable PC can request one manual open @integration @simulated", async ({ page, backend }) => {
    setup(backend); backend.pipelineSettings.get(USER_A)!.data.autoSubmit = true; addApprovedReview(backend);
    const pc = backend.pipelineAgents[0], capability = "greenhouse-eu-manual-open";
    const capable = [...(pc.capabilities as string[]), capability];
    // A different capable binding on the same account must not authorize the selected older PC.
    backend.agentBindings.push({ ...backend.agentBindings[0], binding_id: AGENT_B, label: "Other capable PC" });
    backend.pipelineAgents.push({ ...pc, binding_id: AGENT_B, label: "Other capable PC", capabilities: capable });
    const writes = recordMutations(page), bearer = await signedInSession(page);
    await page.route(rpc, async route => {
      if (route.request().method() !== "POST" || await route.request().headerValue("authorization") !== bearer) return route.fallback();
      const { p_action, p_args } = route.request().postDataJSON();
      if (p_action !== "commands.request" || p_args.type !== "open_manual" || p_args.bindingId !== AGENT_A || p_args.args?.taskId !== TASK_A) return route.fallback();
      const command = { user_id: USER_A, id: "70000000-0000-4000-8000-000000000001", binding_id: p_args.bindingId, type: p_args.type,
        args: p_args.args, status: "queued", reason: null, created_at: new Date().toISOString() };
      backend.pipelineCommands.push(command); return route.fulfill({ json: { command } });
    });
    const panel = await openPipeline(page);
    const manual = panel.getByRole("region", { name: "Manual queue and match learning" });
    const card = manual.getByRole("article", { name: `Match learning: ${job.title}` });
    const link = card.getByRole("link", { name: "View exact job", exact: true });
    const open = card.getByRole("button", { name: openName, exact: true, disabled: false });
    const reload = panel.getByRole("button", { name: "Reload pipeline", exact: true });
    const fallback = async () => {
      await expect(reload).toBeEnabled(); // Not merely disabled while the new snapshot is loading.
      await expect(link).toBeVisible(); await expect(link).toHaveAttribute("href", jobUrl);
      await expect(open).toHaveCount(0);
      expect(writes).toEqual([]);
    };
    await expect(panel.getByRole("status").filter({ hasText: "Online · ready" })).toBeVisible();
    await fallback();
    Object.assign(pc, { capabilities: capable, status: "offline" }); await reload.click();
    await expect(panel.getByRole("status").filter({ hasText: "Offline · waiting for local worker" })).toBeVisible();
    await fallback();
    Object.assign(pc, { status: "ready", exact_only: false, heartbeat_at: new Date().toISOString() }); await reload.click();
    await expect(panel.getByRole("button", { name: "Run my pipeline", exact: true })).toBeEnabled();
    await fallback();
    pc.exact_only = true; await reload.click();
    await expect(open).toBeEnabled(); await open.click();
    await expect(panel.getByRole("status").filter({ hasText: "Manual link handoff requested. No application was sent and no receipt was recorded." })).toBeVisible();
    const timeline = panel.getByRole("region", { name: "Pipeline task timeline" });
    await expect(timeline).toContainText("Ready for manual review");
    await expect(timeline.getByText(/confirmation observed|confirmation recorded/i)).toHaveCount(0);
    await expect(manual.getByRole("button", { name: /Grant scoped autonomy|Report manual application/, disabled: false })).toHaveCount(0);

    // The PC stays ready and capable; an answer-bank revision alone invalidates its old approval.
    backend.pipelineProfiles.get(USER_A)!.answers_revision = 5; await reload.click();
    await expect(panel.getByRole("heading", { name: "Verified answer bank · revision 5", exact: true })).toBeVisible();
    await expect(link).toHaveAttribute("href", jobUrl); await expect(open).toHaveCount(0);
    expect(writes).toEqual([{ p_action: "commands.request", p_args: { bindingId: AGENT_A, type: "open_manual", args: { taskId: TASK_A } } }]);
    expect(backend.pipelineCommands).toHaveLength(1); expect(backend.applyResults).toEqual([]);
    expect(backend.pipelineRuns).toMatchObject([{ scope: "exact", mode: "review", task_count: 1 }]);
    expect(backend.pipelineTasks).toMatchObject([{ id: TASK_A, status: "waiting_review", evidence: null }]);
  });
});

test("exact task timeline distinguishes an offline computer, observed evidence and uncertain attempts @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon"; seed(backend, USER_A, "Alpha", false);
  const run = backend.pipelineRuns[0], task = backend.pipelineTasks[0], at = new Date().toISOString();
  backend.pipelineTasks.length = 0; backend.pipelineRuns.length = 0;
  const cases = [
    ["in_progress", "Waiting for computer"], ["submitted", "Submitted · confirmation observed"],
    ["unverified", "Unverified · do not retry blindly"], ["waiting_review", "Approval needs refreshing"],
    ["manual_applied", "Self-reported · no confirmation observed"], ["waiting_login", "Waiting for sign-in"], ["waiting_answer", "Waiting for your answer"],
  ] as const;
  for (const [index, [status]] of cases.entries()) {
    const id = String(index + 10).padStart(12, "0"), runId = `20000000-0000-4000-8000-${id}`, jobUrl = `https://boards.greenhouse.io/synthetic/jobs/${index + 10}`;
    backend.pipelineRuns.push({ ...run, id: runId, mode: "auto", scope: "exact", task_count: 1, candidate_count: 1,
      status: status === "unverified" || status === "in_progress" ? "running" : ["submitted", "manual_applied"].includes(status) ? "completed" : "queued" });
    backend.pipelineTasks.push({ ...task, id: `30000000-0000-4000-8000-${id}`, run_id: runId, status, updated_at: at,
      job: { ...(task.job as object), jobUrl, title: `Exact task ${index + 10}` }, reason: status === "manual_applied" ? "user_self_report_not_observed" : status === "waiting_review" ? "exact_approval_stale" : null,
      evidence: status === "submitted" ? { kind: "confirmation_page", text: "Your application was received.", url: `${jobUrl}/thanks` } : null });
  }
  await signIn(page); const panel = await openPipeline(page);
  const timeline = panel.getByRole("region", { name: "Pipeline task timeline" });
  for (const [index, [, label]] of cases.entries()) {
    const row = timeline.getByText(`Exact task ${index + 10}`, { exact: true }).locator("..");
    await expect(row).toContainText(label);
    await expect(row.getByRole("link", { name: "View task job" })).toHaveAttribute("href", `https://boards.greenhouse.io/synthetic/jobs/${index + 10}`);
  }
  const uncertainRun = timeline.getByRole("listitem").filter({ has: page.getByText("Exact task 12", { exact: true }) }).filter({ has: page.getByText("Exact posting · Auto-submit opted in", { exact: true }) });
  await expect(uncertainRun.getByRole("button", { name: "Cancel pipeline run" })).toHaveCount(0);
  await expect(timeline.locator("time")).toHaveCount(1);
  await expect(timeline.locator("time")).toHaveAttribute("datetime", at);
  await expect(timeline.getByText(/Check the portal’s application history/)).toBeVisible();
  for (const action of ["exact.queue", "run.request", "commands.request"]) expect(calls(backend, action)).toHaveLength(0);
});

test("a revoked computer needs a new pairing, but restarting an offline binding does not @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon";
  seed(backend, USER_A, "Old", false);
  backend.agentBindings[0].revoked_at = new Date().toISOString();
  backend.pipelineAgents[0].revoked_at = backend.agentBindings[0].revoked_at;
  await signIn(page);
  await page.goto("#/jobs");
  const pipeline = page.getByRole("region", { name: "Application pipeline", exact: true });
  await pipeline.getByRole("button", { name: "Open pipeline controls", exact: true }).click();
  await expect(pipeline.getByText("Previous computer pairing revoked", { exact: true })).toBeVisible();
  const run = pipeline.getByRole("button", { name: "Run my pipeline", exact: true });
  await expect(run).toBeDisabled();
  await pipeline.getByRole("button", { name: "Pair this computer again", exact: true }).click();
  const pairing = page.getByRole("region", { name: "Personal agent", exact: true });
  await expect(pairing).toBeFocused();
  await expect(pairing.getByText("npm run apply:companion -- --repair", { exact: true })).toBeVisible();

  // Simulate a successful local exchange; the old binding stays revoked.
  backend.agentBindings.push({ ...backend.agentBindings[0], binding_id: AGENT_B, label: "New computer", revoked_at: null });
  backend.pipelineAgents.push({ ...backend.pipelineAgents[0], binding_id: AGENT_B, label: "New computer", revoked_at: null });
  await pairing.getByRole("button", { name: "Refresh agents", exact: true }).click();
  const select = pipeline.getByLabel("Pipeline agent", { exact: true });
  await expect(select.locator("option").filter({ hasText: "Old" })).toHaveCount(0);
  await select.selectOption(AGENT_B);
  await expect(pipeline.getByText(/Start the companion on that computer without creating a new pairing code/)).toBeVisible();
  await expect(run).toBeEnabled();
  expect(backend.pairingCodes).toHaveLength(0);
  expect(calls(backend, "run.request")).toHaveLength(0);
});

test.describe(() => {
  // Keep each project's viewport, touch settings and network safeguards; only this setup flow needs a Windows UA.
  test.use({ userAgent: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36" });
  test("browser approval pairs the companion without copying a code or starting a run", async ({ page, backend }) => {
    backend.persona = "addon";
    const id = "3e3718ea-c2c9-4717-801a-70bc0aefdb64";
    backend.companionSetups.set(id, { label: "Setup Fixture PC", owner: null, paired: false });
    await signIn(page);
    await page.goto(`#/jobs?companionSetup=${id}`);
    const approve = page.getByRole("button", { name: "Connect and start companion" });
    await expect(page.getByText(/Setup Fixture PC/)).toBeVisible();
    await expect(approve).toBeDisabled();
    expect(backend.writes).not.toContain("setup.approve");
    await page.getByLabel("The code matches the Windows setup window.").check();
    await approve.click();
    await expect(page.getByText(/Approved. Waiting for the companion/)).toBeVisible();
    expect(backend.companionSetups.get(id)?.owner).toBe(backend.userId);
    backend.companionSetups.get(id)!.paired = true;
    await expect(page.getByText(/Checking for the worker’s first heartbeat/)).toBeVisible({ timeout: 12_000 });
    expect(backend.writes).not.toContain("pair.create");
    expect(backend.pipelineRuns).toHaveLength(0);
    expect(backend.pipelineTasks).toHaveLength(0);
  });
});

test("detects a real local companion without changing account pairing @integration @simulated", async ({ page, backend, baseURL }) => {
  backend.persona = "addon";
  const dataRoot = await mkdtemp(path.join(os.tmpdir(), "iq-browser-companion-"));
  try {
    const companion = await startApplyAgentServer({ dataRoot, ports: [43110, 43111, 43112, 43113, 43114, 43115], origins: [new URL(baseURL!).origin] });
    try {
      // Forward only this test's health request. The browser proxy stays deny-by-default.
      const healthURL = `http://127.0.0.1:${companion.port}/health`;
      await page.route(/^http:\/\/127\.0\.0\.1:4311[0-5]\/health$/, async route => {
        if (route.request().url() !== healthURL || route.request().method() !== "GET") return route.abort("addressunreachable");
        const response = await fetch(healthURL, { headers: { Origin: new URL(baseURL!).origin }, redirect: "error" });
        await route.fulfill({ status: response.status, contentType: response.headers.get("Content-Type") ?? undefined,
          headers: { "access-control-allow-origin": response.headers.get("Access-Control-Allow-Origin") ?? "" }, body: await response.text() });
      });
      await signIn(page);
      await page.goto("#/jobs");
      const agent = page.getByRole("region", { name: "Personal agent", exact: true });
      const check = agent.getByRole("button", { name: "Check this computer", exact: true });
      await check.click();
      await expect(agent.getByRole("status")).toContainText("Local companion detected");
      await companion.close();
      await page.route(healthURL, route => route.abort("addressunreachable"));
      await check.click();
      await expect(agent.getByRole("status")).toContainText("Your cloud pairing has not changed");
      expect(backend.pairingCodes).toHaveLength(0);
      expect(calls(backend, "run.request")).toHaveLength(0);
    } finally { await companion.close(); }
  } finally { await rm(dataRoot, { recursive: true, force: true }); }
});

 test("paired own run queues offline without checkout or Telegram @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon"; seed(backend, USER_A, "Alpha", false); seed(backend, USER_B, "Beta");
  await signIn(page); const panel = await openPipeline(page);
  await panel.getByText("Computer and sign-in tools", { exact: true }).click();
  await expect(panel.getByText(/Worker version: not reported/)).toBeVisible();
  await expect(panel.getByLabel("Pipeline agent", { exact: true }).locator("option").filter({ hasText: "Beta" })).toHaveCount(0);
  await panel.getByRole("button", { name: "Run my pipeline", exact: true }).click();
  await expect(panel.getByText(/Its worker is offline, paused or incompatible; nothing has been submitted/)).toBeVisible();
  expect(calls(backend, "run.request").map(call => call.body)).toEqual([{ p_action: "run.request", p_args: { bindingId: AGENT_A, mode: "review", limit: 10 } }]);
  expect(backend.calls.filter(call => /admin_request_run|pay-checkout|send-notify-test/.test(call.path))).toEqual([]);
  expect(backend.notifyDeliveries).toEqual([]); expect(backend.pipelineTasks.some(row => row.status === "submitted")).toBe(false);
 });

 test("same-context question is confirmed once; blocked tasks resume only after the explicit answer @integration @simulated", async ({ page, backend }) => {
  backend.persona = "platinum"; seed(backend); seedQuestion(backend);
  await signIn(page); const panel = await openPipeline(page);
  await expect(panel.getByRole("heading", { name: "What is your notice period?", exact: true })).toHaveCount(1);
  await expect(panel.getByText("2 applications waiting · Profile revision 1 · select", { exact: true })).toBeVisible();
  await expect(panel.getByLabel("Answer to What is your notice period?", { exact: true })).toHaveValue("");
  expect(backend.pipelineTasks.filter(row => row.user_id === USER_A).every(row => row.status === "waiting_answer")).toBe(true);
  await panel.getByLabel("Answer to What is your notice period?", { exact: true }).selectOption("30 days");
  await panel.getByLabel("Answer expiry for What is your notice period?", { exact: true }).fill("2099-01-01");
  await expect(panel.getByRole("button", { name: "Confirm answer once", exact: true })).toBeDisabled();
  await panel.getByLabel(/Use this answer only for the displayed employer scope/).check();
  await panel.getByLabel("I confirm this answer is factual and current.", { exact: true }).check();
  await panel.getByRole("button", { name: "Confirm answer once", exact: true }).click();
  await expect(panel.getByText(/Answer confirmed for the displayed scope/)).toBeVisible();
  await expect(panel.getByRole("heading", { name: "What is your notice period?", exact: true })).toHaveCount(0);
  expect(calls(backend, "questions.answer").map(call => call.body)).toEqual([{ p_action: "questions.answer", p_args: { questionId: QUESTION_A, answer: "30 days", scope: "employer", scopeKey: "Synthetic Company", expiresAt: "2099-01-01T23:59:59.000Z", confirm: true } }]);
  expect(backend.pipelineAnswers).toHaveLength(1); expect(backend.pipelineTasks.filter(row => row.user_id === USER_A).every(row => row.status === "queued")).toBe(true);
  // Deliberately simulate observed and uncertain worker outcomes, not magic fixture auto-success.
  backend.completeSyntheticPipelineTask(TASK_A, "submitted"); backend.completeSyntheticPipelineTask(TASK_A2, "unverified");
  await panel.getByRole("button", { name: "Reload pipeline", exact: true }).click();
  // This legacy fixture run was review-only. A status alone must not promote it.
  await expect(panel.getByText(/Unverified · confirmation unavailable · Confirmed/)).toBeVisible();
  await expect(panel.getByText(/Unverified · do not retry blindly · Confirmed/)).toBeVisible();
 });

 test("unknown answer is never guessed and profile confirmation invalidates prior answers @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon"; seed(backend); seedQuestion(backend, true);
  const now = new Date().toISOString();
  backend.pipelineAnswers.push({ user_id: USER_A, id: "50000000-0000-4000-8000-000000000001", question_key: "old", meaning: "name", question_text: "Full name", control_type: "text", options: [], context: {}, answer: "Synthetic Alpha User", scope: "global", scope_key: "", profile_revision: 1, confirmed_at: now, expires_at: null, provenance: "user", revoked_at: null, revoke_reason: null });
  await signIn(page); const panel = await openPipeline(page);
  await expect(panel.getByLabel("Answer to Why do you want this particular role?", { exact: true })).toHaveValue("");
  expect(calls(backend, "questions.answer")).toEqual([]);
  await panel.getByRole("button", { name: "Edit profile", exact: true }).click();
  await expect(panel.getByRole("button", { name: "Confirm my profile", exact: true })).toBeDisabled();
  await panel.getByLabel("I approve this exact resume for applications. No AI rewriting is authorized.", { exact: true }).check();
  await panel.getByLabel("I checked every populated fact and its scope/expiry; these are my factual answers.", { exact: true }).check();
  await panel.getByRole("button", { name: "Confirm my profile", exact: true }).click();
  await expect(panel.getByText(/Previous saved answers and pending approvals were invalidated/)).toBeVisible();
  expect(backend.pipelineProfiles.get(USER_A)?.revision).toBe(2); expect(backend.pipelineAnswers[0].revoked_at).not.toBeNull();
  expect(backend.pipelineQuestions[0].status).toBe("dismissed"); expect(calls(backend, "questions.answer")).toEqual([]);
 });

 test("expired account can cancel and revoke but cannot run; account A/B histories stay isolated @integration @simulated", async ({ page, backend }) => {
  backend.persona = "free"; seed(backend); seed(backend, USER_B, "Beta");
  const now = new Date().toISOString();
  backend.pipelineAnswers.push({ user_id: USER_A, id: "50000000-0000-4000-8000-000000000001", question_key: "old", meaning: "name", question_text: "Full name", control_type: "text", options: [], context: {}, answer: "Synthetic Alpha answer", scope: "global", scope_key: "", profile_revision: 1, confirmed_at: now, expires_at: null, provenance: "user", revoked_at: null, revoke_reason: null });
  await signIn(page); const panel = await openPipeline(page);
  await expect(panel.getByRole("button", { name: "Run my pipeline", exact: true })).toBeDisabled();
  await panel.getByRole("button", { name: "Cancel pipeline run", exact: true }).click();
  await expect(panel.getByText(/Run cancelled. Attempts/)).toBeVisible();
  await panel.getByRole("button", { name: "Revoke saved answer", exact: true }).click();
  await expect(panel.getByText(/Saved answer revoked/)).toBeVisible();
  expect(backend.pipelineRuns.find(row => row.user_id === USER_A)?.status).toBe("cancelled");
  expect(backend.pipelineRuns.find(row => row.user_id === USER_B)?.status).toBe("queued");
  expect(backend.pipelineAnswers[0].revoked_at).not.toBeNull(); expect(calls(backend, "run.request")).toEqual([]);
  await page.goto("#/settings"); await page.getByRole("button", { name: "Sign out", exact: true }).click();
  backend.userId = USER_B; backend.persona = "addon"; await signIn(page);
  const beta = await openPipeline(page, AGENT_B);
  await beta.getByRole("button", { name: "Edit profile", exact: true }).click();
  await expect(beta.getByLabel("Exact resume text", { exact: true })).toHaveValue(/Synthetic Beta resume/);
  await expect(beta.getByText("Synthetic Alpha answer", { exact: true })).toHaveCount(0);
  await expect(beta.getByLabel("Pipeline agent", { exact: true }).locator("option").filter({ hasText: "Alpha" })).toHaveCount(0);
 });

 test("signin and check commands keep selected binding and exact portal; missing RPC stays unavailable @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon"; seed(backend); await signIn(page); const panel = await openPipeline(page);
  await panel.getByText("Computer and sign-in tools", { exact: true }).click();
  await panel.getByLabel("Selected agent portal", { exact: true }).fill("employer.example.com");
  await panel.getByRole("button", { name: "Sign in on selected agent", exact: true }).click();
  await expect(panel.getByText(/Last command: retry login · queued/)).toBeVisible();
  await panel.getByRole("button", { name: "Check selected agent session", exact: true }).click();
  await expect(panel.getByText(/Last command: check session · queued/)).toBeVisible();
  expect(calls(backend, "commands.request").map(call => call.body)).toEqual([
    { p_action: "commands.request", p_args: { bindingId: AGENT_A, type: "retry_login", args: { portal: "employer.example.com" } } },
    { p_action: "commands.request", p_args: { bindingId: AGENT_A, type: "check_session", args: { portal: "employer.example.com" } } },
  ]);
  backend.pipelineUnavailable = true;
  await panel.getByRole("button", { name: "Reload pipeline", exact: true }).click();
  await expect(panel.getByRole("alert")).toContainText(/backend may not be installed/);
  await expect(panel.getByRole("button", { name: "Run my pipeline", exact: true })).toHaveCount(0);
  expect(calls(backend, "run.request")).toEqual([]);
 });

test("private manual capture for Naukri or LinkedIn stays unverified and queues only on explicit review @integration @simulated", async ({ page, backend }) => {
  backend.persona = "addon"; seedSetup(backend);
  const linkedin = "https://www.linkedin.com/jobs/view/1234567890";
  const captureId = "60000000-0000-4000-8000-000000000001", postingId = "50000000-0000-4000-8000-000000000009";
  const now = new Date().toISOString();
  const job = { jobUrl: linkedin, title: "Frontend Engineer", company: "Acme", description: "TypeScript required.", skills: ["typescript"], location: "Bengaluru", country: "IN", source: "manual_capture", externalId: "1234567890", portal: "linkedin" };
  const saved: { id: string; portal: string; jobUrl: string; title: string; company: string; location: string; country: string; description: string; postedAt: string | null; remote: boolean; version: number; savedAt: string; updatedAt: string } = {
    id: captureId, portal: "linkedin", jobUrl: linkedin, title: job.title, company: job.company, location: "Bengaluru", country: "IN", description: job.description, postedAt: null, remote: false, version: 1, savedAt: now, updatedAt: now };
  let exactOnly = false, captures = [saved], previews = 0, queued: unknown[] = [], imports = 0;
  await page.route("**/functions/v1/import-job", async route => { imports++; return route.fulfill({ json: { ok: false, manualCapture: true, error: "not fetched" }, status: 422 }); });
  await page.route("**/rest/v1/rpc/my_apply_pipeline_action", async route => {
    if (route.request().method() !== "POST") return route.fallback();
    const { p_action, p_args } = route.request().postDataJSON();
    if (p_action === "manual.list") return route.fulfill({ json: { captures } });
    if (p_action === "manual.save") {
      expect(p_args).toEqual({ url: linkedin, title: "Frontend Engineer", company: "Acme", confirm: true, location: "Bengaluru", country: "IN", description: "TypeScript required.", remote: false });
      return route.fulfill({ json: { capture: saved } });
    }
    if (p_action === "exact.switch") {
      expect(p_args).toEqual({ bindingId: AGENT_A, confirm: true }); exactOnly = true; backend.pipelineAgents[0].exact_only = true;
      return route.fulfill({ json: { exactOnly: true } });
    }
    if (p_action === "manual.preview") {
      expect(p_args).toEqual({ captureId, bindingId: AGENT_A }); previews++;
      return route.fulfill({ json: { id: postingId, version: 1, bindingId: AGENT_A, job, state: "shortlist", score: 100, reason: null, matched: [["typescript"]], missing: [],
        profileRevision: 1, settingsRevision: 1, answersRevision: 1, maxAgeDays: 14, autoAllowed: false, needsExactSwitch: !exactOnly, reviewPolicy: "manual_only", provenance: "user_provided" } });
    }
    if (p_action === "exact.queue") {
      queued.push(p_args);
      const run = { id: RUN_B, binding_id: AGENT_A, scope: "exact", mode: "review", status: "queued", profile_revision: 1, settings_revision: 1,
        answers_revision: 1, candidate_count: 1, task_count: 1, created_at: now, started_at: null, finished_at: null };
      backend.pipelineRuns.unshift({ ...run, user_id: USER_A });
      backend.pipelineTasks.unshift({ user_id: USER_A, id: TASK_B, run_id: RUN_B, target_binding_id: AGENT_A, job, status: "waiting_review",
        profile_revision: 1, settings_revision: 1, answers_revision: 1, score: 100, reason: "Manual review only; nothing was submitted." });
      return route.fulfill({ json: { run } });
    }
    return route.fallback();
  });
  await signIn(page); const panel = await openPipeline(page);
  const manual = panel.getByRole("region", { name: "Private manual capture for Naukri or LinkedIn", exact: true });
  await expect(manual.getByText("Frontend Engineer · Acme · Bengaluru", { exact: true })).toBeVisible();
  await expect(manual.getByText("User-provided · unverified").first()).toBeVisible();
  await expect(manual.getByRole("link", { name: "View original posting" })).toHaveAttribute("href", linkedin);
  await manual.getByRole("button", { name: "Preview match", exact: true }).click();
  await expect(panel.getByText(/User-provided LinkedIn capture · unverified/)).toBeVisible();
  await expect(panel.getByText(/Nothing was fetched from the portal/)).toBeVisible();
  await expect(panel.getByText(/Confirmed skill match: 100%/)).toBeVisible();
  // Before the exact-only switch there is no approval control, only the switch prompt.
  await expect(panel.getByRole("button", { name: "Queue this posting", exact: true })).toHaveCount(0);
  expect(previews).toBe(1); expect(queued).toHaveLength(0);
  await panel.getByLabel("Only process postings I approve individually on this computer.").check();
  await panel.getByRole("button", { name: "Switch this computer to exact postings only", exact: true }).click();
  await expect(panel.getByText(/This computer now accepts exact postings only/)).toBeVisible();
  await expect(panel.getByRole("radio", { name: "Auto-submit this posting", exact: true })).toBeDisabled();
  await expect(panel.getByRole("radio", { name: "Review only", exact: true })).toBeChecked();
  const queue = panel.getByRole("button", { name: "Queue this posting", exact: true });
  await expect(queue).toBeDisabled();
  await panel.getByLabel("I approve this exact posting for manual review only.").check();
  await queue.click();
  await expect(panel.getByText("One manual capture is ready for manual review. Nothing was submitted.")).toBeVisible();
  expect(queued).toEqual([{ postingId, version: 1, bindingId: AGENT_A, profileRevision: 1, settingsRevision: 1, answersRevision: 1, mode: "review", approvalId: expect.any(String), confirm: true }]);
  await expect(panel.getByRole("region", { name: "Pipeline task timeline" })).toContainText("Ready for manual review");
  expect(imports).toBe(0);
  expect(calls(backend, "run.request")).toHaveLength(0);
  expect(calls(backend, "commands.request")).toHaveLength(0);
});
