/* Install into the disposable replay BEFORE P3. Save exact pre-upgrade rows,
   not just counts: migrating and replaying must never rewrite a past attempt. */
begin;
insert into auth.users(id,email) values ('8c000000-0000-4000-8000-000000000001','eu-upgrade@example.test');
insert into public.entitlements(user_id,tier) values ('8c000000-0000-4000-8000-000000000001','platinum');
insert into public.apply_agent_bindings(id,user_id,token_hash,label) values ('8c000000-0000-4000-8000-000000000002','8c000000-0000-4000-8000-000000000001',repeat('8c',32),'Legacy device');
insert into public.apply_runs(id,user_id,binding_id,mode,profile_revision,settings_revision,answers_revision,task_count) values
  ('8c000000-0000-4000-8000-000000000003','8c000000-0000-4000-8000-000000000001','8c000000-0000-4000-8000-000000000002','auto',1,1,1,4);
insert into public.apply_tasks(user_id,run_id,target_binding_id,job_key,job,status,score,profile_revision,settings_revision,answers_revision,claimed_by,lease_version,lease_nonce,lease_until)
  select r.user_id,r.id,r.binding_id,url,jsonb_build_object('jobUrl',url,'externalId',n,'source','greenhouse'),s,90,1,1,1,r.binding_id,7,gen_random_uuid(),now()+interval '10 minutes'
    from public.apply_runs r cross join (values ('1','in_progress','https://job-boards.eu.greenhouse.io/regional/jobs/1'),
      ('2','submitting','https://job-boards.eu.greenhouse.io/regional/jobs/2'),('3','submitted','https://job-boards.eu.greenhouse.io/regional/jobs/3'),
      ('4','in_progress','https://boards.greenhouse.io/regional/jobs/4')) fixture(n,s,url) where r.id='8c000000-0000-4000-8000-000000000003';
insert into public.apply_submission_reservations(user_id,task_id,binding_id,job_key,employer_key,idempotency_key,lease_version,lease_nonce,profile_revision,settings_revision,answers_revision,status,evidence)
  select t.user_id,t.id,t.target_binding_id,t.job_key,'fixture','upgrade-'||(t.job->>'externalId'),t.lease_version,t.lease_nonce,1,1,1,
    case when t.status='submitted' then 'submitted' else 'reserved' end,case when t.status='submitted' then '{"historical":true}'::jsonb end
    from public.apply_tasks t where t.run_id='8c000000-0000-4000-8000-000000000003' and t.status in ('submitting','submitted');
insert into public.apply_binding_commands(user_id,binding_id,task_id,type,args,status,claim_nonce,claimed_at)
  select t.user_id,t.target_binding_id,t.id,'open_manual',jsonb_build_object('taskId',t.id),s,case when s='claimed' then gen_random_uuid() end,case when s='claimed' then now() end
    from public.apply_tasks t cross join unnest(array['queued','claimed','done']) s where t.run_id='8c000000-0000-4000-8000-000000000003' and t.job->>'externalId' in ('1','4');
-- One broad parent becomes terminal, a mixed parent remains active and an
-- unrelated empty run is deliberately left alone. Keep IDs for post-upgrade tests.
insert into public.apply_runs(id,user_id,binding_id,mode,profile_revision,settings_revision,answers_revision,task_count)
  select id::uuid,'8c000000-0000-4000-8000-000000000001','8c000000-0000-4000-8000-000000000002','auto',1,1,1,n from (values
    ('8c000000-0000-4000-8000-000000000005',1),('8c000000-0000-4000-8000-000000000006',0)) x(id,n);
insert into public.apply_tasks(user_id,run_id,target_binding_id,job_key,job,status,score,profile_revision,settings_revision,answers_revision)
  select user_id,id,binding_id,'https://job-boards.eu.greenhouse.io/regional/jobs/55','{"jobUrl":"https://job-boards.eu.greenhouse.io/regional/jobs/55","externalId":"55","source":"greenhouse"}','queued',90,1,1,1
    from public.apply_runs where id='8c000000-0000-4000-8000-000000000005';

insert into public.jobs(source,external_id,title,company,url,posted_at,meta) values
 ('greenhouse','801','Legacy title','EU only','https://job-boards.eu.greenhouse.io/regional/jobs/801',now()-interval '2 hours','{"postedAtSource":"first_published"}'),
 ('greenhouse','802','Older title','Old company','https://job-boards.eu.greenhouse.io/regional/jobs/802/?gh_src=x',now()-interval '2 hours','{"postedAtSource":"first_published","country":"DE"}'),
 ('greenhouse','eu:regional:802','Current title','New company','https://job-boards.eu.greenhouse.io/regional/jobs/802',null,'{"detail":"current"}'),
 ('greenhouse','803','Unrelated','Untouched','https://boards.greenhouse.io/regional/jobs/803',now(), '{}');
create table public.test_eu_feed_before as select * from public.jobs where external_id in ('801','802','eu:regional:802','803');
create function public.test_eu_feed_migrated() returns void language plpgsql as $$
begin
  perform public.test_apply_pipeline_assert(exists(select 1 from public.jobs j join public.test_eu_feed_before b using(id) where b.external_id='801' and j.external_id='eu:regional:801')
    and not exists(select 1 from public.jobs where source='greenhouse' and external_id in ('801','802')),'migrate genuine EU numeric keys before a US numeric upsert');
  perform public.test_apply_pipeline_assert((select count(*) from public.jobs where url like '%/regional/jobs/802%')=1 and exists(select 1 from public.jobs j,public.test_eu_feed_before old
    where j.external_id='eu:regional:802' and old.external_id='802' and j.title='Current title' and j.company='New company' and j.posted_at=old.posted_at
      and j.meta @> '{"postedAtSource":"first_published","country":"DE","detail":"current"}'), 'merge proven same-posting duplicates, retain new payload and last verified date');
  perform public.test_apply_pipeline_assert(exists(select 1 from public.jobs j join public.test_eu_feed_before b using(id) where b.external_id='803' and to_jsonb(j)=to_jsonb(b)),'unrelated feed data stays unchanged');
  -- Simulate the normal collector UPSERT followed by an older worker still
  -- emitting numeric EU IDs. Neither may overwrite the other region's row.
  insert into public.jobs(source,external_id,title,company,url,posted_at,meta)
    select 'greenhouse','801','Real US','US','https://boards.greenhouse.io/regional/jobs/801',posted_at,meta from public.test_eu_feed_before where external_id='801'
    on conflict(source,external_id) do update set company=excluded.company,url=excluded.url;
  insert into public.jobs(source,external_id,title,company,url,posted_at,meta)
    select source,external_id,title,'Refreshed EU',url,posted_at,meta from public.test_eu_feed_before where external_id='801'
    on conflict(source,external_id) do update set company=excluded.company,url=excluded.url;
  perform public.test_apply_pipeline_assert(exists(select 1 from public.jobs us join public.jobs eu on eu.posted_at=us.posted_at where us.external_id='801' and us.company='US'
    and eu.external_id='eu:regional:801' and eu.company='Refreshed EU' and eu.id<>us.id),'real US numeric and EU prefixed upserts coexist at the same published time');
end $$;

-- Four grant origins are US. Some co-scoped historical EU evidence was mislabeled
-- US. Removing it must independently preserve three distinct votes AND two receipts.
do $$
declare r public.apply_runs; t uuid; origin uuid; cmd uuid; k text; n integer; url text; scope constant text:='greenhouse:boards.greenhouse.io/regional';
begin
  select * into strict r from public.apply_runs where id='8c000000-0000-4000-8000-000000000003';
  foreach k in array array['p3-bad-votes','p3-bad-receipts','p3-enough','p3-unrelated'] loop
    for n in 1..4 loop
      url:='https://'||case when (k='p3-bad-votes' and n=3 or k='p3-bad-receipts' and n=2 or k='p3-enough' and n=4) then 'job-boards.eu' else 'boards' end||'.greenhouse.io/regional/jobs/'||
        (9000+10*array_position(array['p3-bad-votes','p3-bad-receipts','p3-enough','p3-unrelated'],k)+n);
      insert into public.apply_tasks(user_id,run_id,target_binding_id,job_key,job,status,score,profile_revision,settings_revision,answers_revision)
        values(r.user_id,r.id,r.binding_id,url,jsonb_build_object('jobUrl',url),'submitted',100,1,1,1) returning id into t;
      if n=1 then origin:=t; end if;
      if k<>'p3-unrelated' and (n<=3 or k in ('p3-enough','p3-bad-receipts')) then
        insert into public.apply_match_feedback(user_id,task_id,job_url,job_key,similarity_key,portal,scope,verdict,profile_revision,settings_revision)
          values(r.user_id,t,url,url,k,scope,'similar','apply',1,1);
      end if;
      if n<=2 and k<>'p3-unrelated' then
        insert into public.apply_binding_commands(user_id,binding_id,task_id,type,status,args) values(r.user_id,r.binding_id,t,'open_manual','done',jsonb_build_object('taskId',t)) returning id into cmd;
        insert into public.apply_match_manual_receipts(user_id,task_id,job_url,job_key,similarity_key,portal,profile_revision,settings_revision,source,observed_at,command_id,binding_id,account_identity,before_snapshot,after_snapshot)
          values(r.user_id,t,url,url,k,scope,1,1,'worker',now(),cmd,r.binding_id,'fixture','{}','{}');
      end if;
    end loop;
    insert into public.apply_match_grants(user_id,task_id,similarity_key,portal,profile_revision,settings_revision,expires_at) values(r.user_id,origin,k,scope,1,1,now()+interval '1 day');
    if k='p3-bad-votes' then insert into public.apply_match_grants(user_id,task_id,similarity_key,portal,profile_revision,settings_revision,expires_at) values(r.user_id,origin,k,scope,2,1,now()+interval '1 day'); end if;
  end loop;
end $$;
create table public.test_eu_upgrade_before as select t.id,t.job->>'externalId' n,to_jsonb(t) task,
    (select to_jsonb(s) from public.apply_submission_reservations s where s.task_id=t.id) reservation,
    (select jsonb_agg(to_jsonb(c) order by c.id) from public.apply_binding_commands c where c.task_id=t.id) commands
  from public.apply_tasks t where t.run_id='8c000000-0000-4000-8000-000000000003';
create function public.test_eu_upgrade_fences() returns void language plpgsql as $$
declare changed uuid; begin
  perform public.test_apply_pipeline_assert((select status from public.apply_runs where id='8c000000-0000-4000-8000-000000000005')='completed'
    and (select status from public.apply_runs where id='8c000000-0000-4000-8000-000000000003')='queued' and (select status from public.apply_runs where id='8c000000-0000-4000-8000-000000000006')='queued',
    'refresh only affected broad runs; complete EU-only parent, preserve mixed/unrelated parents');
  perform public.test_apply_pipeline_assert((select count(*) from public.apply_match_grants where similarity_key like 'p3-%' and revoked_at is not null)=2
    and not exists(select 1 from public.apply_match_grants where similarity_key in ('p3-bad-votes','p3-bad-receipts') and profile_revision=1 and revoked_at is null),
    'revoke only contaminated US-source grants missing three sound votes or two sound receipts; preserve unrelated scope/revision and sufficiently evidenced US grant');
  select id into strict changed from public.test_eu_upgrade_before where n='1';
  perform public.test_apply_pipeline_assert(exists(select 1 from public.apply_tasks t where t.id=changed and status in ('unsupported','waiting_review','cancelled')
    and lease_version=8 and lease_until is null and lease_nonce is null and claimed_by is null),'upgrade fences an existing EU lease exactly once');
  perform public.test_apply_pipeline_assert((select count(*) from public.apply_binding_commands where task_id=changed and status in ('cancelled','failed'))=2
    and exists(select 1 from public.apply_binding_commands c, public.test_eu_upgrade_before o where o.id=changed and c.task_id=changed and c.status='done' and o.commands @> jsonb_build_array(to_jsonb(c))),
    'invalidate outstanding legacy handoffs only; finished commands are history');
  perform public.test_apply_pipeline_assert(not exists(select 1 from public.test_eu_upgrade_before o join public.apply_tasks t on t.id=o.id where o.n is distinct from '1' and
    (to_jsonb(t) is distinct from o.task or o.reservation is distinct from (select to_jsonb(s) from public.apply_submission_reservations s where s.task_id=t.id)
      or o.commands is distinct from (select jsonb_agg(to_jsonb(c) order by c.id) from public.apply_binding_commands c where c.task_id=t.id))),
    'US work and irreversible EU history, including lease/receipt evidence, remain byte-for-byte unchanged');
end $$;
commit;
