/* A Greenhouse EU posting is a verified match and a human navigation target,
   never an automation site. Apply after verified_job_shortlist. No job JSON,
   public RPC arguments, or US grant scope needs a caller-supplied region. */
begin;

/* Fence the whole literal host, including legacy rows with non-posting paths.
   Admitting a posting is deliberately stricter than excluding it from work. */
create or replace function public.apply_pipeline_is_eu_job(p_job jsonb)
returns boolean language sql immutable set search_path=pg_catalog as $$
  select coalesce(public.apply_pipeline_host(p_job->>'jobUrl')='job-boards.eu.greenhouse.io',false)
$$;
create or replace function public.apply_pipeline_eu_path(p_url text)
returns text language sql immutable strict set search_path=pg_catalog as $$
  select (regexp_match(p_url collate "C",'^https://job-boards\.eu\.greenhouse\.io(?::443)?/([a-z0-9_-]{1,100}/jobs/[1-9][0-9]{0,14})/?(?:[?#].*)?$'))[1]
    where length(p_url)<=2048 and p_url !~ '[[:space:][:cntrl:]\\]' and public.apply_pipeline_public_url(split_part(p_url,'#',1))
$$;
create or replace function public.apply_pipeline_exact_identity(p_url text)
returns text language sql immutable set search_path=pg_catalog as $$
  select coalesce('eu:'||public.apply_pipeline_eu_path(p_url),
    lower((regexp_match(p_url,'^https://(?:job-)?boards\.greenhouse\.io(?::443)?/([a-z0-9_-]{1,100}/jobs/[1-9][0-9]{0,14})/?(?:[?#].*)?$','i'))[1]))
$$;

/* Numeric IDs belonged to both regional catalogs before the collector learned
   the regional storage key. Serialize with its upsert and guard older writers.
   No guessing: a conflicting prefixed key/URL aborts the transaction. */
create or replace function public.apply_pipeline_eu_feed_key() returns trigger
language plpgsql security definer set search_path=pg_catalog as $$
declare path text;
begin
  if new.source='greenhouse' then
    path:=public.apply_pipeline_eu_path(new.url);
    if path is not null and new.external_id=split_part(path,'/',3) then
      new.external_id:='eu:'||split_part(path,'/',1)||':'||new.external_id;
    end if;
    if tg_op='UPDATE' and old.source='greenhouse' and old.external_id=new.external_id and old.external_id like 'eu:%'
      and old.url is distinct from new.url and (path is null or public.apply_pipeline_eu_path(old.url) is distinct from path) then
      raise exception 'conflicting Greenhouse EU feed identity; inspect the existing row' using errcode='23505'; end if;
  end if;
  return new;
end $$;
do $$
#variable_conflict use_variable
declare l record; r record; k text; keep_id bigint; other_id bigint; best jsonb; other jsonb; stamp timestamptz; meta jsonb;
begin
  if to_regclass('public.jobs') is null then return; end if;
  lock table public.jobs in share row exclusive mode;
  for l in select j.*,p.path from public.jobs j cross join lateral (select public.apply_pipeline_eu_path(j.url) path) p
    where j.source='greenhouse' and j.external_id=split_part(p.path,'/',3) order by j.id loop
    k:='eu:'||split_part(l.path,'/',1)||':'||l.external_id;
    select * into r from public.jobs where source='greenhouse' and external_id=k;
    if not found then update public.jobs set external_id=k where id=l.id; continue; end if;
    if public.apply_pipeline_eu_path(r.url) is distinct from l.path then
      raise exception 'conflicting Greenhouse EU feed identity at jobs rows % and %; reconcile before rollout',l.id,r.id using errcode='23505'; end if;
    /* jobs has no universal last-upsert timestamp. Prefer the newest recorded
       update/creation; use insertion ID as deterministic final tie-breaker. By
       keeping the winning row, even optional collector columns survive. */
    best:=to_jsonb(r); other:=to_jsonb(l); keep_id:=r.id; other_id:=l.id;
    if (coalesce((other->>'updated_at')::timestamptz,(other->>'created_at')::timestamptz,'-infinity'),l.id)>
       (coalesce((best->>'updated_at')::timestamptz,(best->>'created_at')::timestamptz,'-infinity'),r.id) then
      best:=to_jsonb(l); other:=to_jsonb(r); keep_id:=l.id; other_id:=r.id; end if;
    meta:=(case when jsonb_typeof(other->'meta')='object' then (other->'meta')-'postedAtSource' else '{}'::jsonb end)||
      (case when jsonb_typeof(best->'meta')='object' then best->'meta' else '{}'::jsonb end);
    stamp:=(best->>'posted_at')::timestamptz;
    if (best->'meta'->>'postedAtSource'='first_published' and isfinite(stamp)) is not true
      and other->'meta'->>'postedAtSource'='first_published' and isfinite((other->>'posted_at')::timestamptz) then
      stamp:=(other->>'posted_at')::timestamptz; meta:=meta||'{"postedAtSource":"first_published"}'; end if;
    if exists(select 1 from pg_constraint where contype='f' and confrelid='public.jobs'::regclass and confdeltype in ('c','n','d')) then
      raise exception 'cannot merge duplicate EU feed rows with cascading dependent history; reconcile manually'; end if;
    delete from public.jobs where id=other_id;
    update public.jobs set external_id=k,meta=meta,posted_at=stamp,url='https://job-boards.eu.greenhouse.io/'||l.path where id=keep_id;
  end loop;
  drop trigger if exists apply_eu_feed_key on public.jobs;
  create trigger apply_eu_feed_key before insert or update of source,external_id,url on public.jobs for each row execute function public.apply_pipeline_eu_feed_key();
end $$;

/* Existing UUIDs/versions/approvals survive the key expansion. A generated
   column also prevents an upsert from disagreeing with its stored URL. */
alter table public.apply_exact_postings add column if not exists region text
  generated always as (case when public.apply_pipeline_is_eu_job(job) then 'eu' else 'us' end) stored;
create unique index if not exists apply_exact_postings_owner_region_board_id
  on public.apply_exact_postings(user_id,region,board,external_id);
alter table public.apply_exact_postings drop constraint if exists apply_exact_postings_user_id_board_external_id_key;

create or replace function public.service_apply_exact_import(p_user uuid,p_board text,p_external_id text,p_job jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_post public.apply_exact_postings%rowtype; v_job jsonb; v_path text:=p_board||'/jobs/'||p_external_id;
  v_eu boolean:=public.apply_pipeline_is_eu_job(p_job);
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' or not coalesce(public.service_apply_agent_has_access(p_user),false) then
    raise exception 'not entitled' using errcode='42501'; end if;
  v_job:=jsonb_strip_nulls(p_job)||jsonb_build_object('skills',public.apply_pipeline_learning_skills(coalesce(p_job->>'title','')||' '||coalesce(p_job->>'description','')));
  if p_board is null or p_board collate "C" !~ '^[a-z0-9_-]{1,100}$' or p_external_id is null or p_external_id !~ '^[1-9][0-9]{0,14}$'
    or p_job->>'source' is distinct from 'greenhouse' or p_job->>'externalId' is distinct from p_external_id
    or public.apply_pipeline_exact_identity(p_job->>'jobUrl') is distinct from (case when v_eu then 'eu:' else '' end)||v_path
    or v_eu and p_job->>'jobUrl' is distinct from 'https://job-boards.eu.greenhouse.io/'||v_path
    or not coalesce(public.apply_pipeline_validate_job(v_job),false) then raise exception 'invalid exact posting' using errcode='22023'; end if;
  if v_eu then v_job:=v_job-'portal'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,6111404));
  insert into public.apply_exact_postings(user_id,board,external_id,job) values(p_user,p_board,p_external_id,v_job)
    on conflict(user_id,region,board,external_id) do update set job=excluded.job,imported_at=excluded.imported_at,
      version=apply_exact_postings.version+(apply_exact_postings.job is distinct from excluded.job)::integer returning * into v_post;
  update public.apply_tasks t set status='waiting_review',reason='exact_approval_stale',lease_until=null,lease_nonce=null,
    lease_version=t.lease_version+1,claimed_by=null,updated_at=clock_timestamp()
    from public.apply_exact_approvals a where a.run_id=t.run_id and t.user_id=p_user and a.user_id=p_user
    and a.request->>'postingId'=v_post.id::text and (a.request->>'version')::integer<>v_post.version
    and t.status in ('queued','in_progress','waiting_answer','waiting_login','waiting_review','manual_actionable','waiting_match_answer')
    and not exists(select 1 from public.apply_submission_reservations s where s.task_id=t.id);
  return jsonb_build_object('id',v_post.id,'version',v_post.version);
end $$;

/* Called for BOTH request and claim, under the dispatcher's binding lock and
   owner lock. Never trust an echoed URL, a UI readiness badge, the HTTP caller,
   or merely a task ID which was approved against a previous snapshot/bank. */
create or replace function public.apply_pipeline_manual_target_current(p_task public.apply_tasks,p_profile public.apply_verified_profiles,
  p_settings public.apply_pipeline_settings,p_now timestamptz)
returns boolean language sql stable set search_path=pg_catalog as $$
  select case when not public.apply_pipeline_is_eu_job(p_task.job) then true else
    p_task.status='waiting_review' and p_task.claimed_by is null and p_task.lease_nonce is null and p_task.lease_until is null
    and p_profile.user_id=p_task.user_id and p_settings.user_id=p_task.user_id and p_profile.resume_approved and p_settings.data->'enabled'='true'::jsonb
    and p_task.profile_revision=p_profile.revision and p_task.settings_revision=p_settings.revision and p_task.answers_revision=p_profile.answers_revision
    and p_task.match_decision->>'status'='eligible_review' and (p_task.match_decision->>'answersRevision')::integer=p_profile.answers_revision
    and exists(select 1 from public.apply_runs r
      join public.apply_exact_approvals a on a.run_id=r.id and a.user_id=r.user_id
      join public.apply_exact_postings p on p.id=(a.request->>'postingId')::uuid and p.user_id=r.user_id
      join public.apply_agent_bindings b on b.id=r.binding_id and b.user_id=r.user_id and b.revoked_at is null
      join public.apply_exact_bindings eb on eb.binding_id=b.id
      join public.apply_binding_state s on s.binding_id=b.id and s.user_id=b.user_id
      where r.id=p_task.run_id and r.user_id=p_task.user_id and r.binding_id=p_task.target_binding_id and r.scope='exact' and r.mode='review' and r.status in ('queued','running')
        and r.profile_revision=p_task.profile_revision and r.settings_revision=p_task.settings_revision and r.answers_revision=p_task.answers_revision
        and a.request->'confirm'='true'::jsonb and a.request->>'mode'='review' and (a.request->>'bindingId')::uuid=b.id
        and (a.request->>'version')::integer=p.version and (a.request->>'profileRevision')::integer=r.profile_revision
        and (a.request->>'settingsRevision')::integer=r.settings_revision and (a.request->>'answersRevision')::integer=r.answers_revision
        and p.region='eu' and p.job=p_task.job and p.job->>'jobUrl'='https://job-boards.eu.greenhouse.io/'||public.apply_pipeline_eu_path(p.job->>'jobUrl')
        and p.imported_at between p_now-interval '1 day' and p_now
        and s.status='ready' and not s.control_paused and s.heartbeat_at between p_now-interval '5 minutes' and p_now
        and s.capabilities @> '["greenhouse-eu-manual-open"]'::jsonb)
    and not exists(select 1 from public.apply_submission_reservations s where s.task_id=p_task.id)
    and public.apply_pipeline_learning_safe(p_task,p_profile,p_settings,p_now) end
$$;

/* A claim cannot restart the lifetime of a queued navigation. This same bound
   is checked again immediately before delivery and when accepting its report. */
create or replace function public.apply_pipeline_eu_command_expiry(c public.apply_binding_commands,p_now timestamptz)
returns timestamptz language sql immutable set search_path=pg_catalog as $$
  select case when c.type='open_manual' and c.status='claimed' and c.claim_nonce is not null and isfinite(c.created_at) and isfinite(c.claimed_at)
    and c.created_at<=c.claimed_at and c.claimed_at<=p_now and c.created_at>p_now-interval '5 minutes' then c.created_at+interval '5 minutes' end
$$;

/* US/broad task keys remain unique exactly as before. EU review history must
   retain its canonical job key, task, run, and command FK across approvals;
   a later explicit approval gets a different task in a different exact run. */
create unique index if not exists apply_tasks_non_eu_job_unique on public.apply_tasks(user_id,job_key) where not public.apply_pipeline_is_eu_job(job);
create unique index if not exists apply_tasks_eu_run_job_unique on public.apply_tasks(user_id,run_id,job_key) where public.apply_pipeline_is_eu_job(job);
alter table public.apply_tasks drop constraint if exists apply_tasks_user_id_job_key_key;
create or replace function public.apply_pipeline_eu_prepare_review(p_user uuid,p_post public.apply_exact_postings,p_args jsonb,p_now timestamptz)
returns void language plpgsql set search_path=pg_catalog as $$
declare t public.apply_tasks; r public.apply_runs; a jsonb; identity_key text:=public.apply_pipeline_exact_identity(p_post.job->>'jobUrl');
begin
  if exists(select 1 from public.apply_match_manual_receipts m where m.user_id=p_user and public.apply_pipeline_exact_identity(m.job_url)=identity_key)
    or exists(select 1 from public.apply_submission_reservations s where s.user_id=p_user and public.apply_pipeline_exact_identity(s.job_key)=identity_key) then
    raise exception 'posting has irreversible history' using errcode='23505'; end if;
  for t in select x.* from public.apply_tasks x where x.user_id=p_user and (x.job_key=p_post.job->>'jobUrl' or public.apply_pipeline_exact_identity(x.job->>'jobUrl')=identity_key)
    order by x.id for update loop
    select * into strict r from public.apply_runs where id=t.run_id and user_id=p_user;
    if t.evidence is not null or exists(select 1 from public.apply_submission_reservations s where s.task_id=t.id)
      or exists(select 1 from public.apply_match_manual_receipts m where m.task_id=t.id) then raise exception 'posting has irreversible history' using errcode='23505'; end if;
    if r.scope='broad' then
      /* Never silently adopt a broad task, nor infer what an old human window
         did. An entirely unattempted fence stays on its original broad run. */
      if t.status='unsupported' and t.reason='eu_exact_manual_review_required' and not exists(select 1 from public.apply_binding_commands c where c.task_id=t.id
        and (c.claimed_at is not null or c.status in ('claimed','done') or c.claim_nonce is not null)) then continue; end if;
      raise exception 'prior broad work is not an unattempted EU fence' using errcode='23505';
    end if;
    select request into a from public.apply_exact_approvals where run_id=t.run_id and user_id=p_user and request->>'postingId'=p_post.id::text
      and request->'confirm'='true'::jsonb and request->>'mode'='review' and (request->>'bindingId')::uuid=r.binding_id;
    if a is null or r.mode<>'review' or t.target_binding_id<>r.binding_id or t.status not in ('waiting_review','cancelled')
      or exists(select 1 from public.apply_binding_commands c where c.task_id=t.id and (c.type<>'open_manual' and (c.status in ('claimed','done') or c.claimed_at is not null)
        or c.status='claimed' and public.apply_pipeline_eu_command_expiry(c,p_now) is not null)) then
      raise exception 'existing review or attempt needs reconciliation' using errcode='23505'; end if;
    if t.status='cancelled' then continue; end if;
    if (a->>'version')::integer=p_post.version and (a->>'profileRevision')::integer=(p_args->>'profileRevision')::integer
      and (a->>'settingsRevision')::integer=(p_args->>'settingsRevision')::integer and (a->>'answersRevision')::integer=(p_args->>'answersRevision')::integer then
      raise exception 'this posting already has a current exact review' using errcode='23505'; end if;
    update public.apply_binding_commands set status='cancelled',reason='eu_exact_review_superseded',finished_at=p_now
      where task_id=t.id and user_id=p_user and type='open_manual' and status in ('queued','claimed');
    update public.apply_tasks set status='cancelled',reason='eu_exact_review_superseded',updated_at=p_now where id=t.id;
    perform public.apply_pipeline_refresh_run(t.run_id);
  end loop;
end $$;

/* Like P0's exact scope guards, augment the installed dispatchers in place.
   Each anchor must match exactly once; drift aborts the entire migration.
   Normalize BOTH the installed body and SQL-editor/Management API literals. */
create or replace function pg_temp.eu_guard(target regprocedure, old_part text, new_part text)
returns void language plpgsql set search_path=pg_catalog as $$
declare body text:=replace(pg_get_functiondef(target),E'\r\n',E'\n'); remainder text;
begin
  old_part:=replace(old_part,E'\r\n',E'\n'); new_part:=replace(new_part,E'\r\n',E'\n');
  if strpos(body,new_part)>0 then
    remainder:=replace(body,new_part,'');
    if length(body)-length(remainder)=length(new_part) and strpos(remainder,old_part)=0 then return; end if;
  elsif length(body)-length(replace(body,old_part,''))=length(old_part) then
    execute replace(body,old_part,new_part); return;
  end if;
  raise exception 'EU policy requires the expected % body at: %',target,left(old_part,100);
end $$;

/* Host-derived board scope is independent of the automatic-site allowlist.
   In particular, do NOT add EU to apply_pipeline_auto_site. */
select pg_temp.eu_guard('public.apply_pipeline_job_context(jsonb)',
  $was$when v_host in ('boards.greenhouse.io','job-boards.greenhouse.io') then 'greenhouse:'$was$,
  $now$when v_host in ('boards.greenhouse.io','job-boards.greenhouse.io','job-boards.eu.greenhouse.io') then 'greenhouse:'$now$);

/* Keep US aliases and task history comparison intact. Reject EU auto even on
   an idempotency-key replay; a nullable matcher result is never permission. */
select pg_temp.eu_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$select * into v_approval from public.apply_exact_approvals$was$,
  $now$if p_args->>'mode'='auto' and exists(select 1 from public.apply_exact_postings p where p.user_id=p_user and p.id=(p_args->>'postingId')::uuid and p.region='eu') then
      raise exception 'EU postings require explicit manual review' using errcode='42501'; end if;
    select * into v_approval from public.apply_exact_approvals$now$);
select pg_temp.eu_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$v_auto:=v_settings.data->>'autoSubmit'='true'$was$,
  $now$v_auto:=v_post.region='us' and v_settings.data->>'autoSubmit'='true'$now$);
select pg_temp.eu_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$'autoAllowed',v_auto,'needsExactSwitch'$was$,
  $now$'autoAllowed',v_auto is true,'reviewPolicy',case when v_post.region='eu' then 'manual_only' else 'scoped' end,'needsExactSwitch'$now$);
select pg_temp.eu_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$if v_mode='auto' and not v_auto then$was$,$now$if v_mode='auto' and v_auto is not true then$now$);

select pg_temp.eu_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$select * into v_previous from public.apply_tasks t where t.user_id=p_user$was$,
  $now$if v_post.region='eu' then perform public.apply_pipeline_eu_prepare_review(p_user,v_post,p_args,v_now); end if;
  select * into v_previous from public.apply_tasks t where v_post.region<>'eu' and t.user_id=p_user$now$);
select pg_temp.eu_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$on conflict(user_id,job_key) do update set run_id=excluded.run_id$was$,
  $now$on conflict(user_id,job_key) where not public.apply_pipeline_is_eu_job(job) do update set run_id=excluded.run_id$now$);
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$on conflict(user_id,job_key) do update set run_id=excluded.run_id$was$,
  $now$on conflict(user_id,job_key) where not public.apply_pipeline_is_eu_job(job) do update set run_id=excluded.run_id$now$);

/* Normalize EU from the original feed URL, not job_key (which deliberately
   strips arbitrary trailing slashes). A storage key is not a public posting ID. */
select pg_temp.eu_guard('public.apply_pipeline_feed_shortlist(uuid)',
  $was$v_url:=public.apply_pipeline_job_key(v_row.url);$was$,
  $now$v_url:=case when v_row.source='greenhouse' and public.apply_pipeline_host(v_row.url)='job-boards.eu.greenhouse.io'
      then 'https://job-boards.eu.greenhouse.io/'||public.apply_pipeline_eu_path(v_row.url) else public.apply_pipeline_job_key(v_row.url) end;$now$);
select pg_temp.eu_guard('public.apply_pipeline_feed_shortlist(uuid)',
  $was$v_url:='https://'||v_host||'/'||v_identity;$was$,
  $now$if v_host='job-boards.eu.greenhouse.io' then
        if v_row.external_id not in (split_part(v_identity,'/',3),split_part(v_identity,'/',1)||':'||split_part(v_identity,'/',3)) then continue; end if;
        v_row.external_id:=split_part(v_identity,'/',3);
      else v_url:='https://'||v_host||'/'||v_identity; end if;$now$);
select pg_temp.eu_guard('public.apply_pipeline_feed_shortlist(uuid)',
  $was$if v_host in ('boards.greenhouse.io','job-boards.greenhouse.io')$was$,
  $now$if v_host in ('boards.greenhouse.io','job-boards.greenhouse.io','job-boards.eu.greenhouse.io')$now$);

/* Skip EU in both broad discovery-to-task materialization and lease selection:
   answer/session changes can requeue a legacy row without another run.request. */
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$if not public.apply_pipeline_validate_job(v_item) then continue; end if;$was$,
  $now$if public.apply_pipeline_is_eu_job(v_item) or not public.apply_pipeline_validate_job(v_item) then continue; end if;$now$);
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$and (t.status='queued' or t.status='in_progress' and t.lease_until<=v_now)$was$,
  $now$and not public.apply_pipeline_is_eu_job(t.job) and (t.status='queued' or t.status='in_progress' and t.lease_until<=v_now)$now$);
/* No alternate login/question/session command may navigate an EU task. */
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$and public.apply_pipeline_validate_job(t.job) and (
            p_args->>'type'$was$,
  $now$and not public.apply_pipeline_is_eu_job(t.job) and public.apply_pipeline_validate_job(t.job) and (
            p_args->>'type'$now$);
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$if v_command.type in ('retry_login','open_question','check_session') then
        select * into v_task from public.apply_tasks t where t.id=v_command.task_id$was$,
  $now$if v_command.type in ('retry_login','open_question','check_session') then
        select * into v_task from public.apply_tasks t where not public.apply_pipeline_is_eu_job(t.job) and t.id=v_command.task_id$now$);
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$if v_task.lease_version is distinct from (p_args->>'leaseVersion')::integer$was$,
  $now$if p_action<>'submission.finish' and public.apply_pipeline_is_eu_job(v_task.job) then raise exception 'EU task has no automated lease' using errcode='42501'; end if;
    if v_task.lease_version is distinct from (p_args->>'leaseVersion')::integer$now$);
/* A pre-existing reservation may still be reconciled as failed/unverified;
   never rewrite a final receipt or award a new positive outcome. */
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$if p_args->>'outcome'='submitted' then
        v_item:=p_args->'evidence';$was$,
  $now$if p_args->>'outcome'='submitted' then
        if public.apply_pipeline_is_eu_job(v_task.job) then raise exception 'EU navigation is not submission evidence' using errcode='42501'; end if;
        v_item:=p_args->'evidence';$now$);

/* Only these two lookups are the authenticated open_manual request and the
   device's final handoff. Their original ownership, nonce, revision and
   command allowlists still apply independently of the new policy. */
select pg_temp.eu_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$and v_command.profile_revision=v_profile.revision and v_command.settings_revision=v_settings.revision and public.apply_pipeline_validate_job(t.job)$was$,
  $now$and v_command.profile_revision=v_profile.revision and v_command.settings_revision=v_settings.revision and public.apply_pipeline_validate_job(t.job)
        and public.apply_pipeline_manual_target_current(t,v_profile,v_settings,v_now)
        and (not public.apply_pipeline_is_eu_job(t.job) or v_command.args=jsonb_build_object('taskId',t.id)
          and isfinite(v_command.created_at) and v_command.created_at<=v_now and v_command.created_at>v_now-interval '5 minutes'
          and v_command.claimed_at is null and v_command.claim_nonce is null)$now$);
select pg_temp.eu_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$and public.apply_pipeline_validate_job(t.job) and exists(select 1 from public.apply_runs r where r.id=t.run_id$was$,
  $now$and public.apply_pipeline_validate_job(t.job) and public.apply_pipeline_manual_target_current(t,v_profile,v_settings,v_now)
      and exists(select 1 from public.apply_runs r where r.id=t.run_id$now$);
select pg_temp.eu_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$v_result:=v_result||jsonb_build_array(to_jsonb(v_command)-'user_id'||jsonb_build_object('job',v_task.job));$was$,
  $now$if public.apply_pipeline_is_eu_job(v_task.job) then
        v_expiry:=public.apply_pipeline_eu_command_expiry(v_command,clock_timestamp());
        if v_expiry is null or public.apply_pipeline_manual_target_current(v_task,v_profile,v_settings,clock_timestamp()) is not true then
          update public.apply_binding_commands set status='failed',reason='manual_command_expired',finished_at=clock_timestamp() where id=v_command.id; continue; end if;
      end if;
      v_result:=v_result||jsonb_build_array(to_jsonb(v_command)-'user_id'||jsonb_build_object('job',v_task.job)||
        case when public.apply_pipeline_is_eu_job(v_task.job) then jsonb_build_object('reviewPolicy','eu_navigation_only','expiresAt',v_expiry) else '{}'::jsonb end);$now$);
select pg_temp.eu_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$and status='claimed' and claim_nonce=(p_args->>'claimNonce')::uuid and claimed_at>v_now-interval '5 minutes' returning * into v_command;$was$,
  $now$and status='claimed' and claim_nonce=(p_args->>'claimNonce')::uuid and claimed_at>v_now-interval '5 minutes'
      and (not exists(select 1 from public.apply_tasks t where t.id=apply_binding_commands.task_id and apply_binding_commands.type='open_manual' and public.apply_pipeline_is_eu_job(t.job))
        or public.apply_pipeline_eu_command_expiry(apply_binding_commands,clock_timestamp()) is not null) returning * into v_command;$now$);
select pg_temp.eu_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$insert into public.apply_binding_commands(binding_id,user_id,type,args,task_id,profile_revision,settings_revision)
      values(v_binding.id,p_user,'open_manual',jsonb_build_object('taskId',v_task.id),v_task.id,v_profile.revision,v_settings.revision)$was$,
  $now$insert into public.apply_binding_commands(binding_id,user_id,type,args,task_id,profile_revision,settings_revision,created_at)
      values(v_binding.id,p_user,'open_manual',jsonb_build_object('taskId',v_task.id),v_task.id,v_profile.revision,v_settings.revision,
        case when public.apply_pipeline_is_eu_job(v_task.job) then clock_timestamp() else transaction_timestamp() end)$now$);
select pg_temp.eu_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$if exists(select 1 from public.apply_binding_commands where user_id=p_user and task_id=v_task.id and type='open_manual' and status in ('queued','claimed'))$was$,
  $now$if public.apply_pipeline_is_eu_job(v_task.job) then
      update public.apply_binding_commands c set status='failed',reason='manual_command_expired',finished_at=v_now where c.task_id=v_task.id and c.user_id=p_user and c.type='open_manual'
        and (c.status='queued' and not (c.created_at<=v_now and c.created_at>v_now-interval '5 minutes' and c.claimed_at is null and c.claim_nonce is null)
          or c.status='claimed' and public.apply_pipeline_eu_command_expiry(c,v_now) is null); end if;
    if exists(select 1 from public.apply_binding_commands where user_id=p_user and task_id=v_task.id and type='open_manual' and status in ('queued','claimed'))$now$);
select pg_temp.eu_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$if not found or v_task.profile_revision is distinct from v_profile.revision or v_task.settings_revision is distinct from v_settings.revision$was$,
  $now$if found and public.apply_pipeline_is_eu_job(v_task.job) then raise exception 'EU navigation does not observe submissions' using errcode='42501'; end if;
    if not found or v_task.profile_revision is distinct from v_profile.revision or v_task.settings_revision is distinct from v_settings.revision$now$);
select pg_temp.eu_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$if p_action in ('tasks.decide','submission.reserve') then$was$,
  $now$if p_action in ('learning.manual_report','learning.grant','tasks.decide','submission.reserve') and public.apply_pipeline_is_eu_job(v_task.job) then
    raise exception 'EU navigation confers no submission or autonomy credit' using errcode='42501'; end if;
  if p_action in ('tasks.decide','submission.reserve') then$now$);
/* Older broad snapshots could supply job.portal on this previously unknown
   host. Keep their evidence visible, but never count their URLs toward grants
   for a US board, even if the historical similarity/portal labels match. */
select pg_temp.eu_guard('public.apply_pipeline_learning_eligibility(public.apply_tasks,public.apply_verified_profiles,public.apply_pipeline_settings,timestamptz)',
  $was$and f.similarity_key=p_task.match_decision->>'similarityKey'$was$,
  $now$and public.apply_pipeline_host(f.job_url) is distinct from 'job-boards.eu.greenhouse.io'
    and f.similarity_key=p_task.match_decision->>'similarityKey'$now$);
select pg_temp.eu_guard('public.apply_pipeline_learning_eligibility(public.apply_tasks,public.apply_verified_profiles,public.apply_pipeline_settings,timestamptz)',
  $was$and r.portal=p_task.match_decision->>'portal'$was$,
  $now$and public.apply_pipeline_host(r.job_url) is distinct from 'job-boards.eu.greenhouse.io'
    and r.portal=p_task.match_decision->>'portal'$now$);
drop function pg_temp.eu_guard(regprocedure,text,text);

/* Fence unattempted legacy work once. Do not touch finished/manual outcomes,
   any reservation (even uncertain or failed), or an exact review on replay. */
do $$ declare parents uuid[]; parent uuid; begin
with fenced as (
  update public.apply_tasks t set status='unsupported',reason='eu_exact_manual_review_required',claimed_by=null,lease_nonce=null,
    lease_until=null,lease_version=lease_version+1,updated_at=clock_timestamp()
  where public.apply_pipeline_is_eu_job(t.job) and t.status in ('queued','in_progress','waiting_answer','waiting_login','waiting_review','manual_actionable','waiting_match_answer','filtered')
    and not exists(select 1 from public.apply_submission_reservations s where s.task_id=t.id)
    and not exists(select 1 from public.apply_match_manual_receipts m where m.task_id=t.id)
    and not (t.status='waiting_review' and exists(select 1 from public.apply_runs r where r.id=t.run_id and r.user_id=t.user_id and r.scope='exact' and r.mode='review'))
  returning t.id,t.user_id,t.run_id
), cancelled as (
  update public.apply_binding_commands c set status='cancelled',reason='eu_exact_manual_review_required',finished_at=clock_timestamp()
    from fenced f where c.task_id=f.id and c.user_id=f.user_id and c.status in ('queued','claimed')
)
select array_agg(distinct r.id) into parents from fenced f join public.apply_runs r on r.id=f.run_id and r.user_id=f.user_id and r.scope='broad';
foreach parent in array coalesce(parents,'{}'::uuid[]) loop perform public.apply_pipeline_refresh_run(parent); end loop;
end $$;
update public.apply_match_grants g set revoked_at=clock_timestamp() from public.apply_tasks t
  where g.task_id=t.id and g.user_id=t.user_id and g.revoked_at is null and public.apply_pipeline_is_eu_job(t.job);

/* Reconcile only scopes whose historical graduation could actually have used
   EU evidence at grant time. Newer good evidence cannot authorize an older
   grant retroactively. Untouched scopes are not re-graded by this migration. */
with credit as (
  select f.user_id,f.portal,f.similarity_key,f.profile_revision,f.settings_revision,f.job_url,f.job_key,
    f.confirmed_at earned,f.revoked_at,'vote' kind from public.apply_match_feedback f where f.scope='similar' and f.verdict='apply' and f.source='user'
  union all
  select m.user_id,m.portal,m.similarity_key,m.profile_revision,m.settings_revision,m.job_url,m.job_key,m.observed_at,null::timestamptz,'receipt'
    from public.apply_match_manual_receipts m join public.apply_binding_commands c on c.id=m.command_id and c.type='open_manual'
      and c.user_id=m.user_id and c.task_id=m.task_id and c.binding_id=m.binding_id where m.source='worker' and m.observed_at is not null
), checked as (
  select g.id, bool_or(public.apply_pipeline_host(c.job_url)='job-boards.eu.greenhouse.io') affected,
    count(distinct coalesce(public.apply_pipeline_exact_identity(c.job_url),c.job_key)) filter(where c.kind='vote' and c.revoked_at is null
      and public.apply_pipeline_host(c.job_url)<>'job-boards.eu.greenhouse.io' and public.apply_pipeline_job_context(jsonb_build_object('jobUrl',c.job_url))->>'portal'=g.portal) votes,
    count(distinct coalesce(public.apply_pipeline_exact_identity(c.job_url),c.job_key)) filter(where c.kind='receipt'
      and public.apply_pipeline_host(c.job_url)<>'job-boards.eu.greenhouse.io' and public.apply_pipeline_job_context(jsonb_build_object('jobUrl',c.job_url))->>'portal'=g.portal) receipts
    from public.apply_match_grants g join credit c using(user_id,portal,similarity_key,profile_revision,settings_revision)
    where g.revoked_at is null and g.expires_at>statement_timestamp() and c.earned<=g.granted_at and (c.revoked_at is null or c.revoked_at>g.granted_at) group by g.id
)
update public.apply_match_grants g set revoked_at=clock_timestamp() from checked c where c.id=g.id and c.affected and (c.votes<3 or c.receipts<2);

revoke all on function public.apply_pipeline_eu_feed_key(),public.apply_pipeline_eu_command_expiry(public.apply_binding_commands,timestamptz),
  public.apply_pipeline_eu_prepare_review(uuid,public.apply_exact_postings,jsonb,timestamptz),public.apply_pipeline_is_eu_job(jsonb),public.apply_pipeline_eu_path(text),
  public.apply_pipeline_manual_target_current(public.apply_tasks,public.apply_verified_profiles,public.apply_pipeline_settings,timestamptz),
  public.service_apply_exact_import(uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.service_apply_exact_import(uuid,text,text,jsonb) to service_role;
commit;
