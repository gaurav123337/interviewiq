/* Match public collector snapshots without arming the worker. Portal bookmarks
   are private links, not imported postings, queue items, or approvals. */
begin;

create table if not exists public.apply_feed_review_saves (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  portal text not null check (portal in ('linkedin','naukri')),
  external_id text not null,
  job_url text not null,
  saved_at timestamptz not null default clock_timestamp(),
  unique (user_id,portal,external_id)
);
alter table public.apply_feed_review_saves enable row level security;
revoke all on table public.apply_feed_review_saves from public,anon,authenticated,service_role;

/* Like exact.preview, derive the explanatory groups and ask the established
   matcher AND learning gate. This composite is never written or leased. */
create or replace function public.apply_pipeline_feed_match(p_profile public.apply_verified_profiles,
  p_settings public.apply_pipeline_settings,p_job jsonb,p_now timestamptz)
returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare
  v_task public.apply_tasks%rowtype;
  v_match jsonb:=public.apply_pipeline_match(p_profile.facts,p_settings.data,p_job,p_now);
  v_requirements jsonb:=public.apply_pipeline_learning_requirements(p_job);
  v_reason text:=v_match->>'reason'; v_state text:='needs_review';
  v_confirmed jsonb:='[]'; v_matched jsonb; v_missing jsonb;
begin
  if public.apply_pipeline_learning_scoped_fact(p_profile.facts->'skills',p_job,p_now)
    and public.apply_pipeline_strings(p_profile.facts->'skills'->'value',100,200) then
    select coalesce(jsonb_agg(public.apply_pipeline_learning_skill(s)),'[]') into v_confirmed
      from jsonb_array_elements_text(p_profile.facts->'skills'->'value') s;
  end if;
  select coalesce(jsonb_agg(g->'anyOf' order by n) filter(where v_confirmed ?| skills),'[]'),
    coalesce(jsonb_agg(g->'anyOf' order by n) filter(where not (v_confirmed ?| skills)),'[]')
  into v_matched,v_missing
  from jsonb_array_elements(v_requirements) with ordinality r(g,n),
    lateral (select array(select jsonb_array_elements_text(g->'anyOf')) skills) s;

  if v_reason in ('role_filter','location_filter','country_filter','excluded_company','below_threshold') then
    v_state:='rejected';
  elsif v_reason is null then
    v_task.user_id:=p_profile.user_id; v_task.job:=p_job;
    v_task.job_key:=public.apply_pipeline_job_key(p_job->>'jobUrl');
    v_task.profile_revision:=p_profile.revision; v_task.settings_revision:=p_settings.revision; v_task.answers_revision:=p_profile.answers_revision;
    v_task.match_decision:=jsonb_build_object('status','eligible_review','reason','Confirmed match','codes','[]'::jsonb,'missingCore','[]'::jsonb,
      'requirements',v_requirements,'profileRevision',p_profile.revision,'settingsRevision',p_settings.revision,'jobUrl',p_job->>'jobUrl',
      'portal',public.apply_pipeline_job_context(p_job)->>'portal',
      'similarityKey',public.apply_pipeline_exact_key(public.apply_pipeline_learning_similarity(p_job,v_requirements)));
    if not public.apply_pipeline_learning_safe(v_task,p_profile,p_settings,p_now) then v_reason:='additional_factual_review_required';
    elsif not p_profile.resume_approved then v_reason:='approved_resume_required';
    else v_state:='shortlist'; end if;
  end if;
  return jsonb_build_object('state',v_state,'score',v_match->'score','reason',v_reason,'matched',v_matched,'missing',v_missing);
end $$;

create or replace function public.apply_pipeline_feed_shortlist(p_user uuid)
returns jsonb language plpgsql stable set search_path=pg_catalog as $$
declare
  v_window constant integer:=100; v_card_limit constant integer:=30;
  v_now timestamptz:=statement_timestamp();
  v_profile public.apply_verified_profiles%rowtype; v_settings public.apply_pipeline_settings%rowtype;
  v_skills jsonb; v_roles jsonb; v_locations jsonb; v_response jsonb;
  v_row record; v_job jsonb; v_url text; v_identity text; v_salary jsonb; v_host text;
  v_seen text[]:='{}'; v_items jsonb[]:='{}'; v_items_json jsonb;
  v_scanned integer:=0; v_has_more boolean:=false;
begin
  select * into v_profile from public.apply_verified_profiles where user_id=p_user;
  select * into v_settings from public.apply_pipeline_settings where user_id=p_user;
  v_response:=jsonb_build_object('state','setup_required','scanned',0,'hasMore',false,
    'profileRevision',v_profile.revision,'settingsRevision',v_settings.revision,'items','[]'::jsonb);
  if to_regclass('public.jobs') is null then return v_response||'{"state":"unavailable"}'; end if;

  /* Never call settings.get, seed history, or infer evidence from a resume.
     As with the matcher, saved filters can substitute for role/location facts. */
  v_skills:=v_profile.facts->'skills';
  if v_profile.user_id is null or v_settings.user_id is null
    or not coalesce(public.apply_pipeline_validate_settings(v_settings.data),false)
    or v_skills ? 'scope' or not public.apply_pipeline_learning_scoped_fact(v_skills,'{}',v_now)
    or not public.apply_pipeline_strings(v_skills->'value',100,200) then return v_response; end if;
  if not exists(select 1 from jsonb_array_elements_text(v_skills->'value') s where public.apply_pipeline_learning_skill(s)<>'') then return v_response; end if;
  v_roles:=v_settings.data->'roles'; v_locations:=v_settings.data->'locations';
  if v_roles='[]' and public.apply_pipeline_confirmed_fact(v_profile.facts->'role',v_now)
    and jsonb_typeof(v_profile.facts->'role'->'value')='string' then v_roles:=jsonb_build_array(v_profile.facts->'role'->'value'); end if;
  if v_locations='[]' and public.apply_pipeline_confirmed_fact(v_profile.facts->'locations',v_now)
    and public.apply_pipeline_strings(v_profile.facts->'locations'->'value',100,200) then v_locations:=v_profile.facts->'locations'->'value'; end if;
  if v_roles='[]' or v_locations='[]' or exists(select 1 from jsonb_array_elements_text(v_roles||v_locations) f where btrim(f)='') then return v_response; end if;

  /* Choose the recent public window before matching. Never give a legacy
     Greenhouse update stamp the sort order or meaning of a publication date. */
  for v_row in execute $q$
    select id,source,external_id,title,company,description,location,remote,url,meta,salary,
      case when isfinite(posted_at) and (source<>'greenhouse' or meta->>'postedAtSource'='first_published') then posted_at end as published_at
    from public.jobs
    where source in ('greenhouse','ashby','lever','workday','rss','remoteok')
    order by published_at desc nulls last, id limit $1
  $q$ using v_window+1 loop
    if v_scanned=v_window then v_has_more:=true; exit; end if;
    v_scanned:=v_scanned+1;
    /* Don't run the requirement parser on an oversized snapshot, or silently
       truncate it and lose an unverified requirement. */
    if char_length(v_row.description)>50000 or char_length(v_row.title)>500 then continue; end if;
    v_url:=public.apply_pipeline_job_key(v_row.url);
    if v_url is null then continue; end if;
    v_host:=public.apply_pipeline_host(v_url);
    if v_host ~ '(^|\.)(linkedin\.com|naukri\.com)$' then continue; end if;

    if v_row.source='greenhouse' then
      v_identity:=public.apply_pipeline_exact_identity(v_url);
      if v_identity is null then continue; end if;
      v_url:='https://'||v_host||'/'||v_identity;
      v_identity:='greenhouse:'||v_identity; -- same posting across the two ATS hosts
    else
      /* A collector label does not make an unrelated or login URL a posting.
         RSS has no single host, but can't attest a Greenhouse publish date. */
      if v_host in ('boards.greenhouse.io','job-boards.greenhouse.io')
        or v_row.source='ashby' and public.apply_pipeline_auto_site(jsonb_build_object('jobUrl',v_url)) is distinct from 'ashby'
        or v_row.source='lever' and v_url !~ '^https://jobs(\.eu)?\.lever\.co/[a-zA-Z0-9_-]+/[a-fA-F0-9]{8}(-[a-fA-F0-9]{4}){3}-[a-fA-F0-9]{12}(/apply)?(\?|$)'
        or v_row.source='workday' and v_url !~ '^https://[a-zA-Z0-9-]+\.wd[0-9]+\.myworkdayjobs\.com/([^/?]+/)+job/[^/?]'
        or v_row.source='remoteok' and v_url !~ '^https://remoteok\.com/remote-jobs/[^/?]+' then continue; end if;
      v_identity:=v_url;
    end if;
    if v_identity=any(v_seen) then continue; end if;
    v_salary:=case when jsonb_typeof(v_row.salary)='object' and coalesce(v_row.salary->>'source','posting')='posting' then v_row.salary-'source' end;
    v_job:=jsonb_strip_nulls(jsonb_build_object('jobUrl',v_url,'title',v_row.title,'company',v_row.company,
      'description',v_row.description,'location',coalesce(v_row.location,''),'remote',v_row.remote,'source',v_row.source,
      'externalId',v_row.external_id,'postedAt',v_row.published_at,
      'country',case when jsonb_typeof(v_row.meta->'country')='string' then v_row.meta->>'country' end,
      'salary',case when public.apply_pipeline_job_salary(v_salary) then v_salary end,
      'skills',public.apply_pipeline_learning_skills(v_row.title||' '||v_row.description)));
    if not coalesce(public.apply_pipeline_validate_job(v_job),false) then continue; end if;
    v_seen:=array_append(v_seen,v_identity);
    v_items:=array_append(v_items,jsonb_build_object('id',v_row.id::text,'job',v_job)||public.apply_pipeline_feed_match(v_profile,v_settings,v_job,v_now));
  end loop;

  select coalesce(jsonb_agg(item order by priority,score desc nulls last,n),'[]') into v_items_json from (
    select item,n,case item->>'state' when 'shortlist' then 1 when 'needs_review' then 2 else 3 end priority,(item->>'score')::integer score
    from unnest(v_items) with ordinality u(item,n) order by priority,score desc nulls last,n limit v_card_limit
  ) ranked;
  return v_response||jsonb_build_object('state','ready','scanned',v_scanned,'hasMore',v_has_more or cardinality(v_items)>v_card_limit,'items',v_items_json);
exception when undefined_table or undefined_column then
  return v_response||'{"state":"unavailable"}';
end $$;

create or replace function public.apply_pipeline_feed_review_json(p_row public.apply_feed_review_saves)
returns jsonb language sql stable set search_path=pg_catalog as $$
  select jsonb_build_object('id',p_row.id,'portal',p_row.portal,'jobUrl',p_row.job_url,'savedAt',p_row.saved_at)
$$;

create or replace function public.apply_pipeline_feed_review_save(p_user uuid,p_url text)
returns jsonb language plpgsql set search_path=pg_catalog as $$
declare
  v_url text:=btrim(p_url); v_match text[]; v_path text; v_portal text; v_external_id text;
  v_row public.apply_feed_review_saves%rowtype;
begin
  if p_url is null or char_length(p_url)>2048 or v_url ~ '[[:space:][:cntrl:]\\]' then
    raise exception 'direct HTTPS LinkedIn or Naukri posting required' using errcode='22023';
  end if;
  /* These paths contain the posting identity; no query/fragment is needed.
     Never resolve redirects, fetch, or store the pasted tracking attributes. */
  v_path:=split_part(split_part(v_url,'?',1),'#',1);
  v_match:=regexp_match(v_path,'^https://(?:www\.)?linkedin\.com(?::443)?/jobs/view/(?:[a-z0-9][a-z0-9-]*-)?([1-9][0-9]{0,19})/?$','i');
  if v_match is not null then
    v_portal:='linkedin'; v_external_id:=v_match[1]; v_url:='https://www.linkedin.com/jobs/view/'||v_external_id;
  else
    v_match:=regexp_match(v_path,'^https://(?:www\.)?naukri\.com(?::443)?/(job-listings-[a-z0-9][a-z0-9-]*-([0-9]{8,20}))/?$','i');
    if v_match is null then raise exception 'direct HTTPS LinkedIn or Naukri posting required' using errcode='22023'; end if;
    v_portal:='naukri'; v_external_id:=v_match[2]; v_url:='https://www.naukri.com/'||v_match[1];
  end if;
  insert into public.apply_feed_review_saves(user_id,portal,external_id,job_url) values(p_user,v_portal,v_external_id,v_url)
    on conflict(user_id,portal,external_id) do nothing returning * into v_row;
  if not found then
    select * into strict v_row from public.apply_feed_review_saves where user_id=p_user and portal=v_portal and external_id=v_external_id;
  end if;
  return jsonb_build_object('item',public.apply_pipeline_feed_review_json(v_row));
end $$;

/* Extend only the signed-in browser surface; keep the P0 exact routes and
   agent.list decoration. No changes to the device or service dispatchers. */
create or replace function public.my_apply_pipeline_action(p_action text,p_args jsonb default '{}')
returns jsonb language plpgsql security definer set search_path=pg_catalog as $$
declare v_user uuid:=auth.uid(); v_result jsonb; v_agents jsonb;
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
    /* Read previously saved links after expiry, like the other owner-only
       pipeline history. New saves and verified matching require current access. */
    if p_action='feed.review.list' then
      select jsonb_build_object('items',coalesce(jsonb_agg(public.apply_pipeline_feed_review_json(s) order by s.saved_at desc,s.id),'[]'))
        into v_result from public.apply_feed_review_saves s where s.user_id=v_user;
      return v_result;
    end if;
    if not public.service_apply_agent_has_access(v_user) then raise exception 'not entitled' using errcode='42501'; end if;
    if p_action='feed.shortlist' then return public.apply_pipeline_feed_shortlist(v_user); end if;
    return public.apply_pipeline_feed_review_save(v_user,p_args->>'url');
  end if;
  v_result:=public.apply_pipeline_action(v_user,null,p_action,p_args);
  if p_action='agent.list' then
    select coalesce(jsonb_agg(a.value||jsonb_build_object('exact_only',exists(select 1 from public.apply_exact_bindings b where b.binding_id=(a.value->>'binding_id')::uuid)) order by a.n),'[]')
      into v_agents from jsonb_array_elements(v_result->'agents') with ordinality a(value,n);
    return jsonb_set(v_result,'{agents}',v_agents);
  end if;
  return v_result;
end $$;

revoke all on function public.apply_pipeline_feed_match(public.apply_verified_profiles,public.apply_pipeline_settings,jsonb,timestamptz),
  public.apply_pipeline_feed_shortlist(uuid),public.apply_pipeline_feed_review_json(public.apply_feed_review_saves),
  public.apply_pipeline_feed_review_save(uuid,text) from public,anon,authenticated,service_role;
revoke all on function public.my_apply_pipeline_action(text,jsonb) from public,anon,service_role;
grant execute on function public.my_apply_pipeline_action(text,jsonb) to authenticated;
commit;
