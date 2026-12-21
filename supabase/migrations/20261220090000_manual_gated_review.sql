/* P4 — private manual capture and review-only approval for gated portals
   (Naukri, LinkedIn). Apply after 20261216090000_match_explanations.

   Gated postings are never fetched by the server and never enter an automatic
   submission path. The owner saves a direct posting link, supplies the details
   the portal hides, and may explicitly approve that one capture for manual
   review. The capture is private to its owner, is never added to the public
   feed, and can never be leased by a worker or submitted.

   A manual capture is materialised into apply_exact_postings with
   manual_source=true and a 'manual:<portal>' board key (a colon can never be
   produced by the Greenhouse importer's board validation), so it cannot
   collide with any Greenhouse row. Existing broad Naukri discovery keeps its
   own path: the new fences match only tasks that belong to a manual-capture
   approval (apply_pipeline_is_manual_task), never every Naukri/LinkedIn URL. */

begin;

/* --- 1. Manual capture table ------------------------------------------- */

create table if not exists public.apply_manual_captures (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  portal text not null check (portal in ('linkedin','naukri')),
  external_id text not null,
  job_url text not null,
  title text not null check (char_length(title) between 1 and 500),
  company text not null check (char_length(company) between 1 and 500),
  location text not null default '' check (char_length(location) <= 500),
  country text check (country is null or char_length(country) between 1 and 100),
  description text not null default '' check (char_length(description) <= 50000),
  posted_at timestamptz,
  salary jsonb,
  remote boolean not null default false,
  version integer not null default 1 check (version > 0),
  saved_at timestamptz not null default clock_timestamp(),
  updated_at timestamptz not null default clock_timestamp(),
  unique (user_id, portal, external_id),
  unique (id, user_id)
);
alter table public.apply_manual_captures enable row level security;
revoke all on table public.apply_manual_captures from public,anon,authenticated,service_role;

/* Existing EU/US rows default to false and keep their generated region. */
alter table public.apply_exact_postings add column if not exists manual_source boolean not null default false;

/* --- 2. Identity helpers ------------------------------------------------ */

/* A gated posting is identified by portal + stable external id, exactly as
   the existing saved-link path canonicalises it. Only direct posting paths
   are accepted; tracking attributes are stripped, never stored. */
create or replace function public.apply_pipeline_manual_identity(p_url text)
returns jsonb language plpgsql immutable set search_path=pg_catalog as $$
declare v_url text:=btrim(coalesce(p_url,'')); v_path text; v_match text[];
begin
  if p_url is null or char_length(v_url)>2048 or v_url ~ '[[:space:][:cntrl:]\\]' then return null; end if;
  v_path:=split_part(split_part(v_url,'?',1),'#',1);
  v_match:=regexp_match(v_path,'^https://(?:www\.)?linkedin\.com(?::443)?/jobs/view/(?:[a-z0-9][a-z0-9-]*-)?([1-9][0-9]{0,19})/?$','i');
  if v_match is not null then
    return jsonb_build_object('portal','linkedin','externalId',v_match[1],'jobUrl','https://www.linkedin.com/jobs/view/'||v_match[1]);
  end if;
  v_match:=regexp_match(v_path,'^https://(?:www\.)?naukri\.com(?::443)?/(job-listings-[a-z0-9][a-z0-9-]*-([0-9]{8,20}))/?$','i');
  if v_match is not null then
    return jsonb_build_object('portal','naukri','externalId',v_match[2],'jobUrl','https://www.naukri.com/'||v_match[1]);
  end if;
  return null;
end $$;

/* True only for a task created by an exact approval of a manual capture.
   Broad-run Naukri/LinkedIn tasks have no exact approval and stay unaffected. */
create or replace function public.apply_pipeline_is_manual_task(p_task public.apply_tasks)
returns boolean language sql stable security definer set search_path=pg_catalog,public as $$
  select exists(
    select 1 from public.apply_runs r
    join public.apply_exact_approvals a on a.run_id=r.id and a.user_id=r.user_id
    join public.apply_exact_postings p on p.id=(a.request->>'postingId')::uuid and p.user_id=r.user_id
    where r.id=p_task.run_id and r.user_id=p_task.user_id and r.scope='exact' and p.manual_source)
$$;

/* --- 3. Capture JSON and job snapshot ----------------------------------- */

create or replace function public.apply_pipeline_manual_capture_json(p_row public.apply_manual_captures)
returns jsonb language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',p_row.id,'portal',p_row.portal,'jobUrl',p_row.job_url,
    'title',p_row.title,'company',p_row.company,'location',p_row.location,
    'country',p_row.country,'description',p_row.description,'postedAt',p_row.posted_at,
    'salary',p_row.salary,'remote',p_row.remote,'version',p_row.version,
    'savedAt',p_row.saved_at,'updatedAt',p_row.updated_at)
$$;

/* The job snapshot is derived from the owner's capture, never from a fetch.
   Only apply_pipeline_validate_job keys are present; provenance is derived
   from manual_source and surfaced by the preview response. */
create or replace function public.apply_pipeline_manual_capture_job(p_row public.apply_manual_captures)
returns jsonb language sql stable set search_path=pg_catalog as $$
  select jsonb_strip_nulls(jsonb_build_object(
    'jobUrl',p_row.job_url,'title',p_row.title,'company',p_row.company,
    'description',p_row.description,'location',p_row.location,
    'skills',public.apply_pipeline_learning_skills(coalesce(p_row.title,'')||' '||coalesce(p_row.description,'')),
    'country',p_row.country,'postedAt',p_row.posted_at,'remote',p_row.remote,
    'salary',case when p_row.salary is not null and public.apply_pipeline_job_salary(p_row.salary) then p_row.salary end,
    'source','manual_capture','externalId',p_row.external_id,'portal',p_row.portal))
$$;

/* --- 4. Capture RPCs ---------------------------------------------------- */

/* Save or update the owner's private capture. Re-saving the same posting
   updates the existing row in place (version bumps only on a material change);
   it never creates a duplicate capture or queues anything. */
create or replace function public.apply_pipeline_manual_capture_save(p_user uuid,p_args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_identity jsonb; v_portal text; v_external_id text; v_url text;
  v_title text; v_company text; v_location text; v_country text; v_description text;
  v_posted timestamptz; v_salary jsonb; v_remote boolean;
  v_row public.apply_manual_captures%rowtype; v_changed boolean;
begin
  if p_args is null or jsonb_typeof(p_args) is distinct from 'object'
    or not public.apply_pipeline_keys(p_args,array['url','title','company','location','country','description','postedAt','salary','remote','confirm'])
    or p_args->'confirm' is distinct from 'true'::jsonb then
    raise exception 'explicit capture confirmation required' using errcode='22023'; end if;
  if jsonb_typeof(p_args->'url') is distinct from 'string' then raise exception 'direct posting link required' using errcode='22023'; end if;
  v_identity:=public.apply_pipeline_manual_identity(p_args->>'url');
  if v_identity is null then raise exception 'direct HTTPS LinkedIn or Naukri posting required' using errcode='22023'; end if;
  v_portal:=v_identity->>'portal'; v_external_id:=v_identity->>'externalId'; v_url:=v_identity->>'jobUrl';

  if jsonb_typeof(p_args->'title') is distinct from 'string' or char_length(btrim(p_args->>'title')) not between 1 and 500 then
    raise exception 'a title is required for the capture' using errcode='22023'; end if;
  if jsonb_typeof(p_args->'company') is distinct from 'string' or char_length(btrim(p_args->>'company')) not between 1 and 500 then
    raise exception 'an employer is required for the capture' using errcode='22023'; end if;
  v_title:=btrim(p_args->>'title'); v_company:=btrim(p_args->>'company');
  if (p_args ? 'location' and jsonb_typeof(p_args->'location') not in ('string','null'))
    or (p_args ? 'country' and jsonb_typeof(p_args->'country') not in ('string','null'))
    or (p_args ? 'description' and jsonb_typeof(p_args->'description') not in ('string','null')) then
    raise exception 'invalid capture text' using errcode='22023'; end if;
  v_location:=coalesce(btrim(p_args->>'location'),'');
  v_country:=nullif(btrim(coalesce(p_args->>'country','')),'');
  v_description:=coalesce(p_args->>'description','');
  if char_length(v_location)>500 or char_length(coalesce(v_country,''))>100 or char_length(v_description)>50000 then
    raise exception 'capture details exceed safe limits' using errcode='22023'; end if;
  if p_args ? 'postedAt' and jsonb_typeof(p_args->'postedAt') <> 'null' then
    if jsonb_typeof(p_args->'postedAt') is distinct from 'string' or p_args->>'postedAt' !~ '^\d{4}-\d{2}-\d{2}T' then
      raise exception 'invalid posting date' using errcode='22023'; end if;
    begin v_posted:=(p_args->>'postedAt')::timestamptz; exception when others then raise exception 'invalid posting date' using errcode='22023'; end;
    if not isfinite(v_posted) then raise exception 'invalid posting date' using errcode='22023'; end if;
  end if;
  if p_args ? 'salary' and jsonb_typeof(p_args->'salary') <> 'null' then
    if not public.apply_pipeline_job_salary(p_args->'salary') then raise exception 'invalid salary band' using errcode='22023'; end if;
    v_salary:=p_args->'salary';
  end if;
  if p_args ? 'remote' and jsonb_typeof(p_args->'remote') <> 'null' then
    if jsonb_typeof(p_args->'remote') is distinct from 'boolean' then raise exception 'invalid remote flag' using errcode='22023'; end if;
    v_remote:=p_args->>'remote'='true';
  else v_remote:=false; end if;

  if not coalesce(public.service_apply_agent_has_access(p_user),false) then raise exception 'not entitled' using errcode='42501'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,6111404));
  select * into v_row from public.apply_manual_captures where user_id=p_user and portal=v_portal and external_id=v_external_id for update;
  if not found then
    insert into public.apply_manual_captures(user_id,portal,external_id,job_url,title,company,location,country,description,posted_at,salary,remote)
      values(p_user,v_portal,v_external_id,v_url,v_title,v_company,v_location,v_country,v_description,v_posted,v_salary,v_remote)
      returning * into v_row;
  else
    v_changed:=(v_row.title is distinct from v_title or v_row.company is distinct from v_company or v_row.location is distinct from v_location
      or v_row.country is distinct from v_country or v_row.description is distinct from v_description or v_row.posted_at is distinct from v_posted
      or v_row.salary is distinct from v_salary or v_row.remote is distinct from v_remote);
    update public.apply_manual_captures set title=v_title,company=v_company,location=v_location,country=v_country,description=v_description,
      posted_at=v_posted,salary=v_salary,remote=v_remote,version=version+case when v_changed then 1 else 0 end,updated_at=clock_timestamp()
      where id=v_row.id returning * into v_row;
  end if;
  return jsonb_build_object('capture',public.apply_pipeline_manual_capture_json(v_row));
end $$;

/* Internal: materialise an owner's capture into the exact-posting snapshot
   table with manual_source=true. Shared by the authenticated preview path and
   the service-role wrapper so there is one upsert and one stale-approval rule. */
create or replace function public.apply_pipeline_manual_materialize(p_user uuid,p_capture public.apply_manual_captures)
returns public.apply_exact_postings language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_job jsonb; v_post public.apply_exact_postings%rowtype; v_board text:='manual:'||p_capture.portal;
begin
  if p_capture.user_id is distinct from p_user then raise exception 'manual capture not found' using errcode='P0002'; end if;
  v_job:=public.apply_pipeline_manual_capture_job(p_capture);
  if not coalesce(public.apply_pipeline_validate_job(v_job),false) then raise exception 'invalid manual capture' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,6111404));
  insert into public.apply_exact_postings(user_id,board,external_id,job,manual_source) values(p_user,v_board,p_capture.external_id,v_job,true)
    on conflict(user_id,region,board,external_id) do update set job=excluded.job,imported_at=excluded.imported_at,manual_source=true,
      version=apply_exact_postings.version+(apply_exact_postings.job is distinct from excluded.job)::integer returning * into v_post;
  update public.apply_tasks t set status='waiting_review',reason='exact_approval_stale',lease_until=null,lease_nonce=null,
    lease_version=t.lease_version+1,claimed_by=null,updated_at=clock_timestamp()
    from public.apply_exact_approvals a where a.run_id=t.run_id and t.user_id=p_user and a.user_id=p_user
    and a.request->>'postingId'=v_post.id::text and (a.request->>'version')::integer<>v_post.version
    and t.status in ('queued','in_progress','waiting_answer','waiting_login','waiting_review','manual_actionable','waiting_match_answer')
    and not exists(select 1 from public.apply_submission_reservations s where s.task_id=t.id);
  return v_post;
end $$;

/* Service-role mirror of service_apply_exact_import for gated captures. */
create or replace function public.service_apply_manual_capture_import(p_user uuid,p_capture_id uuid)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_capture public.apply_manual_captures%rowtype; v_post public.apply_exact_postings%rowtype;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' or not coalesce(public.service_apply_agent_has_access(p_user),false) then
    raise exception 'not entitled' using errcode='42501'; end if;
  select * into v_capture from public.apply_manual_captures where id=p_capture_id and user_id=p_user;
  if not found then raise exception 'manual capture not found' using errcode='P0002'; end if;
  v_post:=public.apply_pipeline_manual_materialize(p_user,v_capture);
  return jsonb_build_object('id',v_post.id,'version',v_post.version);
end $$;

/* --- 5. Dispatcher guards ----------------------------------------------- */

create or replace function pg_temp.p4_guard(target regprocedure, old_part text, new_part text)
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
  raise exception 'manual capture policy requires the expected % body at: %',target,left(old_part,100);
end $$;

/* exact_action: reject auto mode for a manual capture before anything else. */
select pg_temp.p4_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$    if p_args->>'mode'='auto' and exists(select 1 from public.apply_exact_postings p where p.user_id=p_user and p.id=(p_args->>'postingId')::uuid and p.region='eu') then
      raise exception 'EU postings require explicit manual review' using errcode='42501'; end if;$was$,
  $now$    if p_args->>'mode'='auto' and exists(select 1 from public.apply_exact_postings p where p.user_id=p_user and p.id=(p_args->>'postingId')::uuid and (p.region='eu' or p.manual_source)) then
      raise exception 'manual postings require explicit manual review' using errcode='42501'; end if;$now$);

/* exact_action: manual captures never become auto-allowed. */
select pg_temp.p4_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$v_auto:=v_post.region='us' and v_settings.data->>'autoSubmit'='true' and public.apply_pipeline_auto_site(v_post.job)='greenhouse'$was$,
  $now$v_auto:=v_post.region='us' and not v_post.manual_source and v_settings.data->>'autoSubmit'='true' and public.apply_pipeline_auto_site(v_post.job)='greenhouse'$now$);

/* exact_action: report the manual review policy and provenance to the UI. */
select pg_temp.p4_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$'autoAllowed',v_auto is true,'reviewPolicy',case when v_post.region='eu' then 'manual_only' else 'scoped' end,'needsExactSwitch',not v_exact_only,'bindingId',v_binding.id);$was$,
  $now$'autoAllowed',v_auto is true,'reviewPolicy',case when v_post.region='eu' or v_post.manual_source then 'manual_only' else 'scoped' end,'needsExactSwitch',not v_exact_only,'bindingId',v_binding.id,
      'provenance',case when v_post.manual_source then 'user_provided' else 'provider_verified' end);$now$);

/* exact_action: a gated capture is owner-provided and does not age out like a
   provider snapshot; preview still requires current profile/settings revisions. */
select pg_temp.p4_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$      elsif v_post.imported_at<v_now-interval '1 day' then v_reason:='refresh_posting_required';$was$,
  $now$      elsif not v_post.manual_source and v_post.imported_at<v_now-interval '1 day' then v_reason:='refresh_posting_required';$now$);

/* exact_action: the learning gate guards autonomy and auto-submission. A
   manual capture can never be auto-submitted (v_auto stays false), so its
   review-only approval does not depend on that gate; the factual matcher
   above still decides eligible/needs-review/rejected. */
select pg_temp.p4_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$      if not public.apply_pipeline_learning_safe(v_task,v_profile,v_settings,v_now) then v_reason:='additional_factual_review_required';$was$,
  $now$      if not v_post.manual_source and not public.apply_pipeline_learning_safe(v_task,v_profile,v_settings,v_now) then v_reason:='additional_factual_review_required';$now$);

/* exact_action: re-approval matches the same manual posting by its canonical
   portal identity, not only by job_key. */
select pg_temp.p4_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$  select * into v_previous from public.apply_tasks t where v_post.region<>'eu' and t.user_id=p_user
    and (t.job_key=v_task.job_key or public.apply_pipeline_exact_identity(t.job->>'jobUrl')=public.apply_pipeline_exact_identity(v_post.job->>'jobUrl'))
    order by t.id limit 1 for update;$was$,
  $now$  select * into v_previous from public.apply_tasks t where v_post.region<>'eu' and t.user_id=p_user
    and (t.job_key=v_task.job_key or public.apply_pipeline_exact_identity(t.job->>'jobUrl')=public.apply_pipeline_exact_identity(v_post.job->>'jobUrl')
      or (v_post.manual_source and public.apply_pipeline_manual_identity(t.job->>'jobUrl')=public.apply_pipeline_manual_identity(v_post.job->>'jobUrl')))
    order by t.id limit 1 for update;$now$);
select pg_temp.p4_guard('public.apply_pipeline_exact_action(uuid,text,jsonb)',
  $was$    or exists(select 1 from public.apply_tasks t where t.user_id=p_user and t.id<>v_previous.id
      and public.apply_pipeline_exact_identity(t.job->>'jobUrl')=public.apply_pipeline_exact_identity(v_post.job->>'jobUrl'))$was$,
  $now$    or exists(select 1 from public.apply_tasks t where t.user_id=p_user and t.id<>v_previous.id
      and (public.apply_pipeline_exact_identity(t.job->>'jobUrl')=public.apply_pipeline_exact_identity(v_post.job->>'jobUrl')
        or (v_post.manual_source and public.apply_pipeline_manual_identity(t.job->>'jobUrl')=public.apply_pipeline_manual_identity(v_post.job->>'jobUrl'))))$now$);

/* pre_learning: never lease a manual-capture task. */
select pg_temp.p4_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$        and not public.apply_pipeline_is_eu_job(t.job) and (t.status='queued' or t.status='in_progress' and t.lease_until<=v_now)$was$,
  $now$        and not public.apply_pipeline_is_eu_job(t.job) and not public.apply_pipeline_is_manual_task(t) and (t.status='queued' or t.status='in_progress' and t.lease_until<=v_now)$now$);

/* pre_learning: never reserve a manual-capture task even if a worker presents a lease. */
select pg_temp.p4_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$    when 'submission.reserve' then
      if not public.apply_pipeline_exact_current(v_task,v_now) then raise exception 'exact approval is stale' using errcode='40001'; end if;$was$,
  $now$    when 'submission.reserve' then
      if public.apply_pipeline_is_manual_task(v_task) then raise exception 'manual review postings have no automated submission' using errcode='42501'; end if;
      if not public.apply_pipeline_exact_current(v_task,v_now) then raise exception 'exact approval is stale' using errcode='40001'; end if;$now$);

/* pre_learning: no retry_login/open_question/check_session request on a manual-capture task. */
select pg_temp.p4_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$          and not public.apply_pipeline_is_eu_job(t.job) and public.apply_pipeline_validate_job(t.job) and ($was$,
  $now$          and not public.apply_pipeline_is_eu_job(t.job) and not public.apply_pipeline_is_manual_task(t) and public.apply_pipeline_validate_job(t.job) and ($now$);

/* pre_learning: no retry_login/open_question/check_session claim on a manual-capture task. */
select pg_temp.p4_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$        select * into v_task from public.apply_tasks t where not public.apply_pipeline_is_eu_job(t.job) and t.id=v_command.task_id and t.user_id=p_user and t.target_binding_id=p_binding$was$,
  $now$        select * into v_task from public.apply_tasks t where not public.apply_pipeline_is_eu_job(t.job) and not public.apply_pipeline_is_manual_task(t) and t.id=v_command.task_id and t.user_id=p_user and t.target_binding_id=p_binding$now$);

/* pre_learning: a manual-capture task has no automated lease at all. */
select pg_temp.p4_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$if p_action<>'submission.finish' and public.apply_pipeline_is_eu_job(v_task.job) then raise exception 'EU task has no automated lease' using errcode='42501'; end if;$was$,
  $now$if p_action<>'submission.finish' and (public.apply_pipeline_is_eu_job(v_task.job) or public.apply_pipeline_is_manual_task(v_task)) then raise exception 'manual review task has no automated lease' using errcode='42501'; end if;$now$);

/* pre_learning: a manual-capture task cannot record submitted evidence. */
select pg_temp.p4_guard('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)',
  $was$        if public.apply_pipeline_is_eu_job(v_task.job) then raise exception 'EU navigation is not submission evidence' using errcode='42501'; end if;$was$,
  $now$        if public.apply_pipeline_is_eu_job(v_task.job) or public.apply_pipeline_is_manual_task(v_task) then raise exception 'manual review is not submission evidence' using errcode='42501'; end if;$now$);

/* apply_pipeline_action wrapper: manual-capture tasks earn no receipt, learning or grant. */
select pg_temp.p4_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$  if p_action in ('learning.manual_report','learning.grant','tasks.decide','submission.reserve') and public.apply_pipeline_is_eu_job(v_task.job) then
    raise exception 'EU navigation confers no submission or autonomy credit' using errcode='42501'; end if;$was$,
  $now$  if p_action in ('learning.manual_report','learning.grant','tasks.decide','submission.reserve') and public.apply_pipeline_is_eu_job(v_task.job) then
    raise exception 'EU navigation confers no submission or autonomy credit' using errcode='42501'; end if;
  if p_action in ('learning.feedback','learning.question','learning.manual_report','learning.grant','tasks.decide','submission.reserve') and public.apply_pipeline_is_manual_task(v_task) then
    raise exception 'manual review confers no submission or autonomy credit' using errcode='42501'; end if;$now$);

/* apply_pipeline_action wrapper: opening a manual-capture task observes nothing. */
select pg_temp.p4_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$    if found and public.apply_pipeline_is_eu_job(v_task.job) then raise exception 'EU navigation does not observe submissions' using errcode='42501'; end if;$was$,
  $now$    if found and (public.apply_pipeline_is_eu_job(v_task.job) or public.apply_pipeline_is_manual_task(v_task)) then raise exception 'manual review does not observe submissions' using errcode='42501'; end if;$now$);

/* apply_pipeline_action wrapper: manual-open command accepts only the exact task id. */
select pg_temp.p4_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$  if p_action='commands.request' then
    if p_args->>'type' is distinct from 'open_manual' or not public.apply_pipeline_keys(p_args->'args',array['taskId']) then raise exception 'invalid manual command' using errcode='22023'; end if;$was$,
  $now$  if p_action='commands.request' then
    if p_args->>'type' is distinct from 'open_manual' or not public.apply_pipeline_keys(p_args->'args',array['taskId']) then raise exception 'invalid manual command' using errcode='22023'; end if;
    if p_args->'args' is distinct from jsonb_build_object('taskId',p_args->'args'->>'taskId') then raise exception 'manual command accepts only the task id' using errcode='22023'; end if;$now$);

/* apply_pipeline_action wrapper: a manual-capture task is not an open_manual target (request side). */
select pg_temp.p4_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$      and public.apply_pipeline_validate_job(t.job) and public.apply_pipeline_manual_target_current(t,v_profile,v_settings,v_now)
      and exists(select 1 from public.apply_runs r where r.id=t.run_id and r.user_id=p_user and r.status<>'cancelled')$was$,
  $now$      and public.apply_pipeline_validate_job(t.job) and not public.apply_pipeline_is_manual_task(t) and public.apply_pipeline_manual_target_current(t,v_profile,v_settings,v_now)
      and exists(select 1 from public.apply_runs r where r.id=t.run_id and r.user_id=p_user and r.status<>'cancelled')$now$);

/* apply_pipeline_action wrapper: a manual-capture task is not an open_manual target (claim side). */
select pg_temp.p4_guard('public.apply_pipeline_action(uuid,uuid,text,jsonb)',
  $was$        and v_command.profile_revision=v_profile.revision and v_command.settings_revision=v_settings.revision and public.apply_pipeline_validate_job(t.job)
        and public.apply_pipeline_manual_target_current(t,v_profile,v_settings,v_now)$was$,
  $now$        and v_command.profile_revision=v_profile.revision and v_command.settings_revision=v_settings.revision and public.apply_pipeline_validate_job(t.job)
        and not public.apply_pipeline_is_manual_task(t) and public.apply_pipeline_manual_target_current(t,v_profile,v_settings,v_now)$now$);

drop function pg_temp.p4_guard(regprocedure,text,text);

/* learning auto target: a manual capture is never an automatic target. */
create or replace function public.apply_pipeline_learning_auto_target(p_task public.apply_tasks)
returns boolean language sql stable set search_path=pg_catalog,public as $$
  select public.apply_pipeline_auto_site(p_task.job) is not null and not public.apply_pipeline_is_manual_task(p_task)
    and exists(select 1 from public.apply_runs r where r.id=p_task.run_id and r.user_id=p_task.user_id and r.mode='auto' and r.status<>'cancelled')
$$;

/* --- 6. Authenticated entry point -------------------------------------- */

create or replace function public.my_apply_pipeline_action(p_action text,p_args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_user uuid:=auth.uid(); v_result jsonb; v_agents jsonb; v_capture public.apply_manual_captures%rowtype; v_post public.apply_exact_postings%rowtype;
begin
  if v_user is null or coalesce(auth.jwt()->>'role','')<>'authenticated' then raise exception 'authentication required' using errcode='42501'; end if;
  if p_action in ('exact.preview','exact.switch','exact.queue') then return public.apply_pipeline_exact_action(v_user,p_action,p_args); end if;
  if p_action in ('feed.shortlist','feed.review.list','feed.review.save') then
    if not exists(select 1 from auth.users where id=v_user) then raise exception 'authentication required' using errcode='42501'; end if;
    if p_action='feed.review.save' then
      if not public.apply_pipeline_keys(p_args,array['url']) or jsonb_typeof(p_args->'url') is distinct from 'string' then
        raise exception 'invalid args' using errcode='22023';
      end if;
    elsif p_args is distinct from '{}'::jsonb then raise exception 'invalid args' using errcode='22023'; end if;
    if p_action='feed.review.list' then
      select jsonb_build_object('items',coalesce(jsonb_agg(public.apply_pipeline_feed_review_json(s) order by s.saved_at desc,s.id),'[]'))
        into v_result from public.apply_feed_review_saves s where s.user_id=v_user;
      return v_result;
    end if;
    if not public.service_apply_agent_has_access(v_user) then raise exception 'not entitled' using errcode='42501'; end if;
    if p_action='feed.shortlist' then return public.apply_pipeline_feed_shortlist(v_user); end if;
    return public.apply_pipeline_feed_review_save(v_user,p_args->>'url');
  end if;
  if p_action in ('manual.list','manual.get','manual.save','manual.preview') then
    if not exists(select 1 from auth.users where id=v_user) then raise exception 'authentication required' using errcode='42501'; end if;
    if p_action='manual.list' then
      if p_args is distinct from '{}'::jsonb then raise exception 'invalid args' using errcode='22023'; end if;
      select jsonb_build_object('captures',coalesce(jsonb_agg(public.apply_pipeline_manual_capture_json(c) order by c.updated_at desc,c.id),'[]'))
        into v_result from public.apply_manual_captures c where c.user_id=v_user;
      return v_result;
    end if;
    /* Owners can still read their private captures after access expires. */
    if p_action='manual.get' then
      if not public.apply_pipeline_keys(p_args,array['captureId']) or jsonb_typeof(p_args->'captureId') is distinct from 'string' then
        raise exception 'invalid args' using errcode='22023'; end if;
      select * into v_capture from public.apply_manual_captures c where c.id=(p_args->>'captureId')::uuid and c.user_id=v_user;
      if not found then raise exception 'manual capture not found' using errcode='P0002'; end if;
      return jsonb_build_object('capture',public.apply_pipeline_manual_capture_json(v_capture));
    end if;
    if not public.service_apply_agent_has_access(v_user) then raise exception 'not entitled' using errcode='42501'; end if;
    if p_action='manual.save' then
      if not public.apply_pipeline_keys(p_args,array['url','title','company','location','country','description','postedAt','salary','remote','confirm']) then
        raise exception 'invalid args' using errcode='22023'; end if;
      return public.apply_pipeline_manual_capture_save(v_user,p_args);
    end if;
    /* manual.preview: materialise the owner's capture into an exact posting
       snapshot, then reuse the exact preview path so matching, revision
       checks and the manual-only policy are identical to every other review. */
    if not public.apply_pipeline_keys(p_args,array['captureId','bindingId']) or jsonb_typeof(p_args->'captureId') is distinct from 'string'
      or jsonb_typeof(p_args->'bindingId') is distinct from 'string' then
      raise exception 'invalid args' using errcode='22023'; end if;
    select * into v_capture from public.apply_manual_captures c where c.id=(p_args->>'captureId')::uuid and c.user_id=v_user;
    if not found then raise exception 'manual capture not found' using errcode='P0002'; end if;
    v_post:=public.apply_pipeline_manual_materialize(v_user,v_capture);
    return public.apply_pipeline_exact_action(v_user,'exact.preview',jsonb_build_object('postingId',v_post.id,'bindingId',p_args->>'bindingId'));
  end if;
  v_result:=public.apply_pipeline_action(v_user,null,p_action,p_args);
  if p_action='agent.list' then
    select coalesce(jsonb_agg(a.value||jsonb_build_object('exact_only',exists(select 1 from public.apply_exact_bindings b where b.binding_id=(a.value->>'binding_id')::uuid)) order by a.n),'[]')
      into v_agents from jsonb_array_elements(v_result->'agents') with ordinality a(value,n);
    return jsonb_set(v_result,'{agents}',v_agents);
  end if;
  return v_result;
end $$;

/* --- 7. Privileges ------------------------------------------------------ */

revoke all on function public.apply_pipeline_manual_identity(text),public.apply_pipeline_is_manual_task(public.apply_tasks),
  public.apply_pipeline_manual_capture_json(public.apply_manual_captures),public.apply_pipeline_manual_capture_job(public.apply_manual_captures),
  public.apply_pipeline_manual_capture_save(uuid,jsonb),public.apply_pipeline_manual_materialize(uuid,public.apply_manual_captures),
  public.service_apply_manual_capture_import(uuid,uuid)
  from public,anon,authenticated,service_role;
revoke all on function public.my_apply_pipeline_action(text,jsonb) from public,anon,service_role;
grant execute on function public.my_apply_pipeline_action(text,jsonb) to authenticated;
grant execute on function public.service_apply_manual_capture_import(uuid,uuid) to service_role;

commit;
