/* Explicitly disposable SQL proof; never reads Supabase credentials or modifies a live project. */
import { readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { disposableSqlTarget } from "./disposable-pipeline-sql.mjs";

const { command: sqlCommand, env } = disposableSqlTarget();
const database = `apply_pipeline_test_${Date.now()}`;
const read = file => readFileSync(fileURLToPath(new URL(`../supabase/${file}`, import.meta.url)), "utf8");
function execute(db, sql, expectedError) {
  const [command, args] = sqlCommand(db);
  const result = spawnSync(command, args, {
    input: sql, encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024, env,
  });
  if (expectedError) {
    if (result.status !== 3 || !expectedError.test(result.stderr)) throw new Error(`Expected a specific SQL rejection in ${database}: ${result.stderr}`);
    return;
  }
  if (result.status !== 0) {
    console.error(result.stderr || result.error?.message || "Disposable pipeline SQL failed");
    throw new Error(`Inspect retained disposable test database ${database}`);
  }
}
execute("postgres", `create database ${database};`);
const bootstrap = read("tests/auto-apply-bootstrap.sql").replace(/create role (anon|authenticated|service_role) ([^;]+);/g,
  (_, role, options) => `do $$ begin if not exists(select 1 from pg_roles where rolname='${role}') then create role ${role} ${options}; end if; end $$;`);
execute(database, bootstrap);
execute(database, `begin;
select set_config('app.apply_legacy_user_id','11111111-1111-4111-8111-111111111111',true);
select set_config('app.apply_legacy_email','owner@example.test',true);
${read("migrations/20261113_complimentary_grants.sql")}
${read("migrations/20261113_admin_rpc_hardening.sql")}
${read("migrations/20261113_apply_tenant_expand.sql")}
${read("migrations/20261113_apply_agent_bindings.sql")}
${read("migrations/20261113183000_telegram_notify.sql")}
commit;`);
execute(database, read("tests/apply-pipeline-bootstrap.sql"));
const migration = read("migrations/20261114040000_apply_pipeline.sql");
execute(database, `begin; ${migration} commit;`);
execute(database, `begin; ${migration} commit;`);
for (const suite of ["contract", "leases", "safety", "matching", "reviewer", "answer-revisions"]) execute(database, read(`tests/apply-pipeline-${suite}.sql`));
execute(database, read("tests/apply-pipeline-concurrency-setup.sql"));
function raceSql(sql) {
  return new Promise(resolve => {
    const [command, args] = sqlCommand(database);
    const child = spawn(command, args, { stdio: ["pipe", "pipe", "pipe"], env });
    let error = "";
    const timer = setTimeout(() => child.kill(), 30_000);
    child.stdout.resume(); child.stderr.on("data", chunk => { error += chunk.toString(); });
    child.once("error", () => { clearTimeout(timer); resolve({ code: -1, error: "Unable to start disposable SQL lane" }); });
    child.once("exit", code => { clearTimeout(timer); resolve({ code, error }); });
    child.stdin.end(`begin; ${sql} select pg_sleep(0.3); commit;`);
  });
}
const reserveLane = lane => raceSql(`select set_config('request.jwt.claim.role','service_role',true); select public.test_apply_pipeline_reserve_lane(${lane});`);
const races = await Promise.all([reserveLane(1), reserveLane(2)]);
if (races.filter(row => row.code === 0).length !== 1 || races.filter(row => row.code !== 0 && /submission cap reached/.test(row.error)).length !== 1) {
  throw new Error(`Concurrent cap proof failed; inspect retained disposable database ${database}`);
}
execute(database, read("tests/apply-pipeline-concurrency-assert.sql"));
console.log(`Historical pipeline replay, ownership, answers, leases, submission safety and concurrent caps passed in ${database}.`);
// Install learning only AFTER the original suites and exact one-success cap race.
// Record catalog identities, not source-text assertions, to prove replay keeps
// the installed base dispatcher/validator instead of wrapping its own wrapper.
execute(database, `create table public.test_verified_learning_baseline as select
  'public.apply_pipeline_action(uuid,uuid,text,jsonb)'::regprocedure::oid dispatcher,
  'public.apply_pipeline_validate_job(jsonb)'::regprocedure::oid validator;`);
const learning = read("migrations/20261121000000_verified_match_learning.sql");
execute(database, learning);
execute(database, learning);
execute(database, read("tests/verified-match-learning.sql"));
execute(database, read("migrations/20261202040125_apply_companion_setup.sql"));
execute(database, read("tests/apply-companion-setup.sql"));
const exact = read("migrations/20261205090000_apply_exact_posting.sql");
const guard = exact.match(/^do \$\$\r?\n[\s\S]*?^end \$\$;/m)?.[0];
if (!guard) throw new Error("Exact scope guard not found");
// psql can normalize input lines; pass the raw Windows guard bytes through
// SQL instead to model the Management API's unnormalized file transport.
const windowsGuard = Buffer.from(guard.replace(/\r?\n/g, "\r\n")).toString("hex");
execute(database, exact.replace(guard, () => `do $transport$ begin execute convert_from(decode('${windowsGuard}','hex'),'UTF8'); end $transport$;`));
execute(database, exact);
execute(database, read("jobs-fetch-reports.sql"));
const freshness = read("migrations/20261208090000_job_feed_status.sql");
execute(database, freshness);
execute(database, freshness);
execute(database, read("tests/job-feed-status.sql"));
const shortlist = read("migrations/20261208091000_verified_job_shortlist.sql");
execute(database, shortlist.replace(/\r?\n/g, "\r\n"));
execute(database, shortlist.replace(/\r\n/g, "\n"));
execute(database, read("tests/greenhouse-eu-upgrade.sql"));
const euReview = read("migrations/20261210090000_greenhouse_eu_manual_review.sql");
// psql normalizes stdin line endings. Transport the actual patch statements
// as bytes on the first pass to exercise raw SQL-editor CRLF literals as well.
const windowsEu = euReview.replace(/^select pg_temp\.eu_guard\([\s\S]*?\$now\$\);/gm, statement => {
  const hex = Buffer.from(statement.replace(/\r?\n/g, "\r\n")).toString("hex");
  return `do $transport$ begin execute convert_from(decode('${hex}','hex'),'UTF8'); end $transport$;`;
});
// An occupied regional key for a different URL is not an identifiable duplicate.
// Prove the failed transactional upgrade preserves both rows AND earlier legacy keys.
execute(database, `insert into public.jobs(source,external_id,title,company,url) values
  ('greenhouse','804','Ambiguous legacy','Fixture','https://job-boards.eu.greenhouse.io/regional/jobs/804'),
  ('greenhouse','eu:regional:804','Unknown occupant','Fixture','https://boards.greenhouse.io/other/jobs/999');
  create table public.test_eu_conflict_before as table public.jobs;`);
execute(database, windowsEu, /conflicting Greenhouse EU feed identity at jobs rows/);
execute(database, `select public.test_apply_pipeline_assert(not exists(table public.test_eu_conflict_before except table public.jobs)
  and not exists(table public.jobs except table public.test_eu_conflict_before),'an ambiguous EU feed key rolls back without erasing any rows');
  delete from public.jobs where source='greenhouse' and external_id in ('804','eu:regional:804');`);
execute(database, windowsEu);
execute(database, "select public.test_eu_feed_migrated(); select public.test_eu_upgrade_fences();");
execute(database, read("tests/greenhouse-eu-manual-review.sql"));
// Replay with a real approved EU command outstanding. Neither its target nor
// this unclaimed user request may be cancelled/reset by a second installation.
const pendingEu = `select to_jsonb(t) task,to_jsonb(c) command from public.apply_tasks t join public.apply_binding_commands c on c.task_id=t.id
  where t.user_id='8a000000-0000-4000-8000-000000000001' and c.type='open_manual' and c.status='queued'`;
execute(database, `create table public.test_eu_before_replay as ${pendingEu};`);
execute(database, euReview.replace(/\r\n/g, "\n"));
execute(database, `select public.test_eu_upgrade_fences(); select public.test_apply_pipeline_assert((select count(*) from public.test_eu_before_replay)=1
  and not exists(table public.test_eu_before_replay except ${pendingEu}),'replay preserves an outstanding exact EU review and its command');`);
const explanations = read("migrations/20261216090000_match_explanations.sql");
execute(database, explanations);
execute(database, explanations);
execute(database, read("tests/match-explanations.sql"));
execute(database, read("tests/apply-pipeline-matching.sql"));
execute(database, read("tests/apply-exact-posting.sql"));
const exactVotes = await Promise.all([raceSql('select public.test_apply_exact_race();'), raceSql('select public.test_apply_exact_race();')]);
if (exactVotes.some(result => result.code !== 0)) throw new Error(`Concurrent exact approval failed: ${exactVotes.map(result => result.error).join('; ')}`);
execute(database, `select public.test_apply_pipeline_assert((select count(*) from public.apply_exact_approvals where approval_id='4e111111-1111-4111-8111-111111111111')=1
  and (select count(*) from public.apply_tasks where user_id='4a111111-1111-4111-8111-111111111111' and job->>'externalId'='44')=1
  and (select count(*) from public.apply_runs where user_id='4a111111-1111-4111-8111-111111111111')=3,'concurrent exact approval commits only one run and task');`);
for (const suite of ["verified-job-shortlist", "verified-job-review"]) execute(database, read(`tests/${suite}.sql`));
const manualGated = read("migrations/20261220090000_manual_gated_review.sql");
execute(database, manualGated);
execute(database, manualGated);
execute(database, read("tests/manual-gated-review.sql"));
console.log(`Verified match learning, companion setup, exact posting, feed freshness/shortlist and EU manual-only upgrade, handoff and replay passed in ${database}; retained for inspection.`);
