/* Disposable SQL proof: public shortlist is informational and uses the exact match gates. */
begin;
delete from public.jobs;
insert into auth.users(id,email) values
  ('6a111111-1111-4111-8111-111111111111','feed-a@example.test'),
  ('6b111111-1111-4111-8111-111111111111','feed-b@example.test');
insert into public.entitlements(user_id,tier) select id,'platinum' from auth.users where email in ('feed-a@example.test','feed-b@example.test');

do $$
declare
  owner_id constant uuid:='6a111111-1111-4111-8111-111111111111';
  other_id constant uuid:='6b111111-1111-4111-8111-111111111111';
  device constant uuid:='6d111111-1111-4111-8111-111111111111';
  board uuid; feed jsonb; exact jsonb; stored jsonb; item jsonb; snapshot jsonb;
  v_setup constant jsonb:='{"state":"setup_required","scanned":0,"hasMore":false,"profileRevision":null,"settingsRevision":null,"items":[]}';
  v_empty constant jsonb:='{"state":"ready","scanned":0,"hasMore":false,"profileRevision":1,"settingsRevision":1,"items":[]}';
  v_fields constant text[]:=array['state','score','reason','matched','missing'];
  v_field text;
begin
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  begin
    feed:=public.my_apply_pipeline_action('feed.shortlist','{}');
  exception when invalid_parameter_value then raise exception 'ASSERT: authenticated feed.shortlist must accept {}';
  end;
  perform public.test_apply_pipeline_assert(feed=v_setup,'brand-new account: no fabricated inputs or candidates');
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.shortlist','{"userId":"6b111111-1111-4111-8111-111111111111"}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.shortlist','[]')$q$,array['22023']);
  reset role;
  perform public.test_apply_pipeline_assert(not exists(select 1 from public.apply_pipeline_settings where user_id=owner_id)
    and not exists(select 1 from public.apply_verified_profiles where user_id=owner_id),'shortlist must not initialize a profile or default settings');

  insert into public.apply_pipeline_settings(user_id) values(owner_id);
  insert into public.apply_verified_profiles(user_id,facts,resume_text,resume_approved) values(owner_id,
    '{"skills":{"value":["typescript"],"source":"resume"}}','private fixture resume',false);
  set local role authenticated;
  feed:=public.my_apply_pipeline_action('feed.shortlist');
  perform public.test_apply_pipeline_assert(feed=v_setup||'{"profileRevision":1,"settingsRevision":1}'::jsonb,'an unconfirmed skill suggestion is not setup');
  reset role;
  update public.apply_verified_profiles set facts=jsonb_build_object(
    'skills',jsonb_build_object('value','["typescript"]'::jsonb,'source','user','confirmedAt',now()-interval '1 hour','validUntil',now()-interval '1 minute'),
    'role',jsonb_build_object('value','Engineer','source','user','confirmedAt',now()),
    'locations',jsonb_build_object('value','["Remote"]'::jsonb,'source','user','confirmedAt',now())) where user_id=owner_id;
  set local role authenticated;
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.shortlist')->>'state'='setup_required','expired skills are not setup');
  reset role;
  update public.apply_verified_profiles set facts=facts#-'{skills,validUntil}' where user_id=owner_id;
  set local role authenticated;
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.shortlist')=v_empty,'confirmed role/location fallback is enough even while automation is disabled and no device is paired');
  reset role;
  alter table public.jobs rename to test_missing_public_jobs;
  set local role authenticated;
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.shortlist')=v_empty||'{"state":"unavailable"}'::jsonb,'missing jobs table is honestly unavailable');
  reset role;
  alter table public.test_missing_public_jobs rename to jobs;

  insert into public.jobs(source,external_id,title,company,location,remote,description,url,skills,posted_at,meta) values
    ('greenhouse','42','Software Engineer','Public Parity','Remote',true,E'TypeScript or Java required.\r\n','https://boards.greenhouse.io/p1proof/jobs/42','["resume-derived-not-a-requirement"]',now()-interval '4 hours','{"postedAtSource":"first_published","country":"US","privateMarker":"not public contract"}'),
    ('greenhouse','duplicate-42','Software Engineer','Older duplicate','Remote',true,'TypeScript required.','https://job-boards.greenhouse.io/p1proof/jobs/42/?gh_src=track','[]',now()-interval '6 hours','{"postedAtSource":"first_published","country":"US"}'),
    ('greenhouse','43','Software Engineer','Another Employer','Remote',true,'TypeScript required.','https://boards.greenhouse.io/p1proof/jobs/43','[]',now()-interval '1 hour','{"postedAtSource":"first_published","country":"US"}'),
    ('greenhouse','44','Chef','Public Parity','Remote',true,'TypeScript required.','https://boards.greenhouse.io/p1proof/jobs/44','[]',now()-interval '5 minutes','{"postedAtSource":"first_published","country":"US"}'),
    ('greenhouse','45','Software Engineer','Legacy update stamp','Remote',true,'TypeScript required.','https://boards.greenhouse.io/p1proof/jobs/45','[]',now()-interval '1 minute','{}'),
    ('greenhouse','46','Software Engineer','Explicit update stamp','Remote',true,'TypeScript required.','https://boards.greenhouse.io/p1proof/jobs/46','[]',now()-interval '1 minute','{"postedAtSource":"updated_at"}'),
    ('greenhouse','47','Software Engineer','Undated posting','Remote',true,'TypeScript required.','https://boards.greenhouse.io/p1proof/jobs/47','[]',null,'{"postedAtSource":"first_published"}'),
    ('greenhouse','48','Software Engineer','Unreadable requirements','Remote',true,E'TypeScript required.\nBachelor degree required.','https://boards.greenhouse.io/p1proof/jobs/48','[]',now()-interval '90 minutes','{"postedAtSource":"first_published","country":"US"}'),
    ('greenhouse','unsafe','Software Engineer','Lookalike host','Remote',true,'TypeScript required.','https://boards.greenhouse.io.example.com/p1proof/jobs/49','[]',now()-interval '1 minute','{"postedAtSource":"first_published"}'),
    ('sample','p1-demo','Software Engineer','Synthetic feed row','Remote',true,'TypeScript required.','https://boards.greenhouse.io/p1proof/jobs/50','[]',now()-interval '1 minute','{"postedAtSource":"first_published"}'),
    ('playwright','p1-private','Software Engineer','Session scrape','Remote',true,'TypeScript required.','https://www.linkedin.com/jobs/view/1111111111','[]',now()-interval '1 minute','{}'),
    ('ashby','p1-ashby','Software Engineer','Public Parity','Remote',true,'TypeScript required.','https://jobs.ashbyhq.com/p1proof/123e4567-e89b-42d3-a456-426614174000','[]',now()-interval '8 hours','{"country":"US"}'),
    ('lever','p1-lever','Software Engineer','Public Parity','Remote',true,'TypeScript required.','https://jobs.lever.co/p1proof/123e4567-e89b-42d3-a456-426614174000','[]',now()-interval '8 hours','{"country":"US"}');
  insert into public.apply_discovered_boards(user_id,url,host,label,type)
    values(other_id,'https://boards.greenhouse.io/p1private','boards.greenhouse.io','Other private board','greenhouse') returning id into board;
  insert into public.apply_discovered_jobs(user_id,board_id,job_key,job) values(other_id,board,'other-private-discovery',
    '{"jobUrl":"https://boards.greenhouse.io/p1private/jobs/91","title":"Other private discovery","company":"Other private company"}');
  update public.apply_pipeline_settings set data=data||'{"threshold":50,"requireWorkAuthorization":true}' where user_id=owner_id;
  update public.apply_verified_profiles set facts=facts||jsonb_build_object('workAuthorization',
    jsonb_build_object('value',true,'source','user','confirmedAt',now(),'scope','{"country":"US","employer":"Public Parity"}'::jsonb)) where user_id=owner_id;
  set local role authenticated;
  feed:=public.my_apply_pipeline_action('feed.shortlist');
  select value into item from jsonb_array_elements(feed->'items') where value->'job'->>'externalId'='42';
  perform public.test_apply_pipeline_assert(item->>'state'='needs_review' and item->>'reason'='approved_resume_required','never mark a match shortlist before explicit resume approval');
  reset role;
  update public.apply_verified_profiles set resume_approved=true where user_id=owner_id;
  set local role authenticated;
  feed:=public.my_apply_pipeline_action('feed.shortlist');
  perform public.test_apply_pipeline_assert(feed->>'state'='ready' and feed->>'hasMore'='false' and jsonb_array_length(feed->'items')=9,
    'safe public collector postings appear, deduplicated by posting');
  perform public.test_apply_pipeline_assert((select count(*) from jsonb_array_elements(feed->'items') where value->'job'->>'externalId' in ('45','46','47')
    and value->>'state'='needs_review' and not (value->'job' ? 'postedAt'))=3,'unverified and missing dates are visible for review without passing the freshness gate');
  perform public.test_apply_pipeline_assert(feed=public.my_apply_pipeline_action('feed.shortlist'),'same data yields deterministic ordering and decisions');
  perform public.test_apply_pipeline_assert(feed->'items'->0->'job'->>'externalId'='p1-ashby' and feed->'items'->1->'job'->>'externalId'='p1-lever'
    and feed->'items'->2->'job'->>'externalId'='42' and feed->'items'->3->>'state'='needs_review' and feed->'items'->8->>'state'='rejected',
    'start with shortlist, then needs-review and rejected; sort by score, newest, then stable source row');
  select value into item from jsonb_array_elements(feed->'items') where value->'job'->>'externalId'='42';
  perform public.test_apply_pipeline_assert(item->>'state'='shortlist' and item->>'score'='50' and item->'matched'='[["java","typescript"]]'::jsonb
    and item->'missing'='[]' and jsonb_typeof(item->'id')='string' and item->'job'->'skills'='["java","typescript"]'::jsonb,
    'literal OR groups and exact score are grounded in the public posting, not stored tags or resumes');
  perform public.test_apply_pipeline_assert((select value->>'reason' from jsonb_array_elements(feed->'items') where value->'job'->>'externalId'='43')='additional_factual_review_required'
    and (select value->>'reason' from jsonb_array_elements(feed->'items') where value->'job'->>'externalId'='48')='additional_factual_review_required',
    'a different employer scope or unrecognized core requirement remains in review');
  perform public.test_apply_pipeline_assert(feed::text not like '%privateMarker%' and feed::text not like '%private fixture resume%' and feed::text not like '%Other private%'
    and not (item->'job' ? 'posted_at') and jsonb_typeof(item->'job'->'postedAt')='string','only the allowlisted camel-case job contract is returned');
  perform set_config('request.jwt.claim.sub',other_id::text,true);
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.shortlist')=v_setup,'another entitled user cannot inherit the first profile, settings, or decision list');
  reset role;

  -- Prove parity against P0 for a real service import and authenticated preview.
  insert into public.apply_agent_bindings(id,user_id,token_hash,label) values(device,owner_id,repeat('6',64),'Parity device');
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role;
  snapshot:=item->'job';
  stored:=public.service_apply_exact_import(owner_id,'p1proof','42',snapshot);
  reset role;
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  exact:=public.my_apply_pipeline_action('exact.preview',jsonb_build_object('postingId',stored->>'id','bindingId',device));
  foreach v_field in array v_fields loop
    perform public.test_apply_pipeline_assert(exact->v_field is not distinct from item->v_field,'P0 preview parity: '||v_field);
  end loop;
  reset role;
  perform public.test_apply_pipeline_assert(not exists(select 1 from public.apply_runs where user_id in (owner_id,other_id))
    and not exists(select 1 from public.apply_tasks where user_id in (owner_id,other_id))
    and not exists(select 1 from public.apply_binding_commands where user_id in (owner_id,other_id))
    and not exists(select 1 from public.apply_submission_reservations where user_id in (owner_id,other_id))
    and (select count(*) from public.apply_discovered_jobs where user_id in (owner_id,other_id))=1
    and (select count(*) from public.apply_exact_postings where user_id in (owner_id,other_id))=1,'previews do not write or enqueue work');

  insert into public.jobs(source,external_id,title,company,location,remote,description,url,posted_at,meta)
    select 'greenhouse',x::text,'Software Engineer','Public Parity','Remote',true,'TypeScript required.',
      'https://boards.greenhouse.io/p1proof/jobs/'||x,now()-make_interval(mins=>x-1000),' {"country":"US","postedAtSource":"first_published"}'
    from generate_series(1000,1125) x;
  set local role authenticated;
  feed:=public.my_apply_pipeline_action('feed.shortlist');
  perform public.test_apply_pipeline_assert((feed->>'scanned')::integer=100 and feed->'hasMore'='true'::jsonb
    and jsonb_array_length(feed->'items')=30 and feed->'items'->0->'job'->>'externalId'='1000'
    and not exists(select 1 from jsonb_array_elements(feed->'items') where value->'job'->>'externalId'='1125'),
    'scan at most 100 newest candidates, return at most 30 cards, and signal truncation');
  reset role;
end $$;
rollback;

-- Exercise the finalized route with actual read-only transaction enforcement.
begin read only;
select set_config('request.jwt.claim.sub','4a111111-1111-4111-8111-111111111111',true);
select set_config('request.jwt.claim.role','authenticated',true);
set local role authenticated;
select public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.shortlist')->>'state'='ready','shortlist can run in a read-only transaction');
rollback;
