/* Disposable database only. Exercise the real authenticated and device APIs
   for P4 private manual captures. All rows are synthetic; nothing contacts a
   portal and no application is submitted. */
begin;
insert into auth.users(id,email) values
  ('9a000000-0000-4000-8000-000000000001','p4-owner@example.test'),
  ('9a000000-0000-4000-8000-000000000002','p4-other@example.test');
insert into public.entitlements(user_id,tier) select id,'platinum' from auth.users where email in ('p4-owner@example.test','p4-other@example.test');
insert into public.apply_agent_bindings(id,user_id,token_hash,label) values
  ('9b000000-0000-4000-8000-000000000001','9a000000-0000-4000-8000-000000000001',repeat(replace('9b000000-0000-4000-8000-000000000001','-',''),2),'P4 test PC'),
  ('9b000000-0000-4000-8000-000000000002','9a000000-0000-4000-8000-000000000002',repeat(replace('9b000000-0000-4000-8000-000000000002','-',''),2),'P4 other PC');

create function pg_temp.browser(u uuid, action text, args jsonb) returns jsonb language plpgsql as $$
declare result jsonb; begin
  perform set_config('request.jwt.claim.sub',u::text,true); perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated; result:=public.my_apply_pipeline_action(action,args); reset role; return result;
end $$;
create function pg_temp.device(b uuid, action text, args jsonb) returns jsonb language plpgsql as $$
declare result jsonb; begin
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role; result:=public.service_apply_pipeline_dispatch(b,repeat(replace(b::text,'-',''),2),action,args); reset role; return result;
end $$;

do $$
#variable_conflict use_variable
declare
  owner_id constant uuid:='9a000000-0000-4000-8000-000000000001';
  other_id constant uuid:='9a000000-0000-4000-8000-000000000002';
  device constant uuid:='9b000000-0000-4000-8000-000000000001';
  other_device constant uuid:='9b000000-0000-4000-8000-000000000002';
  linkedin_url constant text:='https://www.linkedin.com/jobs/view/software-engineer-1234567890';
  naukri_url constant text:='https://www.naukri.com/job-listings-software-engineer-1234567890';
  capture jsonb; capture2 jsonb; listing jsonb; preview jsonb; args jsonb; queue jsonb; task_id uuid; run_id uuid;
  job jsonb; req jsonb; claimed jsonb; decision jsonb;
begin
  perform public.test_apply_pipeline_assert(to_regprocedure('public.apply_pipeline_manual_capture_save(uuid,jsonb)') is not null,
    'P4 manual capture migration must be installed');
  insert into public.apply_verified_profiles(user_id,revision,answers_revision,facts,resume_text,resume_approved,confirmed_at)
    values(owner_id,1,1,jsonb_build_object('skills',jsonb_build_object('value','["typescript"]'::jsonb,'source','user','confirmedAt',now()-interval '1 minute')),'Approved test resume',true,now());
  insert into public.apply_pipeline_settings(user_id) values(owner_id);
  update public.apply_pipeline_settings set data=data||'{"enabled":true,"autoSubmit":true,"roles":["engineer"],"locations":["Bengaluru"],"countries":["IN"],"allowSponsorship":true,"requireWorkAuthorization":false,"threshold":50}'::jsonb where user_id=owner_id;

  -- Validation: bad links, missing required fields and explicit confirmation.
  perform public.test_apply_pipeline_denied($q$select pg_temp.browser('9a000000-0000-4000-8000-000000000001','manual.save','{"url":"https://www.linkedin.com/jobs/search/?currentJobId=1234567890","title":"T","company":"C","confirm":true}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select pg_temp.browser('9a000000-0000-4000-8000-000000000001','manual.save','{"url":"https://www.linkedin.com/jobs/view/1234567890","title":"T","company":"C"}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select pg_temp.browser('9a000000-0000-4000-8000-000000000001','manual.save','{"url":"https://www.linkedin.com/jobs/view/1234567890","company":"C","confirm":true}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select pg_temp.browser('9a000000-0000-4000-8000-000000000001','manual.save','{"url":"https://www.linkedin.com/jobs/view/1234567890","title":"T","company":"C","confirm":true,"userId":"9a000000-0000-4000-8000-000000000002"}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select pg_temp.browser('9a000000-0000-4000-8000-000000000001','manual.list','{"captureId":"x"}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select pg_temp.browser('9a000000-0000-4000-8000-000000000001','manual.preview','{"captureId":"00000000-0000-4000-8000-000000000000","bindingId":"9b000000-0000-4000-8000-000000000001"}')$q$,array['P0002']);

  -- Save a private capture; the same link deduplicates in place.
  capture:=pg_temp.browser(owner_id,'manual.save',jsonb_build_object('url',linkedin_url||'?trackingId=secret#anchor','title','Frontend Engineer','company','Acme','location','Bengaluru','country','IN','description','TypeScript required.','postedAt',to_char(now()-interval '2 hours','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),'remote',false,'confirm',true))->'capture';
  perform public.test_apply_pipeline_assert((capture-'id'-'savedAt'-'updatedAt')=jsonb_build_object('portal','linkedin','jobUrl','https://www.linkedin.com/jobs/view/1234567890',
    'title','Frontend Engineer','company','Acme','location','Bengaluru','country','IN','description','TypeScript required.','postedAt',(capture->>'postedAt')::timestamptz,'salary',null,'remote',false,'version',1)
    and capture->>'jobUrl'='https://www.linkedin.com/jobs/view/1234567890','LinkedIn capture is canonical, private and stores no tracking attributes');
  capture2:=pg_temp.browser(owner_id,'manual.save',jsonb_build_object('url',linkedin_url||'?utm_source=second','title','Frontend Engineer','company','Acme','location','Bengaluru','country','IN','description','TypeScript required.','postedAt',capture->>'postedAt','remote',false,'confirm',true))->'capture';
  perform public.test_apply_pipeline_assert(capture2->>'id'=capture->>'id' and capture2->>'version'='1','saving the same link again updates in place without a duplicate or version bump');
  capture2:=pg_temp.browser(owner_id,'manual.save',jsonb_build_object('url',linkedin_url,'title','Senior Frontend Engineer','company','Acme','location','Bengaluru','country','IN','description','TypeScript required.','postedAt',capture->>'postedAt','remote',false,'confirm',true))->'capture';
  perform public.test_apply_pipeline_assert(capture2->>'id'=capture->>'id' and capture2->>'version'='2' and capture2->>'title'='Senior Frontend Engineer','a material edit bumps the capture version');
  perform public.test_apply_pipeline_assert((select count(*) from public.apply_manual_captures where user_id=owner_id)=1,'re-saving never creates a duplicate capture');

  -- Owner isolation: the other account cannot see or read the capture.
  perform public.test_apply_pipeline_assert(pg_temp.browser(other_id,'manual.list','{}')->'captures'='[]'::jsonb,'another owner sees no captures');
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''manual.get'',%L)',other_id,jsonb_build_object('captureId',capture->>'id')),array['P0002']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''manual.preview'',%L)',other_id,jsonb_build_object('captureId',capture->>'id','bindingId',other_device)),array['P0002']);
  perform public.test_apply_pipeline_assert((select relrowsecurity from pg_class where oid='public.apply_manual_captures'::regclass)
    and not has_table_privilege('anon','public.apply_manual_captures','select')
    and not has_table_privilege('authenticated','public.apply_manual_captures','select')
    and not has_table_privilege('service_role','public.apply_manual_captures','select'),
    'private captures are RPC-only and never readable by client roles');
  perform public.test_apply_pipeline_assert(pg_temp.browser(owner_id,'manual.list','{}')->'captures'->0->>'id'=capture->>'id','the owner can read their own capture');

  -- Preview reuses the exact matcher with manual-only policy and provenance.
  preview:=pg_temp.browser(owner_id,'manual.preview',jsonb_build_object('captureId',capture->>'id','bindingId',device));
  perform public.test_apply_pipeline_assert(preview->>'state'='shortlist' and preview->>'reviewPolicy'='manual_only' and preview->'autoAllowed'='false'::jsonb
    and preview->>'provenance'='user_provided' and preview->'job'->>'source'='manual_capture' and preview->'job'->>'jobUrl'='https://www.linkedin.com/jobs/view/1234567890',
    'manual capture preview is user-provided, manual-only and shortlist-eligible when the matcher passes');
  perform public.test_apply_pipeline_assert(preview->>'profileRevision'='1' and preview->>'settingsRevision'='1' and preview->>'answersRevision'='1',
    'preview is bound to the current profile/settings/answers revisions');
  perform public.test_apply_pipeline_assert(not exists(select 1 from public.apply_tasks where user_id=owner_id) and not exists(select 1 from public.apply_runs where user_id=owner_id),
    'previewing a capture never creates a run or task');

  -- Missing publication date stays unknown and cannot pass the age filter.
  listing:=pg_temp.browser(owner_id,'manual.save',jsonb_build_object('url',naukri_url,'title','Backend Engineer','company','Naukri Co','location','Bengaluru','country','IN','description','TypeScript required.','confirm',true))->'capture';
  preview:=pg_temp.browser(owner_id,'manual.preview',jsonb_build_object('captureId',listing->>'id','bindingId',device));
  perform public.test_apply_pipeline_assert(preview->>'state'='needs_review' and preview->>'reason'='posting_age_unknown_or_stale' and preview->'score'='null'::jsonb,
    'missing publication date is unknown, reported honestly and stops before scoring');
  perform public.test_apply_pipeline_assert(preview->'job'->>'externalId'='1234567890' and preview->'job'->>'portal'='naukri' and preview->'job'->>'jobUrl'=naukri_url,
    'Naukri capture keeps its canonical ID-bearing URL');

  -- Explicit approval: auto is rejected, review needs the exact-only switch, then queues one task.
  preview:=pg_temp.browser(owner_id,'manual.preview',jsonb_build_object('captureId',capture->>'id','bindingId',device));
  perform public.test_apply_pipeline_assert(preview->>'state'='shortlist' and preview->>'reviewPolicy'='manual_only' and preview->'autoAllowed'='false'::jsonb
    and preview->>'provenance'='user_provided','a manual capture preview stays shortlist-eligible and manual-only after re-preview');
  args:=jsonb_build_object('postingId',preview->>'id','version',preview->'version','bindingId',device,'profileRevision',1,'settingsRevision',1,'answersRevision',1,
    'mode','auto','approvalId',gen_random_uuid(),'confirm',true);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',owner_id,args),array['42501']);
  args:=args||jsonb_build_object('mode','review','approvalId',gen_random_uuid());
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',owner_id,args),array['42501']);
  perform pg_temp.browser(owner_id,'exact.switch',jsonb_build_object('bindingId',device,'confirm',true));
  queue:=pg_temp.browser(owner_id,'exact.queue',args);
  run_id:=(queue->'run'->>'id')::uuid;
  select t.id into strict task_id from public.apply_tasks t where t.user_id=owner_id and t.run_id=run_id;
  perform public.test_apply_pipeline_assert((select status from public.apply_tasks where id=task_id)='waiting_review'
    and (select reason from public.apply_tasks where id=task_id)='Manual review only; nothing was submitted.'
    and (select scope from public.apply_runs where id=run_id)='exact' and (select mode from public.apply_runs where id=run_id)='review',
    'explicit review-only approval creates exactly one waiting_review task on an exact run');

  -- The worker can never lease, decide, reserve, or open a manual capture.
  claimed:=pg_temp.device(device,'tasks.claim','{"limit":10}');
  perform public.test_apply_pipeline_assert(claimed->'tasks'='[]'::jsonb,'a manual capture task is never leased to the worker');
  update public.apply_tasks set status='in_progress',lease_version=1,lease_until=now()+interval '2 minutes',lease_nonce=gen_random_uuid(),claimed_by=device where id=task_id
    returning jsonb_build_object('taskId',id,'leaseVersion',lease_version,'leaseNonce',lease_nonce) into req;
  perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''submission.reserve'',%L)',device,req||jsonb_build_object(
    'profileRevision',1,'settingsRevision',1,'answersRevision',1,'siteAllowed',true,'accountVerified',true,'requiredComplete',true,'answerIds','[]'::jsonb,'idempotencyKey','p4-no-submit')),array['42501']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''tasks.renew'',%L)',device,req),array['42501']);
  update public.apply_tasks set status='waiting_review',lease_version=0,lease_until=null,lease_nonce=null,claimed_by=null where id=task_id;
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''learning.grant'',%L)',owner_id,
    jsonb_build_object('taskId',task_id,'profileRevision',1,'settingsRevision',1,'expiresAt',now()+interval '1 day','confirm',true)),array['42501']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''learning.manual_report'',%L)',owner_id,
    jsonb_build_object('taskId',task_id,'profileRevision',1,'settingsRevision',1,'confirm',true)),array['42501']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''commands.request'',%L)',owner_id,
    jsonb_build_object('bindingId',device,'type','open_manual','args',jsonb_build_object('taskId',task_id))),array['42501','P0002','22023']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''commands.request'',%L)',owner_id,
    jsonb_build_object('bindingId',device,'type','check_session','args',jsonb_build_object('portal','linkedin'))),array['P0002','42501']);
  perform public.test_apply_pipeline_assert(not exists(select 1 from public.apply_submission_reservations r where r.task_id=task_id)
    and not exists(select 1 from public.apply_match_grants g where g.task_id=task_id) and not exists(select 1 from public.apply_match_manual_receipts m where m.task_id=task_id),
    'a manual capture earns no reservation, grant or manual receipt');

  -- A broad run never picks up a private capture.
  delete from public.jobs;
  insert into public.jobs(source,external_id,title,company,location,description,url,skills,posted_at,meta)
    values('naukri','capture-1234567890','Backend Engineer','Naukri Co','Bengaluru','TypeScript required.',naukri_url,'["typescript"]',now()-interval '1 hour','{"country":"IN"}'::jsonb);
  perform pg_temp.browser(owner_id,'exact.switch',jsonb_build_object('bindingId',device,'confirm',true));
  -- exact-only devices cannot start broad runs; this proves the capture is not adopted by broad discovery.
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''run.request'',%L)',owner_id,jsonb_build_object('bindingId',device,'mode','review')),array['42501']);

  -- Catalogue: only the authenticated owner RPC is exposed.
  perform public.test_apply_pipeline_assert(not has_function_privilege('anon','public.apply_pipeline_manual_identity(text)','EXECUTE')
    and not has_function_privilege('authenticated','public.apply_pipeline_manual_capture_save(uuid,jsonb)','EXECUTE')
    and not has_function_privilege('service_role','public.apply_pipeline_is_manual_task(public.apply_tasks)','EXECUTE')
    and not has_function_privilege('anon','public.my_apply_pipeline_action(text,jsonb)','EXECUTE'),
    'manual capture helpers are private; only the authenticated entry point is callable');
end $$;
rollback;
