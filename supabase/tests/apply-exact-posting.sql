/* Disposable database only. Exercise the real authenticated and device APIs. */
begin;
insert into auth.users(id,email) values ('4a111111-1111-4111-8111-111111111111','exact-p0@example.test');
insert into public.entitlements(user_id,tier) values ('4a111111-1111-4111-8111-111111111111','platinum');
insert into public.apply_agent_bindings(id,user_id,token_hash,label) values ('4b111111-1111-4111-8111-111111111111','4a111111-1111-4111-8111-111111111111',repeat('4',64),'Exact test PC');
do $$
#variable_conflict use_variable
declare
  owner_id constant uuid := '4a111111-1111-4111-8111-111111111111';
  device constant uuid := '4b111111-1111-4111-8111-111111111111';
  other_device constant uuid := 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  job jsonb := jsonb_build_object('jobUrl','https://boards.greenhouse.io/exactproof/jobs/42','title','Software Engineer','company','Exact Fixture','location','Remote','remote',true,'postedAt',now()-interval '1 hour','description','TypeScript required.','source','greenhouse','externalId','42');
  listing jsonb; preview jsonb; args jsonb; queued jsonb; retry jsonb; claimed jsonb; settings jsonb; run_id uuid;
  grant_id uuid; approved_task uuid; lease jsonb; reserved jsonb; decision jsonb;
  similarity constant text := '["verified-match-v1","software","unspecified",["core:typescript"],"","remote",true]';
begin
  perform public.test_apply_pipeline_assert(to_regprocedure('public.service_apply_exact_import(uuid,text,text,jsonb)') is not null,'exact import migration must be installed');
  insert into public.apply_verified_profiles(user_id,revision,answers_revision,facts,resume_text,resume_approved,confirmed_at)
    values(owner_id,1,1,jsonb_build_object('skills',jsonb_build_object('value','["typescript"]'::jsonb,'source','user','confirmedAt',now()-interval '1 minute')),'Approved test resume',true,now());
  insert into public.apply_pipeline_settings(user_id) values(owner_id) returning data into settings;
  update public.apply_pipeline_settings set data=settings||'{"enabled":true,"autoSubmit":true,"roles":["engineer"],"locations":["Remote"],"allowSponsorship":true,"requireWorkAuthorization":false,"threshold":50}'::jsonb where user_id=owner_id;
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role;
  listing := public.service_apply_exact_import(owner_id,'exactproof','42',job);
  reset role;
  perform public.test_apply_pipeline_assert(not exists(select 1 from public.apply_tasks where user_id=owner_id),'import created a task');
  perform public.test_apply_pipeline_assert(public.apply_pipeline_exact_identity('https://job-boards.greenhouse.io:443/exactproof/jobs/42?gh_src=tracker')
    =public.apply_pipeline_exact_identity(job->>'jobUrl'),'exact and broad links use the same posting identity');
  insert into public.apply_discovered_boards(user_id,url,host,label,type) values(owner_id,'https://boards.greenhouse.io/exactproof','boards.greenhouse.io','Existing board','greenhouse');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  preview := public.my_apply_pipeline_action('exact.preview',jsonb_build_object('postingId',listing->>'id','bindingId',device));
  args := jsonb_build_object('postingId',listing->>'id','version',listing->'version','bindingId',device,'profileRevision',1,'settingsRevision',1,'answersRevision',1,'mode','review','approvalId','4c111111-1111-4111-8111-111111111111','confirm',true);
  perform public.test_apply_pipeline_assert(preview->>'state'='shortlist' and preview->'autoAllowed'='false'::jsonb and preview->'needsExactSwitch'='true'::jsonb,'preview requires an explicit device switch without fabricating a grant');
  perform public.test_apply_pipeline_denied(format('select public.my_apply_pipeline_action(''exact.queue'',%L)',args::text),array['42501']);
  perform public.my_apply_pipeline_action('exact.switch',jsonb_build_object('bindingId',device,'confirm',true));
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('agent.list')->'agents'->0->'exact_only'='true'::jsonb,'device scope is visible to its owner');
  perform public.test_apply_pipeline_denied(format('select public.my_apply_pipeline_action(''exact.queue'',%L)',(args||jsonb_build_object('bindingId',other_device))::text),array['P0002']);
  perform public.test_apply_pipeline_denied(format('select public.my_apply_pipeline_action(''exact.queue'',%L)',(args||'{"answersRevision":2}'::jsonb)::text),array['40001']);
  perform public.test_apply_pipeline_denied(format('select public.my_apply_pipeline_action(''exact.queue'',%L)',(args||'{"mode":"auto"}'::jsonb)::text),array['42501']);
  queued := public.my_apply_pipeline_action('exact.queue',args);
  retry := public.my_apply_pipeline_action('exact.queue',args);
  -- The other owner has a valid device of their own. Knowing a posting or
  -- approval ID must not reveal the original owner's preview, run, or tasks.
  perform set_config('request.jwt.claim.sub','22222222-2222-4222-8222-222222222222',true);
  perform public.test_apply_pipeline_assert(exists(select 1 from jsonb_array_elements(public.my_apply_pipeline_action('agent.list')->'agents') a
    where a->>'binding_id'=other_device::text),'other owner can see their own binding');
  perform public.test_apply_pipeline_denied(format('select public.my_apply_pipeline_action(''exact.preview'',%L)',jsonb_build_object('postingId',listing->>'id','bindingId',other_device)::text),array['P0002']);
  perform public.test_apply_pipeline_denied(format('select public.my_apply_pipeline_action(''exact.queue'',%L)',(args||jsonb_build_object('bindingId',other_device))::text),array['P0002']);
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('tasks.list',jsonb_build_object('runId',queued->'run'->>'id'))->'tasks'='[]'::jsonb,'foreign run has no visible tasks');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  reset role;
  run_id := (queued->'run'->>'id')::uuid;
  perform public.test_apply_pipeline_assert(queued=retry and (select count(*) from public.apply_tasks where user_id=owner_id)=1,'approval retries may only create one exact task');
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role;
  perform public.test_apply_pipeline_assert(public.service_apply_pipeline_dispatch(device,repeat('4',64),'boards.list')->'boards'='[]'::jsonb
    and public.service_apply_pipeline_dispatch(device,repeat('4',64),'jobs.list')->'jobs'='[]'::jsonb,'exact-only device receives no targets to discover or fetch');
  claimed := public.service_apply_pipeline_dispatch(device,repeat('4',64),'tasks.claim','{"limit":10}');
  reset role;
  perform public.test_apply_pipeline_assert(claimed->'tasks'='[]'::jsonb and exists(select 1 from public.apply_tasks t where t.run_id=run_id and t.job->>'jobUrl'=job->>'jobUrl' and t.status='waiting_review'),'review only preserves the exact posting without handing it to the worker');
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  perform public.my_apply_pipeline_action('run.cancel',jsonb_build_object('runId',run_id));
  reset role;
  update public.apply_runs r set created_at=now()-interval '1 hour' where r.id=run_id;
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role;
  claimed := public.service_apply_pipeline_dispatch(device,repeat('4',64),'tasks.claim','{"limit":10}');
  reset role;
  perform public.test_apply_pipeline_assert(claimed->'tasks'='[]'::jsonb and (select count(*) from public.apply_runs where user_id=owner_id)=1,'exact history must not arm broad scans');

  -- One explicitly approved auto posting and a second saved but unapproved one.
  insert into public.apply_match_grants(user_id,task_id,similarity_key,portal,profile_revision,settings_revision,granted_at,expires_at)
    values(owner_id,(select id from public.apply_tasks t where t.run_id=run_id),similarity,'greenhouse:boards.greenhouse.io/exactproof',1,1,now(),now()+interval '1 day') returning id into grant_id;
  job:=job||'{"jobUrl":"https://boards.greenhouse.io/exactproof/jobs/43","externalId":"43"}'::jsonb;
  set local role service_role;
  listing:=public.service_apply_exact_import(owner_id,'exactproof','43',job);
  perform public.service_apply_exact_import(owner_id,'exactproof','44',job||'{"jobUrl":"https://boards.greenhouse.io/exactproof/jobs/44","externalId":"44"}'::jsonb);
  reset role;
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  args:=args||jsonb_build_object('postingId',listing->>'id','version',listing->'version','mode','auto','approvalId','4d111111-1111-4111-8111-111111111111');
  queued:=public.my_apply_pipeline_action('exact.queue',args);
  reset role;
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role;
  claimed:=public.service_apply_pipeline_dispatch(device,repeat('4',64),'tasks.claim','{"limit":10}');
  perform public.test_apply_pipeline_assert(jsonb_array_length(claimed->'tasks')=1 and claimed->'tasks'->0->'job'->>'jobUrl'=job->>'jobUrl','only the explicitly approved auto job is leased');
  approved_task:=(claimed->'tasks'->0->>'id')::uuid;
  lease:=jsonb_build_object('taskId',approved_task,'leaseVersion',claimed->'tasks'->0->'lease_version','leaseNonce',claimed->'tasks'->0->'lease_nonce');
  decision:=jsonb_build_object('status','eligible_auto','similarityKey',similarity,'portal','greenhouse:boards.greenhouse.io/exactproof','grantId',grant_id,
    'codes','[]'::jsonb,'missingCore','[]'::jsonb,'reason','Confirmed match','requirements','[{"anyOf":["typescript"],"core":true,"evidence":"TypeScript required."}]'::jsonb);
  perform public.service_apply_pipeline_dispatch(device,repeat('4',64),'tasks.decide',lease||jsonb_build_object('decision',decision));
  reserved:=public.service_apply_pipeline_dispatch(device,repeat('4',64),'submission.reserve',lease||jsonb_build_object('grantId',grant_id,'similarityKey',similarity,
    'profileRevision',1,'settingsRevision',1,'answersRevision',1,'siteAllowed',true,'accountVerified',true,'requiredComplete',true,
    'answerIds','[]'::jsonb,'idempotencyKey','exact-fixture-submit'));
  perform public.service_apply_pipeline_dispatch(device,repeat('4',64),'submission.finish',lease||jsonb_build_object('reservationId',reserved->'reservation'->>'id',
    'reservationNonce',reserved->'reservation'->>'nonce','outcome','submitted','evidence',jsonb_build_object('kind','confirmation_page','text','Your application has been received.','url',job->>'jobUrl')));
  reset role;
  perform public.test_apply_pipeline_assert((select count(*) from public.apply_submission_reservations where user_id=owner_id)=1
    and exists(select 1 from public.apply_tasks where id=approved_task and status='submitted')
    and not exists(select 1 from public.apply_tasks t where t.user_id=owner_id and t.job->>'externalId'='44'),'exactly one approved submission is recorded');
end $$;

/* Two sessions call this after the preceding single-submit assertions. They
   share an approval ID, but neither has queued posting 44 yet. */
create function public.test_apply_exact_race() returns jsonb language plpgsql as $$
declare v_post public.apply_exact_postings%rowtype; v_result jsonb;
begin
  select * into strict v_post from public.apply_exact_postings where user_id='4a111111-1111-4111-8111-111111111111' and external_id='44';
  perform set_config('request.jwt.claim.sub',v_post.user_id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  v_result:=public.my_apply_pipeline_action('exact.queue',jsonb_build_object('postingId',v_post.id,'version',v_post.version,
    'bindingId','4b111111-1111-4111-8111-111111111111','profileRevision',1,'settingsRevision',1,'answersRevision',1,
    'mode','review','approvalId','4e111111-1111-4111-8111-111111111111','confirm',true));
  reset role;
  return v_result;
end $$;
commit;
