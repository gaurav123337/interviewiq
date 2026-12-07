/* Exact posting approvals share the established worker lease and receipt path.
   Neither imported snapshots nor exact runs authorize the broad scanner. */
begin;

alter table public.apply_runs add column if not exists scope text not null default 'broad' check (scope in ('broad','exact'));

create table if not exists public.apply_exact_postings (
  id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id) on delete cascade,
  board text not null, external_id text not null, version integer not null default 1,
  job jsonb not null, imported_at timestamptz not null default clock_timestamp(),
  unique(user_id,board,external_id)
);
create table if not exists public.apply_exact_bindings (
  binding_id uuid primary key references public.apply_agent_bindings(id) on delete cascade
);
create table if not exists public.apply_exact_approvals (
  user_id uuid not null references auth.users(id) on delete cascade,
  approval_id uuid not null, request jsonb not null, run_id uuid not null,
  primary key(user_id,approval_id), foreign key(run_id,user_id) references public.apply_runs(id,user_id) on delete cascade
);
alter table public.apply_exact_postings enable row level security;
alter table public.apply_exact_bindings enable row level security;
alter table public.apply_exact_approvals enable row level security;
revoke all on public.apply_exact_postings,public.apply_exact_bindings,public.apply_exact_approvals from public,anon,authenticated,service_role;

create or replace function public.apply_pipeline_exact_identity(p_url text)
returns text language sql immutable set search_path=pg_catalog as $$
  select lower((regexp_match(p_url,'^https://(?:job-)?boards\.greenhouse\.io(?::443)?/([a-z0-9_-]{1,100}/jobs/[1-9][0-9]{0,14})/?(?:[?#].*)?$','i'))[1])
$$;

/* Match the worker's compact JSON key without changing spaces inside values. */
create or replace function public.apply_pipeline_exact_key(p_value jsonb)
returns text language plpgsql immutable set search_path=pg_catalog,public as $$
begin
  if jsonb_typeof(p_value)<>'array' then return p_value::text; end if;
  return '['||coalesce((select string_agg(public.apply_pipeline_exact_key(value),',' order by n)
    from jsonb_array_elements(p_value) with ordinality as v(value,n)),'')||']';
end $$;

create or replace function public.service_apply_exact_import(p_user uuid,p_board text,p_external_id text,p_job jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_post public.apply_exact_postings%rowtype; v_job jsonb;
begin
  if coalesce(auth.jwt()->>'role','')<>'service_role' or not coalesce(public.service_apply_agent_has_access(p_user),false) then
    raise exception 'not entitled' using errcode='42501';
  end if;
  v_job:=jsonb_strip_nulls(p_job)||jsonb_build_object('skills',public.apply_pipeline_learning_skills(coalesce(p_job->>'title','')||' '||coalesce(p_job->>'description','')));
  if p_board is null or p_board !~ '^[a-z0-9_-]{1,100}$' or p_external_id is null or p_external_id !~ '^[1-9][0-9]{0,14}$'
    or p_job->>'source' is distinct from 'greenhouse' or p_job->>'externalId' is distinct from p_external_id
    or public.apply_pipeline_exact_identity(v_job->>'jobUrl') is distinct from p_board||'/jobs/'||p_external_id
    or not coalesce(public.apply_pipeline_validate_job(v_job),false) then raise exception 'invalid exact posting' using errcode='22023'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,6111404));
  insert into public.apply_exact_postings(user_id,board,external_id,job) values(p_user,p_board,p_external_id,v_job)
    on conflict(user_id,board,external_id) do update set job=excluded.job,imported_at=excluded.imported_at,
      version=apply_exact_postings.version+(apply_exact_postings.job is distinct from excluded.job)::integer returning * into v_post;
  update public.apply_tasks t set status='waiting_review',reason='exact_approval_stale',lease_until=null,lease_nonce=null,
    lease_version=t.lease_version+1,claimed_by=null,updated_at=clock_timestamp()
    from public.apply_exact_approvals a where a.run_id=t.run_id and t.user_id=p_user and a.user_id=p_user
    and a.request->>'postingId'=v_post.id::text and (a.request->>'version')::integer<>v_post.version
    and t.status in ('queued','in_progress','waiting_answer','waiting_login','waiting_review','manual_actionable','waiting_match_answer')
    and not exists(select 1 from public.apply_submission_reservations s where s.task_id=t.id);
  return jsonb_build_object('id',v_post.id,'version',v_post.version);
end $$;

/* Answer changes may requeue legacy tasks. An exact approval doesn't expand
   to a different answer bank or posting snapshot without another approval. */
create or replace function public.apply_pipeline_exact_current(p_task public.apply_tasks,p_now timestamptz)
returns boolean language sql stable set search_path=pg_catalog,public as $$
  select not exists(select 1 from public.apply_runs r where r.id=p_task.run_id and r.scope='exact')
    or exists(select 1 from public.apply_exact_approvals a join public.apply_exact_postings p on p.id=(a.request->>'postingId')::uuid and p.user_id=a.user_id
      where a.run_id=p_task.run_id and a.user_id=p_task.user_id and p.version=(a.request->>'version')::integer
        and p.imported_at>=p_now-interval '1 day' and (a.request->>'answersRevision')::integer=p_task.answers_revision)
$$;

create or replace function public.apply_pipeline_exact_action(p_user uuid,p_action text,p_args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
  v_post public.apply_exact_postings%rowtype; v_profile public.apply_verified_profiles%rowtype; v_settings public.apply_pipeline_settings%rowtype;
  v_binding public.apply_agent_bindings%rowtype; v_task public.apply_tasks%rowtype; v_run public.apply_runs%rowtype; v_approval public.apply_exact_approvals%rowtype;
  v_now timestamptz; v_match jsonb; v_requirements jsonb; v_decision jsonb; v_similarity jsonb; v_confirmed jsonb:='[]'; v_matches jsonb:='[]'; v_missing jsonb:='[]';
  v_portal text; v_state text:='needs_review'; v_reason text; v_auto boolean:=false; v_mode text; v_exact_only boolean; v_previous public.apply_tasks%rowtype;
begin
  if not coalesce(public.apply_pipeline_keys(p_args,case p_action
    when 'exact.preview' then array['postingId','bindingId']
    when 'exact.switch' then array['bindingId','confirm']
    when 'exact.queue' then array['postingId','version','bindingId','profileRevision','settingsRevision','answersRevision','mode','approvalId','confirm']
    else null end),false) then raise exception 'invalid exact action' using errcode='22023'; end if;
  select * into v_binding from public.apply_agent_bindings where id=(p_args->>'bindingId')::uuid and user_id=p_user and revoked_at is null for update;
  if not found then raise exception 'binding not found' using errcode='P0002'; end if;
  perform pg_advisory_xact_lock(hashtextextended(p_user::text,6111404));
  v_now:=clock_timestamp();
  if not coalesce(public.service_apply_agent_has_access(p_user),false) then raise exception 'not entitled' using errcode='42501'; end if;
  select exists(select 1 from public.apply_exact_bindings where binding_id=v_binding.id) into v_exact_only;
  if p_action='exact.switch' then
    if p_args->'confirm' is distinct from 'true'::jsonb then raise exception 'explicit exact-only confirmation required' using errcode='22023'; end if;
    if exists(select 1 from public.apply_tasks t join public.apply_runs r on r.id=t.run_id where t.user_id=p_user and r.scope='broad' and t.target_binding_id=v_binding.id and r.status<>'cancelled'
      and t.status in ('queued','in_progress','submitting','waiting_answer','waiting_login','waiting_review','waiting_match_answer')) then
      raise exception 'resolve outstanding broad work before switching' using errcode='42501';
    end if;
    insert into public.apply_exact_bindings(binding_id) values(v_binding.id) on conflict do nothing;
    return jsonb_build_object('exactOnly',true);
  end if;
  if p_action='exact.queue' then
    if p_args->'confirm' is distinct from 'true'::jsonb or p_args->>'approvalId' is null or coalesce(p_args->>'mode','') not in ('review','auto') then
      raise exception 'explicit exact approval required' using errcode='22023';
    end if;
    select * into v_approval from public.apply_exact_approvals where user_id=p_user and approval_id=(p_args->>'approvalId')::uuid;
    if found then
      if v_approval.request is distinct from p_args then raise exception 'approval already used for a different request' using errcode='40001'; end if;
      select * into strict v_run from public.apply_runs where id=v_approval.run_id and user_id=p_user;
      return jsonb_build_object('run',to_jsonb(v_run)-'user_id');
    end if;
  end if;
  select * into v_post from public.apply_exact_postings where id=(p_args->>'postingId')::uuid and user_id=p_user;
  if not found then raise exception 'exact posting not found' using errcode='P0002'; end if;
  select * into v_profile from public.apply_verified_profiles where user_id=p_user for update;
  select * into v_settings from public.apply_pipeline_settings where user_id=p_user for update;
  v_requirements:=public.apply_pipeline_learning_requirements(v_post.job);
  if public.apply_pipeline_learning_scoped_fact(v_profile.facts->'skills',v_post.job,v_now) and public.apply_pipeline_strings(v_profile.facts->'skills'->'value',100,200) then
    select coalesce(jsonb_agg(public.apply_pipeline_learning_skill(s)),'[]') into v_confirmed from jsonb_array_elements_text(v_profile.facts->'skills'->'value') s;
  end if;
  select coalesce(jsonb_agg(g->'anyOf') filter(where exists(select 1 from jsonb_array_elements_text(g->'anyOf') s where v_confirmed ? s)),'[]'),
    coalesce(jsonb_agg(g->'anyOf') filter(where not exists(select 1 from jsonb_array_elements_text(g->'anyOf') s where v_confirmed ? s)),'[]')
    into v_matches,v_missing from jsonb_array_elements(v_requirements) g;
  v_portal:=public.apply_pipeline_job_context(v_post.job)->>'portal';
  v_similarity:=public.apply_pipeline_learning_similarity(v_post.job,v_requirements);
  if v_profile.user_id is null or v_settings.user_id is null then
    v_reason:='confirmed_profile_required';
  else
    v_match:=public.apply_pipeline_match(v_profile.facts,v_settings.data,v_post.job,v_now);
    v_task.user_id:=p_user; v_task.job:=v_post.job; v_task.job_key:=public.apply_pipeline_job_key(v_post.job->>'jobUrl');
    v_task.profile_revision:=v_profile.revision; v_task.settings_revision:=v_settings.revision; v_task.answers_revision:=v_profile.answers_revision;
    v_decision:=jsonb_build_object('status','eligible_review','similarityKey',public.apply_pipeline_exact_key(v_similarity),'portal',v_portal,'codes','[]'::jsonb,'missingCore','[]'::jsonb,
      'reason','Confirmed match','requirements',v_requirements,'profileRevision',v_profile.revision,'settingsRevision',v_settings.revision,'jobUrl',v_post.job->>'jobUrl');
    v_task.match_decision:=v_decision;
    v_reason:=v_match->>'reason';
    if v_reason in ('role_filter','location_filter','country_filter','excluded_company','below_threshold') then v_state:='rejected';
    elsif v_reason is null then
      if not public.apply_pipeline_learning_safe(v_task,v_profile,v_settings,v_now) then v_reason:='additional_factual_review_required';
      elsif not v_profile.resume_approved then v_reason:='approved_resume_required';
      elsif v_post.imported_at<v_now-interval '1 day' then v_reason:='refresh_posting_required';
      else
        v_state:='shortlist';
        v_auto:=v_settings.data->>'autoSubmit'='true' and public.apply_pipeline_auto_site(v_post.job)='greenhouse'
          and exists(select 1 from public.apply_match_grants g where g.user_id=p_user and g.source='user' and g.revoked_at is null
            and g.profile_revision=v_profile.revision and g.settings_revision=v_settings.revision and g.similarity_key=public.apply_pipeline_exact_key(v_similarity)
            and g.portal=v_portal and g.granted_at<=v_now and g.expires_at>v_now and g.expires_at<=g.granted_at+interval '30 days');
      end if;
    end if;
  end if;
  if p_action='exact.preview' then
    return jsonb_build_object('id',v_post.id,'version',v_post.version,'job',v_post.job,'state',v_state,'score',v_match->'score','reason',v_reason,
      'matched',v_matches,'missing',v_missing,'profileRevision',v_profile.revision,'settingsRevision',v_settings.revision,'answersRevision',v_profile.answers_revision,
      'autoAllowed',v_auto,'needsExactSwitch',not v_exact_only,'bindingId',v_binding.id);
  end if;
  if (p_args->>'version')::integer is distinct from v_post.version or (p_args->>'profileRevision')::integer is distinct from v_profile.revision
    or (p_args->>'settingsRevision')::integer is distinct from v_settings.revision or (p_args->>'answersRevision')::integer is distinct from v_profile.answers_revision then
    raise exception 'revision conflict' using errcode='40001';
  end if;
  if not v_exact_only then raise exception 'switch this computer to exact-only first' using errcode='42501'; end if;
  if v_state<>'shortlist' or v_settings.data->>'enabled' is distinct from 'true' then raise exception 'current matching posting and enabled settings required' using errcode='42501'; end if;
  v_mode:=p_args->>'mode';
  if v_mode='auto' and not v_auto then raise exception 'current scoped autonomy grant required' using errcode='42501'; end if;
  select * into v_previous from public.apply_tasks t where t.user_id=p_user
    and (t.job_key=v_task.job_key or public.apply_pipeline_exact_identity(t.job->>'jobUrl')=public.apply_pipeline_exact_identity(v_post.job->>'jobUrl'))
    order by t.id limit 1 for update;
  if v_previous.id is not null and (v_previous.target_binding_id<>v_binding.id or v_previous.status not in ('waiting_review','cancelled')
    or not exists(select 1 from public.apply_runs r where r.id=v_previous.run_id and r.scope='exact')
    or exists(select 1 from public.apply_tasks t where t.user_id=p_user and t.id<>v_previous.id
      and public.apply_pipeline_exact_identity(t.job->>'jobUrl')=public.apply_pipeline_exact_identity(v_post.job->>'jobUrl'))
    or exists(select 1 from public.apply_submission_reservations s where s.task_id=v_previous.id)
    or exists(select 1 from public.apply_binding_commands c where c.user_id=p_user and c.type='open_manual'
      and c.args->>'taskId'=v_previous.id::text and c.status in ('queued','claimed','done'))) then
    raise exception 'this posting already has a task; inspect its timeline' using errcode='23505';
  end if;
  insert into public.apply_runs(user_id,binding_id,scope,mode,profile_revision,settings_revision,answers_revision,candidate_count,task_count)
    values(p_user,v_binding.id,'exact',v_mode,v_profile.revision,v_settings.revision,v_profile.answers_revision,1,1) returning * into v_run;
  insert into public.apply_tasks(user_id,run_id,target_binding_id,job_key,job,status,score,reason,profile_revision,settings_revision,answers_revision,match_decision)
    values(p_user,v_run.id,v_binding.id,coalesce(v_previous.job_key,v_task.job_key),v_post.job,case when v_mode='review' then 'waiting_review' else 'queued' end,(v_match->>'score')::integer,
      case when v_mode='review' then 'Manual review only; nothing was submitted.' else null end,v_profile.revision,v_settings.revision,v_profile.answers_revision,
      case when v_mode='review' then v_decision||jsonb_build_object('eligible',true,'score',(v_match->>'score')::integer,'answersRevision',v_profile.answers_revision,'decidedAt',v_now) else null end)
    on conflict(user_id,job_key) do update set run_id=excluded.run_id,job=excluded.job,status=excluded.status,score=excluded.score,reason=excluded.reason,
      profile_revision=excluded.profile_revision,settings_revision=excluded.settings_revision,answers_revision=excluded.answers_revision,match_decision=excluded.match_decision,
      lease_version=apply_tasks.lease_version+1,lease_until=null,lease_nonce=null,claimed_by=null,updated_at=v_now;
  if v_previous.id is not null then
    /* Fresh approval may replace only an untouched task, never an attempt. */
    update public.apply_runs set task_count=0 where id=v_previous.run_id;
    perform public.apply_pipeline_refresh_run(v_previous.run_id);
  end if;
  insert into public.apply_exact_approvals(user_id,approval_id,request,run_id) values(p_user,(p_args->>'approvalId')::uuid,p_args,v_run.id);
  return jsonb_build_object('run',to_jsonb(v_run)-'user_id');
end $$;

/* Extend the authenticated entry point, not the device action allowlist. */
create or replace function public.my_apply_pipeline_action(p_action text,p_args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare v_result jsonb; v_agents jsonb;
begin
  if auth.uid() is null or coalesce(auth.jwt()->>'role','')<>'authenticated' then raise exception 'authentication required' using errcode='42501'; end if;
  if p_action in ('exact.preview','exact.switch','exact.queue') then return public.apply_pipeline_exact_action(auth.uid(),p_action,p_args); end if;
  v_result:=public.apply_pipeline_action(auth.uid(),null,p_action,p_args);
  if p_action='agent.list' then
    select coalesce(jsonb_agg(a.value||jsonb_build_object('exact_only',exists(select 1 from public.apply_exact_bindings b where b.binding_id=(a.value->>'binding_id')::uuid)) order by a.n),'[]')
      into v_agents from jsonb_array_elements(v_result->'agents') with ordinality a(value,n);
    return jsonb_set(v_result,'{agents}',v_agents);
  end if;
  return v_result;
end $$;

/* The learning wrapper still calls the historical body for broad runs and
   claims. Apply the three scope guards to that installed body, preserving all
   other gates. Refuse drift instead of silently patching an unknown body. */
do $$
declare
  body text:=pg_get_functiondef('public.apply_pipeline_action_pre_learning(uuid,uuid,text,jsonb)'::regprocedure);
  original text[]:=array[
    $s$and exists(select 1 from public.apply_runs where user_id=p_user and binding_id=p_binding)
    and not exists(select 1 from public.apply_runs where user_id=p_user and binding_id=p_binding and created_at>v_now-interval '15 minutes')$s$,
    $s$when 'run.request' then
    v_limit:=least(v_limit,100);$s$,
    $s$if not public.apply_pipeline_validate_job(v_item) then continue; end if;
      v_match:=public.apply_pipeline_match$s$,
    $s$and (profile_revision<>v_profile.revision or settings_revision<>v_settings.revision or answers_revision<>v_profile.answers_revision);$s$,
    $s$case p_action
  when 'profile.get'$s$,
    $s$when 'submission.reserve' then
      if v_settings.data->>'enabled'<>'true'$s$
  ];
  patched text[]:=array[
    $s$and not exists(select 1 from public.apply_exact_bindings where binding_id=p_binding)
    and exists(select 1 from public.apply_runs where user_id=p_user and binding_id=p_binding and scope='broad')
    and not exists(select 1 from public.apply_runs where user_id=p_user and binding_id=p_binding and scope='broad' and created_at>v_now-interval '15 minutes')$s$,
    $s$when 'run.request' then
    if exists(select 1 from public.apply_exact_bindings where binding_id=v_binding.id) then raise exception 'this computer is set to exact postings only' using errcode='42501'; end if;
    v_limit:=least(v_limit,100);$s$,
    $s$if not public.apply_pipeline_validate_job(v_item) then continue; end if;
      if exists(select 1 from public.apply_tasks t join public.apply_runs r on r.id=t.run_id where t.user_id=p_user and r.scope='exact'
        and (t.job_key=public.apply_pipeline_job_key(v_item->>'jobUrl') or public.apply_pipeline_exact_identity(t.job->>'jobUrl')=public.apply_pipeline_exact_identity(v_item->>'jobUrl'))) then continue; end if;
      v_match:=public.apply_pipeline_match$s$,
    $s$and (profile_revision<>v_profile.revision or settings_revision<>v_settings.revision or answers_revision<>v_profile.answers_revision
        or not public.apply_pipeline_exact_current(apply_tasks,v_now));$s$,
    $s$if p_binding is not null and p_action in ('boards.list','jobs.list','boards.discover','jobs.ingest')
    and exists(select 1 from public.apply_exact_bindings where binding_id=p_binding) then
    if p_action='boards.list' then return jsonb_build_object('boards','[]'::jsonb); end if;
    if p_action='jobs.list' then return jsonb_build_object('jobs','[]'::jsonb,'publicFeedAvailable',false); end if;
    raise exception 'this computer is set to exact postings only' using errcode='42501';
  end if;
  case p_action
  when 'profile.get'$s$,
    $s$when 'submission.reserve' then
      if not public.apply_pipeline_exact_current(v_task,v_now) then raise exception 'exact approval is stale' using errcode='40001'; end if;
      if v_settings.data->>'enabled'<>'true'$s$
  ];
  i integer;
  crlf constant text:=chr(13)||chr(10);
  lf constant text:=chr(10);
begin
  /* The Management API preserves Windows checkout line endings in literals. */
  body:=replace(body,crlf,lf);
  for i in 1..cardinality(original) loop
    original[i]:=replace(original[i],crlf,lf);
    patched[i]:=replace(patched[i],crlf,lf);
    if strpos(body,patched[i])>0 then continue; end if;
    if (length(body)-length(replace(body,original[i],'')))/length(original[i])<>1 then raise exception 'exact scope requires the expected historical pipeline body (guard %)',i; end if;
    body:=replace(body,original[i],patched[i]);
  end loop;
  execute body;
end $$;

revoke all on function public.apply_pipeline_exact_identity(text),public.apply_pipeline_exact_key(jsonb),public.apply_pipeline_exact_current(public.apply_tasks,timestamptz),public.apply_pipeline_exact_action(uuid,text,jsonb),public.service_apply_exact_import(uuid,text,text,jsonb) from public,anon,authenticated,service_role;
grant execute on function public.service_apply_exact_import(uuid,text,text,jsonb) to service_role;
commit;
