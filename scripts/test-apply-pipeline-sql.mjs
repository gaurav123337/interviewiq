/* Explicitly disposable SQL proof; never reads Supabase credentials or modifies a live project. */
import { readFileSync } from "node:fs";
import { spawn, spawnSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";

const container = process.env.APPLY_PIPELINE_SQL_CONTAINER;
const psql = process.env.APPLY_PIPELINE_SQL_PSQL;
const port = process.env.APPLY_PIPELINE_SQL_PORT;
if (container ? psql || port || !/^[A-Za-z0-9][A-Za-z0-9_.-]+$/.test(container)
  : !psql || !isAbsolute(psql) || !/^\d{5}$/.test(port ?? "") || Number(port) < 49152 || Number(port) > 65535) {
  throw new Error("Name a task-owned disposable PostgreSQL container with APPLY_PIPELINE_SQL_CONTAINER, or set APPLY_PIPELINE_SQL_PSQL (absolute executable) and APPLY_PIPELINE_SQL_PORT (49152–65535, loopback only)");
}
const database = `apply_pipeline_test_${Date.now()}`;
const read = file => readFileSync(fileURLToPath(new URL(`../supabase/${file}`, import.meta.url)), "utf8");
const sqlOptions = db => ["-X", "-w", "-U", "postgres", "-d", db, "-v", "ON_ERROR_STOP=1"];
const sqlCommand = db => container
  ? ["docker", ["exec", "-i", container, "psql", ...sqlOptions(db)]]
  : [psql, ["-h", "127.0.0.1", "-p", port, ...sqlOptions(db)]];
// Connect to the explicitly named fixture, without inherited libpq credentials.
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)));
env.PGPASSFILE = process.platform === "win32" ? "NUL" : "/dev/null";
function execute(db, sql) {
  const [command, args] = sqlCommand(db);
  const result = spawnSync(command, args, {
    input: sql, encoding: "utf8", timeout: 120_000, maxBuffer: 4 * 1024 * 1024, env,
  });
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
execute(database, read("tests/apply-exact-posting.sql"));
const exactVotes = await Promise.all([raceSql('select public.test_apply_exact_race();'), raceSql('select public.test_apply_exact_race();')]);
if (exactVotes.some(result => result.code !== 0)) throw new Error(`Concurrent exact approval failed: ${exactVotes.map(result => result.error).join('; ')}`);
execute(database, `select public.test_apply_pipeline_assert((select count(*) from public.apply_exact_approvals where approval_id='4e111111-1111-4111-8111-111111111111')=1
  and (select count(*) from public.apply_tasks where user_id='4a111111-1111-4111-8111-111111111111' and job->>'externalId'='44')=1
  and (select count(*) from public.apply_runs where user_id='4a111111-1111-4111-8111-111111111111')=3,'concurrent exact approval commits only one run and task');`);
for (const suite of ["verified-job-shortlist", "verified-job-review"]) execute(database, read(`tests/${suite}.sql`));
console.log(`Verified match learning, companion setup, exact posting, job feed freshness and shortlist/review passed in ${database}; retained for inspection.`);
