/* Disposable PostgreSQL only. Real RPC roles; all rows, including grants and
   legacy attempts, are synthetic. Nothing in this fixture contacts a portal. */
begin;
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
create function pg_temp.import_job(u uuid, job jsonb) returns jsonb language plpgsql as $$
declare result jsonb; begin
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role; result:=public.service_apply_exact_import(u,'regional',job->>'externalId',job); reset role; return result;
end $$;

delete from public.jobs;
insert into auth.users(id,email) values ('8a000000-0000-4000-8000-000000000001','eu-a@example.test'),('8a000000-0000-4000-8000-000000000002','eu-b@example.test');
insert into public.entitlements(user_id,tier) select id,'platinum' from auth.users where email in ('eu-a@example.test','eu-b@example.test');
insert into public.apply_agent_bindings(id,user_id,label,token_hash)
  select b::uuid,u::uuid,'Regional fixture',repeat(replace(b,'-',''),2) from (values
    ('8b000000-0000-4000-8000-000000000001','8a000000-0000-4000-8000-000000000001'),
    ('8b000000-0000-4000-8000-000000000002','8a000000-0000-4000-8000-000000000002'),
    ('8b000000-0000-4000-8000-000000000003','8a000000-0000-4000-8000-000000000001')) fixture(b,u);
insert into public.apply_verified_profiles(user_id,answers_revision,facts,resume_text,resume_approved)
  select id,1,jsonb_build_object('skills',jsonb_build_object('value','["typescript"]'::jsonb,'source','user','confirmedAt',now()-interval '1 minute')),'Approved fixture',true
    from auth.users where email in ('eu-a@example.test','eu-b@example.test');
insert into public.apply_pipeline_settings(user_id) select id from auth.users where email in ('eu-a@example.test','eu-b@example.test');
update public.apply_pipeline_settings set data=data||'{"enabled":true,"autoSubmit":true,"roles":["engineer"],"locations":["Remote"]}'
  where user_id in (select id from auth.users where email in ('eu-a@example.test','eu-b@example.test'));

do $$
declare
  u constant uuid:='8a000000-0000-4000-8000-000000000001'; other_u constant uuid:='8a000000-0000-4000-8000-000000000002';
  b constant uuid:='8b000000-0000-4000-8000-000000000001'; other_b constant uuid:='8b000000-0000-4000-8000-000000000002'; broad_b constant uuid:='8b000000-0000-4000-8000-000000000003';
  eu_url constant text:='https://job-boards.eu.greenhouse.io/regional/jobs/42'; us_url constant text:='https://boards.greenhouse.io/regional/jobs/42';
  eu_scope constant text:='greenhouse:job-boards.eu.greenhouse.io/regional'; us_scope constant text:='greenhouse:boards.greenhouse.io/regional';
  job jsonb:=jsonb_build_object('jobUrl',eu_url,'externalId','42','source','greenhouse','title','Software Engineer','company','EU company','description','TypeScript required.','location','Remote','remote',true,'postedAt',now()-interval '2 hours','portal',us_scope);
  eu jsonb; us jsonb; alias_row jsonb; other_row jsonb; preview jsonb; args jsonb; queue jsonb; task uuid; us_task uuid; broad_task uuid;
  cmd_args jsonb; cmd jsonb; claimed jsonb; req jsonb; bad text; feed jsonb; run_id uuid; stale text; old_job jsonb;
  beat constant jsonb:='{"engineVersion":"fixture/1","capabilities":["leased-tasks","verified-answer-bank","job-bound-receipts","greenhouse-eu-manual-open"],"status":"ready"}';
  request_sql text; deny_states constant text[]:=array['P0002','42501','40001'];
begin
  begin eu:=pg_temp.import_job(u,job); exception when invalid_parameter_value then raise exception 'ASSERT: exact service import must accept the verified EU posting'; end;
  us:=pg_temp.import_job(u,job||jsonb_build_object('jobUrl',us_url,'company','US company'));
  alias_row:=pg_temp.import_job(u,job||jsonb_build_object('jobUrl',replace(us_url,'//boards.','//job-boards.'),'company','US company'));
  other_row:=pg_temp.import_job(other_u,job);
  perform public.test_apply_pipeline_assert(eu->>'id'<>us->>'id' and us->>'id'=alias_row->>'id' and eu->>'id'<>other_row->>'id'
    and pg_temp.import_job(u,job)=eu and (select count(*) from public.apply_exact_postings where user_id=u)=2,'separate owners and regions, deduplicate US aliases and identical EU reimports');
  perform public.test_apply_pipeline_assert((select p.job->>'company' from public.apply_exact_postings p where p.id=(eu->>'id')::uuid)='EU company'
    and public.apply_pipeline_job_context(job)->>'portal'=eu_scope and public.apply_pipeline_auto_site(job) is null,'an EU URL cannot inherit a caller-supplied US portal or submit policy');
  foreach bad in array array[replace(eu_url,'https:','http:'),replace(eu_url,'.io/','.io.example.com/'),replace(eu_url,'job-boards.','boards.'),
    replace(eu_url,'//job','//user@job'),replace(eu_url,'.io/','.io:444/'),replace(eu_url,'regional','wrong'),replace(eu_url,'/jobs/','/JOBS/'),
    replace(eu_url,'/regional','/ignored/../regional'),replace(eu_url,'/jobs/','%2fjobs/'),eu_url||'/apply',eu_url||'/',eu_url||'?gh_src=tracking',eu_url||'#application',
    replace(eu_url,'.io/','.io:443/'),replace(eu_url,'42','0'),replace(eu_url,'42','01'),replace(eu_url,'42','1234567890123456')] loop
    perform public.test_apply_pipeline_denied(format('select pg_temp.import_job(%L,%L)',u,job||jsonb_build_object('jobUrl',bad)),array['22023']);
  end loop;
  perform public.test_apply_pipeline_denied(format('select pg_temp.import_job(%L,%L)',u,job||'{"source":"rss"}'),array['22023']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''exact.queue'',''{}'')',b),array['22023']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.preview'',%L)',other_u,jsonb_build_object('postingId',eu->'id','bindingId',other_b)),array['P0002']);
  args:=jsonb_build_object('postingId',eu->'id','version',eu->'version','bindingId',b,'profileRevision',1,'settingsRevision',1,'answersRevision',1,'confirm',true,'mode','review','approvalId',gen_random_uuid());
  preview:=pg_temp.browser(u,'exact.preview',jsonb_build_object('postingId',eu->'id','bindingId',b));
  perform public.test_apply_pipeline_assert(preview->>'state'='shortlist' and preview->>'reviewPolicy'='manual_only' and preview->'autoAllowed'='false'::jsonb
    and preview->'job'->>'jobUrl'=eu_url and preview->'job'->>'externalId'='42','EU preview is a numeric, canonical, manual-only match');
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',u,args),array['42501']);
  perform pg_temp.browser(u,'exact.switch',jsonb_build_object('bindingId',b,'confirm',true));
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',u,args||'{"confirm":false}'),array['22023']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',u,args||'{"answersRevision":2}'),array['40001']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',u,args||'{"mode":"auto"}'),array['42501']);
  queue:=pg_temp.browser(u,'exact.queue',args); run_id:=(queue->'run'->>'id')::uuid;
  select id into strict task from public.apply_tasks t where t.user_id=u and t.run_id=(queue->'run'->>'id')::uuid;
  perform public.test_apply_pipeline_assert(pg_temp.browser(u,'exact.queue',args)=queue and (select match_decision->>'portal' from public.apply_tasks where id=task)=eu_scope,'review retry and decision are bound to the same EU snapshot');
  queue:=pg_temp.browser(u,'exact.queue',args||jsonb_build_object('postingId',alias_row->'id','version',alias_row->'version','approvalId',gen_random_uuid()));
  select id into strict us_task from public.apply_tasks t where t.user_id=u and t.run_id=(queue->'run'->>'id')::uuid;
  perform public.test_apply_pipeline_assert(task<>us_task and (select count(*) from public.apply_tasks where user_id=u)=2,'US and EU cannot adopt each other''s tasks');
  -- Even a synthetic pre-existing, otherwise current grant must never turn SQL
  -- NULL into authorization. Keep the legitimate US control positive.
  insert into public.apply_match_grants(user_id,task_id,similarity_key,portal,profile_revision,settings_revision,expires_at)
    select u,us_task,match_decision->>'similarityKey',s,1,1,now()+interval '1 day' from public.apply_tasks cross join unnest(array[eu_scope,'greenhouse:job-boards.greenhouse.io/regional']) s where id=us_task;
  perform public.test_apply_pipeline_assert(pg_temp.browser(u,'exact.preview',jsonb_build_object('postingId',us->'id','bindingId',b))->'autoAllowed'='true'::jsonb,'US exact grant still works');
  foreach stale in array array['true','false','null'] loop
    update public.apply_pipeline_settings set data=jsonb_set(data,'{autoSubmit}',stale::jsonb) where user_id=u;
    perform public.test_apply_pipeline_assert(pg_temp.browser(u,'exact.preview',jsonb_build_object('postingId',eu->'id','bindingId',b))->'autoAllowed'='false'::jsonb,'EU autoAllowed is a literal false even with grants and '||stale||' settings');
    perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',u,args||jsonb_build_object('mode','auto','approvalId',gen_random_uuid())),array['42501']);
  end loop;
  update public.apply_pipeline_settings set data=jsonb_set(data,'{autoSubmit}','true') where user_id=u;
  perform public.test_apply_pipeline_assert(pg_temp.device(b,'tasks.claim','{}')->'tasks'='[]'::jsonb,'review issues no automated lease');

  -- Public shortlist: a new storage key and its original numeric predecessor
  -- are one EU posting, but not the US posting for the same board and number.
  insert into public.jobs(source,external_id,title,company,description,location,remote,url,posted_at,meta,skills)
    select source,external_id,'Software Engineer',company,'TypeScript required.','Remote',true,url,now()-make_interval(hours=>age),jsonb_build_object('postedAtSource',date_source),'["typescript"]'
    from (values ('greenhouse','eu:regional:42','EU published',eu_url,1,'first_published'),
      ('greenhouse','42','US collision',us_url,1,'first_published'),('greenhouse','us-alias','US alias',replace(us_url,'//boards.','//job-boards.'),4,'first_published'),
      ('greenhouse','eu:regional:43','EU not published',replace(eu_url,'42','43'),0,'updated_at'),('rss','spoof','Wrong label',replace(eu_url,'42','44'),0,'first_published'),
      ('greenhouse','eu:regional:45','Malformed path',replace(eu_url,'42','45')||'//',0,'first_published'),('greenhouse','eu:regional:46','Mismatched key',replace(eu_url,'42','47'),0,'first_published')) t(source,external_id,company,url,age,date_source);
  feed:=pg_temp.browser(u,'feed.shortlist','{}');
  perform public.test_apply_pipeline_assert(jsonb_array_length(feed->'items')=3 and exists(select 1 from jsonb_array_elements(feed->'items') i where i->'job'->>'company'='EU published'
    and i->'job'->>'externalId'='42' and i->'job'->>'jobUrl'=eu_url and i->>'state'='shortlist' and i->'job' ? 'postedAt')
    and exists(select 1 from jsonb_array_elements(feed->'items') i where i->'job'->>'company'='EU not published' and i->'job'->>'externalId'='43' and not (i->'job' ? 'postedAt'))
    and exists(select 1 from jsonb_array_elements(feed->'items') i where i->'job'->>'company'='US collision'),'deduplicate by region, not storage key; preserve verified date provenance; reject EU URL impersonators');
  perform public.test_apply_pipeline_assert((select count(*) from jsonb_array_elements(feed->'items') i where i->'job'->>'externalId'='42')=2,
    'real numeric US and prefixed EU storage keys, with identical publish times, display as two canonical postings with the same public numeric ID');

  -- A different owner explicitly starts a broad auto run with matching EU and
  -- US public candidates. Only US may be leased; even legacy EU jobs requeued
  -- after upgrade and older agents must hit a server-side fence.
  queue:=pg_temp.browser(other_u,'run.request',jsonb_build_object('bindingId',other_b,'mode','auto'));
  claimed:=pg_temp.device(other_b,'tasks.claim','{}')->'tasks';
  perform public.test_apply_pipeline_assert(jsonb_array_length(claimed)>0 and not exists(select 1 from jsonb_array_elements(claimed) x where x->'job'->>'jobUrl' like 'https://job-boards.eu.greenhouse.io/%'),'broad worker claims US, never an EU feed job');
  insert into public.apply_tasks(user_id,run_id,target_binding_id,job_key,job,status,score,profile_revision,settings_revision,answers_revision)
    values(other_u,(queue->'run'->>'id')::uuid,other_b,eu_url||'?legacy',job||'{"skills":["typescript"]}','queued',100,1,1,1) returning id into broad_task;
  perform public.test_apply_pipeline_assert(pg_temp.device(other_b,'tasks.claim','{}')->'tasks'='[]'::jsonb,'late requeue cannot resurrect a broad EU lease');
  update public.apply_tasks set status='in_progress',lease_version=3,lease_until=now()+interval '2 minutes',lease_nonce=gen_random_uuid(),claimed_by=other_b
    where id=broad_task returning jsonb_build_object('taskId',id,'leaseVersion',lease_version,'leaseNonce',lease_nonce) into req;
  perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''tasks.renew'',%L)',other_b,req),array['42501']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''submission.reserve'',%L)',other_b,req||jsonb_build_object('profileRevision',1,'settingsRevision',1,'answersRevision',1,
    'siteAllowed',true,'accountVerified',true,'requiredComplete',true,'answerIds','[]'::jsonb,'idempotencyKey','no-eu-reservation')),array['42501']);
  perform public.test_apply_pipeline_assert(not exists(select 1 from public.apply_submission_reservations where task_id=broad_task),'even an older worker presenting a valid lease cannot reserve EU work');
  update public.apply_tasks set status='waiting_review',claimed_by=null,lease_until=null,lease_nonce=null where id=broad_task;
  perform pg_temp.device(other_b,'agent.heartbeat',beat);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''commands.request'',%L)',other_u,jsonb_build_object('bindingId',other_b,'type','open_manual','args',jsonb_build_object('taskId',broad_task))),deny_states);

  cmd_args:=jsonb_build_object('bindingId',b,'type','open_manual','args',jsonb_build_object('taskId',task));
  request_sql:=format('select pg_temp.browser(%L,''commands.request'',%L)',u,cmd_args);
  perform public.test_apply_pipeline_denied(request_sql,deny_states); -- no heartbeat
  perform pg_temp.device(broad_b,'agent.heartbeat',beat); -- not the selected binding
  perform public.test_apply_pipeline_denied(request_sql,deny_states);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''commands.request'',%L)',other_u,cmd_args||jsonb_build_object('bindingId',other_b)),deny_states);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''commands.request'',%L)',u,cmd_args||jsonb_build_object('args',(cmd_args->'args')||jsonb_build_object('jobUrl',eu_url,'reviewPolicy','eu_navigation_only'))),array['22023']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''commands.request'',%L)',u,jsonb_build_object('bindingId',b,'type','check_session','args',jsonb_build_object('portal',eu_scope))),array['P0002']);
  -- Stage a genuine approved command, then change one precondition between
  -- request and claim. Both sides must reject it, not hand out a job or nonce.
  foreach stale in array array['capability','heartbeat','future','paused','offline','answers','profile','settings','snapshot','expired','run','binding','broad','mode','reservation','revoked'] loop
    perform pg_temp.device(b,'agent.heartbeat',beat);
    cmd:=pg_temp.browser(u,'commands.request',cmd_args)->'command';
    case stale
      when 'capability' then perform pg_temp.device(b,'agent.heartbeat',beat||'{"capabilities":["leased-tasks","verified-answer-bank","job-bound-receipts"]}');
      when 'heartbeat' then update public.apply_binding_state set heartbeat_at=now()-interval '6 minutes' where binding_id=b;
      when 'future' then update public.apply_binding_state set heartbeat_at=now()+interval '6 minutes' where binding_id=b;
      when 'paused' then perform pg_temp.device(b,'agent.heartbeat',beat||'{"status":"paused"}');
      when 'offline' then perform pg_temp.device(b,'agent.heartbeat',beat||'{"status":"offline"}');
      when 'answers' then update public.apply_verified_profiles set answers_revision=2 where user_id=u;
      when 'profile' then update public.apply_verified_profiles set revision=2 where user_id=u;
      when 'settings' then update public.apply_pipeline_settings set revision=2 where user_id=u;
      when 'snapshot' then update public.apply_exact_postings set version=2 where id=(eu->>'id')::uuid;
      when 'expired' then update public.apply_exact_postings set imported_at=now()-interval '25 hours' where id=(eu->>'id')::uuid;
      when 'run' then update public.apply_runs set status='cancelled' where id=run_id;
      when 'binding' then delete from public.apply_exact_bindings where binding_id=b;
      when 'broad' then update public.apply_runs set scope='broad' where id=run_id;
      when 'mode' then update public.apply_runs set mode='auto' where id=run_id;
      when 'reservation' then insert into public.apply_submission_reservations(user_id,task_id,binding_id,job_key,employer_key,idempotency_key,lease_version,lease_nonce,profile_revision,settings_revision,answers_revision)
        values(u,task,b,eu_url,'fixture','eu-synthetic-prior-attempt',1,gen_random_uuid(),1,1,1);
      when 'revoked' then update public.apply_agent_bindings set revoked_at=now() where id=b;
    end case;
    if stale='revoked' then
      perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''commands.claim'',''{}'')',b),array['42501']);
      update public.apply_binding_commands set status='cancelled' where id=(cmd->>'id')::uuid;
    else
      claimed:=pg_temp.device(b,'commands.claim','{}');
      perform public.test_apply_pipeline_assert(claimed->'commands'='[]'::jsonb
        and (select status from public.apply_binding_commands where id=(cmd->>'id')::uuid) in ('failed','cancelled'),'stale '||stale||' command must not be delivered');
    end if;
    perform public.test_apply_pipeline_denied(request_sql,deny_states);
    update public.apply_agent_bindings set revoked_at=null where id=b;
    update public.apply_verified_profiles set answers_revision=1,revision=1 where user_id=u;
    update public.apply_pipeline_settings set revision=1 where user_id=u;
    update public.apply_exact_postings set version=1,imported_at=now() where id=(eu->>'id')::uuid;
    update public.apply_runs set status='queued',scope='exact',mode='review' where id=run_id;
    insert into public.apply_exact_bindings values(b) on conflict do nothing;
    delete from public.apply_submission_reservations where idempotency_key='eu-synthetic-prior-attempt';
  end loop;

  -- A malformed stored command must not receive a server-attested policy just
  -- because its task_id column points at a real approved posting.
  perform pg_temp.device(b,'agent.heartbeat',beat);
  cmd:=pg_temp.browser(u,'commands.request',cmd_args)->'command';
  update public.apply_binding_commands c set args=jsonb_build_object('taskId',us_task) where c.id=(cmd->>'id')::uuid;
  perform public.test_apply_pipeline_assert(pg_temp.device(b,'commands.claim','{}')->'commands'='[]'::jsonb,'command args must still identify exactly the approved EU task');

  -- An offline queue does not acquire a new five-minute lifetime at claim. A
  -- queued command may not already have a nonce/claim time or future creation.
  foreach stale in array array['old','future','infinite','nonce','claimed'] loop
    cmd:=pg_temp.browser(u,'commands.request',cmd_args)->'command';
    update public.apply_binding_commands c set created_at=case stale when 'old' then now()-interval '6 minutes' when 'future' then now()+interval '1 minute' when 'infinite' then 'infinity'::timestamptz else created_at end,
      claim_nonce=case when stale='nonce' then gen_random_uuid() end,claimed_at=case when stale='claimed' then now() end where c.id=(cmd->>'id')::uuid;
    perform public.test_apply_pipeline_assert(pg_temp.device(b,'commands.claim','{}')->'commands'='[]'::jsonb,'reject '||stale||' queued EU command without delivering a nonce or URL');
  end loop;
  cmd:=pg_temp.browser(u,'commands.request',cmd_args)->'command';
  claimed:=pg_temp.device(b,'commands.claim','{}')->'commands'->0;
  update public.apply_binding_commands set created_at=clock_timestamp()-interval '6 minutes' where id=(cmd->>'id')::uuid;
  perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''commands.report'',%L)',b,jsonb_build_object('commandId',cmd->'id','claimNonce',claimed->'claim_nonce','status','done')),array['P0002']);
  -- Do a real same-ID EU refresh with a handoff in flight: it invalidates
  -- only that owner's EU approval. A new explicit approval can use the new version.
  perform pg_temp.device(b,'agent.heartbeat',beat);
  cmd:=pg_temp.browser(u,'commands.request',cmd_args)->'command';
  select to_jsonb(t) into old_job from public.apply_tasks t where t.id=us_task;
  eu:=pg_temp.import_job(u,job||'{"company":"Updated EU company"}');
  perform public.test_apply_pipeline_assert(eu->>'version'='2' and eu->>'id'=args->>'postingId'
    and (select to_jsonb(t) from public.apply_tasks t where t.id=us_task)=old_job
    and (select p.version from public.apply_exact_postings p where p.id=(other_row->>'id')::uuid)=1,'a refreshed EU snapshot cannot invalidate a US task or another owner');
  perform public.test_apply_pipeline_assert(pg_temp.device(b,'commands.claim','{}')->'commands'='[]'::jsonb,'changed latest snapshot invalidates a queued handoff');
  perform public.test_apply_pipeline_denied(request_sql,deny_states);
  args:=args||jsonb_build_object('version',eu->'version','approvalId',gen_random_uuid());
  queue:=pg_temp.browser(u,'exact.queue',args);
  perform public.test_apply_pipeline_assert((select t.run_id from public.apply_tasks t where t.id=task)=run_id and (select status from public.apply_runs where id=run_id)='completed','old EU review retains its task and finishes without moving history');
  select t.id into strict task from public.apply_tasks t where t.run_id=(queue->'run'->>'id')::uuid;
  cmd_args:=jsonb_set(cmd_args,'{args,taskId}',to_jsonb(task));
  cmd:=pg_temp.browser(u,'commands.request',cmd_args)->'command';
  perform public.test_apply_pipeline_assert(pg_temp.device(other_b,'commands.claim','{}')->'commands'='[]'::jsonb,'other account cannot claim navigation');
  claimed:=pg_temp.device(b,'commands.claim','{}')->'commands'->0;
  perform public.test_apply_pipeline_assert(claimed->>'id'=cmd->>'id' and claimed->>'type'='open_manual' and claimed->>'reviewPolicy'='eu_navigation_only'
    and claimed->'job'->>'jobUrl'=eu_url and claimed->'args'=jsonb_build_object('taskId',task) and claimed->>'claim_nonce' is not null,'server claims only the stored canonical posting with top-level navigation policy');
  req:=jsonb_build_object('commandId',claimed->'id','claimNonce',claimed->'claim_nonce');
  perform public.test_apply_pipeline_denied(format('select pg_temp.device(%L,''learning.manual_observe'',%L)',b,req||'{"before":{},"after":{}}'),array['42501','22023']);
  perform pg_temp.device(b,'commands.report',req||'{"status":"done"}');
  req:=jsonb_build_object('taskId',task,'profileRevision',1,'settingsRevision',1,'confirm',true);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''learning.manual_report'',%L)',u,req),array['42501']);
  perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''learning.grant'',%L)',u,req||jsonb_build_object('expiresAt',now()+interval '1 day')),array['42501']);
  perform public.test_apply_pipeline_assert((select status from public.apply_tasks where id=task)='waiting_review'
    and not exists(select 1 from public.apply_match_manual_receipts where task_id=task) and not exists(select 1 from public.apply_submission_reservations where task_id=task)
    and not exists(select 1 from public.apply_match_grants where task_id=task),'opening an EU page earns no observation, submission or grant');
  perform public.test_apply_pipeline_assert(not has_function_privilege('authenticated','public.service_apply_exact_import(uuid,text,text,jsonb)','EXECUTE')
    and not has_function_privilege('anon','public.apply_pipeline_eu_path(text)','EXECUTE')
    and not has_function_privilege('service_role','public.apply_pipeline_manual_target_current(public.apply_tasks,public.apply_verified_profiles,public.apply_pipeline_settings,timestamptz)','EXECUTE'),
    'no additional client-callable authority surface');
  perform public.test_apply_pipeline_assert((claimed->>'expiresAt')::timestamptz=(claimed->>'created_at')::timestamptz+interval '5 minutes'
    and (claimed->>'claimed_at')::timestamptz between (claimed->>'created_at')::timestamptz and (claimed->>'expiresAt')::timestamptz,'finite handoff deadline is bounded by request, not extended by claim');
  -- A completed navigation is history, not a receipt. A changed profile may
  -- explicitly approve a new run/task without moving that command to a new job.
  run_id:=(queue->'run'->>'id')::uuid;
  select to_jsonb(t) into strict old_job from public.apply_tasks t where t.id=task;
  update public.apply_verified_profiles set revision=2 where user_id=u;
  args:=args||jsonb_build_object('profileRevision',2,'approvalId',gen_random_uuid());
  queue:=pg_temp.browser(u,'exact.queue',args);
  perform public.test_apply_pipeline_assert(exists(select 1 from public.apply_binding_commands c join public.apply_tasks t on c.task_id=t.id where c.id=(claimed->>'id')::uuid
    and c.status='done' and t.id=task and t.run_id=(old_job->>'run_id')::uuid) and (select task_count from public.apply_runs where id=run_id)=1,'successful navigation remains on its original review history');
  select t.id into strict task from public.apply_tasks t where t.run_id=(queue->'run'->>'id')::uuid;
  cmd_args:=jsonb_set(cmd_args,'{args,taskId}',to_jsonb(task));
  perform pg_temp.browser(u,'commands.request',cmd_args);
end $$;
commit;

/* Before this policy, unknown-host jobs could carry a caller's portal label.
   Preserve historical rows, but never let an EU source count toward a US grant. */
begin;
do $$
declare u constant uuid:='8a000000-0000-4000-8000-000000000001'; eu public.apply_tasks; us public.apply_tasks; c uuid; eligibility jsonb;
begin
  update public.apply_verified_profiles set revision=1 where user_id=u;
  select t.* into strict eu from public.apply_tasks t join public.apply_binding_commands cmd on cmd.task_id=t.id and cmd.type='open_manual' and cmd.status='done'
    where t.user_id=u and t.job->>'jobUrl'='https://job-boards.eu.greenhouse.io/regional/jobs/42';
  select * into strict us from public.apply_tasks t where t.user_id=u and t.job->>'jobUrl'='https://job-boards.greenhouse.io/regional/jobs/42';
  select id into strict c from public.apply_binding_commands where task_id=eu.id and type='open_manual' and status='done';
  insert into public.apply_match_feedback(user_id,task_id,job_url,job_key,similarity_key,portal,scope,verdict,profile_revision,settings_revision)
    values(u,eu.id,eu.job->>'jobUrl',eu.job_key,us.match_decision->>'similarityKey',us.match_decision->>'portal','similar','apply',1,1);
  insert into public.apply_match_manual_receipts(user_id,task_id,job_url,job_key,similarity_key,portal,profile_revision,settings_revision,source,observed_at,command_id,binding_id,account_identity,before_snapshot,after_snapshot)
    values(u,eu.id,eu.job->>'jobUrl',eu.job_key,us.match_decision->>'similarityKey',us.match_decision->>'portal',1,1,'worker',now(),c,eu.target_binding_id,'fixture','{}','{}');
  select i into strict eligibility from jsonb_array_elements(pg_temp.browser(u,'learning.list','{}')#>'{learning,eligibility}') i where i->>'taskId'=us.id::text;
  perform public.test_apply_pipeline_assert(eligibility->>'applySimilarCount'='0' and eligibility->>'observedManualReceiptCount'='0','legacy EU votes or receipts cannot contribute US grant credit through a stale portal label');
end $$;
rollback;

/* A pre-P3 broad task is history, not consent. A different, explicitly
   selected exact device can review the untouched fence, but not prior attempts. */
begin;
do $$
declare u constant uuid:='8c000000-0000-4000-8000-000000000001'; b constant uuid:='8c000000-0000-4000-8000-000000000007';
  src constant uuid:='8a000000-0000-4000-8000-000000000001'; prior_run constant uuid:='8c000000-0000-4000-8000-000000000005';
  job jsonb; post jsonb; args jsonb; new_run jsonb; legacy jsonb; n text;
begin
  insert into public.apply_agent_bindings(id,user_id,label,token_hash) values(b,u,'Exact replacement',repeat(replace(b::text,'-',''),2));
  insert into public.apply_verified_profiles(user_id,facts,answers_revision,resume_text,resume_approved) select u,facts,1,resume_text,true from public.apply_verified_profiles where user_id=src;
  insert into public.apply_pipeline_settings(user_id,data) select u,data from public.apply_pipeline_settings where user_id=src;
  select to_jsonb(t) into strict legacy from public.apply_tasks t where t.run_id=prior_run;
  perform pg_temp.browser(u,'exact.switch',jsonb_build_object('bindingId',b,'confirm',true));
  foreach n in array array['55','1','2','3'] loop
    job:=jsonb_build_object('jobUrl','https://job-boards.eu.greenhouse.io/regional/jobs/'||n,'externalId',n,'source','greenhouse','company','Regional','title','Software Engineer','description','TypeScript required.','location','Remote','remote',true,'postedAt',now()-interval '1 hour');
    post:=pg_temp.import_job(u,job);
    args:=jsonb_build_object('postingId',post->'id','version',post->'version','bindingId',b,'confirm',true,'approvalId',gen_random_uuid(),'mode','review','profileRevision',1,'settingsRevision',1,'answersRevision',1);
    if n='55' then
      new_run:=pg_temp.browser(u,'exact.queue',args)->'run';
      perform public.test_apply_pipeline_assert(exists(select 1 from public.apply_tasks t where t.run_id=(new_run->>'id')::uuid and t.target_binding_id=b and t.id<>(legacy->>'id')::uuid and t.status='waiting_review')
        and (select to_jsonb(t) from public.apply_tasks t where t.run_id=prior_run)=legacy,'new explicit EU review preserves the fenced broad row, binding and timeline');
    else
      perform public.test_apply_pipeline_denied(format('select pg_temp.browser(%L,''exact.queue'',%L)',u,args),array['23505']);
    end if;
  end loop;
end $$;
rollback;

/* Reconcile a genuine pre-upgrade uncertain attempt without awarding EU
   submission credit. Roll back reconciliation so the replay can still assert
   the original irreversible rows and evidence have not changed. */
begin;
do $$
declare s public.apply_submission_reservations; args jsonb; v_result jsonb;
begin
  select * into strict s from public.apply_submission_reservations where idempotency_key='upgrade-2';
  args:=jsonb_build_object('taskId',s.task_id,'leaseVersion',s.lease_version,'leaseNonce',s.lease_nonce,'reservationId',s.id,'reservationNonce',s.nonce);
  perform set_config('request.jwt.claim.role','service_role',true); set local role service_role;
  perform public.test_apply_pipeline_denied(format('select public.service_apply_pipeline_dispatch(%L,%L,''submission.finish'',%L)',s.binding_id,repeat('8c',32),
    args||jsonb_build_object('outcome','submitted','evidence',jsonb_build_object('kind','confirmation_page','text','Your application has been received.','url',s.job_key))),array['42501']);
  v_result:=public.service_apply_pipeline_dispatch(s.binding_id,repeat('8c',32),'submission.finish',args||'{"outcome":"unverified"}');
  reset role;
  perform public.test_apply_pipeline_assert(v_result->'reservation'->>'status'='unverified' and (select status from public.apply_tasks where id=s.task_id)='unverified',
    'existing irreversible uncertainty is reconcilable, never a new submission');
end $$;
rollback;
