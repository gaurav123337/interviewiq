/* Disposable SQL proof: manual portal bookmarks remain private and cannot start the pipeline. */
begin;
do $$
declare
  owner_id constant uuid:='22222222-2222-4222-8222-222222222222';
  other_id constant uuid:='33333333-3333-4333-8333-333333333333';
  v_linkedin jsonb; v_naukri jsonb; v_other jsonb; v_list jsonb;
  v_bad text; v_counts bigint[];
begin
  select array[(select count(*) from public.jobs),(select count(*) from public.apply_discovered_jobs),
    (select count(*) from public.apply_exact_postings),(select count(*) from public.apply_runs),(select count(*) from public.apply_tasks),
    (select count(*) from public.apply_binding_commands),(select count(*) from public.apply_submission_reservations),(select count(*) from public.job_apply_reviews)] into v_counts;
  perform set_config('request.jwt.claim.sub',owner_id::text,true);
  perform set_config('request.jwt.claim.role','authenticated',true);
  set local role authenticated;
  begin
    v_list:=public.my_apply_pipeline_action('feed.review.list','{}');
  exception when invalid_parameter_value then raise exception 'ASSERT: authenticated feed.review.list must accept {}';
  end;
  perform public.test_apply_pipeline_assert(v_list='{"items":[]}'::jsonb,'empty review list has the exact contract');
  foreach v_bad in array array[
    'http://www.linkedin.com/jobs/view/1234567890','https://www.linkedin.com.example.com/jobs/view/1234567890',
    'https://www.linkedin.com@evil.example/jobs/view/1234567890','https://user@linkedin.com/jobs/view/1234567890',
    'https://www.linkedin.com:444/jobs/view/1234567890','https://www.linkedin.com/jobs/search/?currentJobId=1234567890',
    'https://linkedin.com/redirect?url=https://www.linkedin.com/jobs/view/1234567890','https://www.linkedin.com/jobs/view/no-id',
    'https://www.linkedin.com/jobs/view/x%2F1234567890','https://linkedin.com/jobs/view/../1234567890',
    'https://www.naukri.com/job-listings-engineer-123','https://www.naukri.com/software-engineer-jobs',
    'https://naukri.com.evil.invalid/job-listings-engineer-1234567890','https://boards.greenhouse.io/example/jobs/1234567890',
    E'https://www.linkedin.com/jobs/view/1234567890?track=\nunsafe'
  ] loop
    perform public.test_apply_pipeline_denied(format('select public.my_apply_pipeline_action(''feed.review.save'',%L)',jsonb_build_object('url',v_bad)::text),array['22023']);
  end loop;
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.review.save','{}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.review.save','{"url":1234}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.review.save','{"url":"https://linkedin.com/jobs/view/1234567890","userId":"33333333-3333-4333-8333-333333333333"}')$q$,array['22023']);
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.review.list','{"url":"https://linkedin.com/jobs/view/1234567890"}')$q$,array['22023']);
  v_linkedin:=public.my_apply_pipeline_action('feed.review.save','{"url":"https://LinkedIn.com:443/jobs/view/software-engineer-1234567890/?trackingId=token%2Fsample#anchor"}')->'item';
  perform public.test_apply_pipeline_assert((v_linkedin-'id'-'savedAt')='{"portal":"linkedin","jobUrl":"https://www.linkedin.com/jobs/view/1234567890"}'::jsonb
    and jsonb_typeof(v_linkedin->'id')='string' and jsonb_typeof(v_linkedin->'savedAt')='string','LinkedIn saved as a direct canonical link without private fields or tracking');
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.review.save','{"url":"https://www.linkedin.com/jobs/view/1234567890?utm_source=second"}')->'item'=v_linkedin,
    'the same owner and posting deduplicate without changing the first save');
  v_naukri:=public.my_apply_pipeline_action('feed.review.save','{"url":"https://naukri.com/job-listings-software-engineer-1234567890/?src=tracking#fragment"}')->'item';
  perform public.test_apply_pipeline_assert((v_naukri-'id'-'savedAt')='{"portal":"naukri","jobUrl":"https://www.naukri.com/job-listings-software-engineer-1234567890"}'::jsonb,
    'Naukri retains only the direct ID-bearing posting path');
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.review.save','{"url":"https://www.naukri.com/job-listings-updated-slug-1234567890"}')->'item'=v_naukri,
    'changed Naukri slugs deduplicate by portal posting ID');
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.review.list')->'items'=jsonb_build_array(v_naukri,v_linkedin),'owner receives only their saves, newest first');
  perform public.test_apply_pipeline_denied('select * from public.apply_feed_review_saves',array['42501']);

  perform set_config('request.jwt.claim.sub',other_id::text,true);
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.review.list')='{"items":[]}'::jsonb,'other entitled owners cannot see saves');
  v_other:=public.my_apply_pipeline_action('feed.review.save','{"url":"https://www.linkedin.com/jobs/view/1234567890"}')->'item';
  perform public.test_apply_pipeline_assert(v_other->>'id'<>v_linkedin->>'id' and public.my_apply_pipeline_action('feed.review.list')->'items'=jsonb_build_array(v_other),
    'the same direct link belongs independently to each owner');
  reset role;

  delete from public.entitlements where user_id=other_id;
  set local role authenticated;
  perform public.test_apply_pipeline_assert(public.my_apply_pipeline_action('feed.review.list')->'items'=jsonb_build_array(v_other),
    'owners can still view their own saved links after access expires');
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.review.save','{"url":"https://linkedin.com/jobs/view/3333333333"}')$q$,array['42501']);
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.shortlist','{}')$q$,array['42501']);
  reset role;

  perform set_config('request.jwt.claim.sub','',true);
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.review.list','{}')$q$,array['42501']);
  perform set_config('request.jwt.claim.role','service_role',true);
  set local role service_role;
  perform public.test_apply_pipeline_denied($q$select public.my_apply_pipeline_action('feed.review.list','{}')$q$,array['42501']);
  perform public.test_apply_pipeline_denied($q$select public.service_apply_pipeline_dispatch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',repeat('a',64),'feed.review.list','{}')$q$);
  perform public.test_apply_pipeline_denied($q$select public.service_apply_pipeline_dispatch('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',repeat('a',64),'feed.shortlist','{}')$q$);
  reset role;

  perform public.test_apply_pipeline_assert((select relrowsecurity from pg_class where oid='public.apply_feed_review_saves'::regclass)
    and not has_table_privilege('anon','public.apply_feed_review_saves','select')
    and not has_table_privilege('authenticated','public.apply_feed_review_saves','insert')
    and not has_table_privilege('service_role','public.apply_feed_review_saves','select')
    and not has_function_privilege('authenticated','public.apply_pipeline_feed_shortlist(uuid)','execute')
    and not has_function_privilege('service_role','public.apply_pipeline_feed_review_save(uuid,text)','execute')
    and not has_function_privilege('anon','public.my_apply_pipeline_action(text,jsonb)','execute'), 'only the authenticated, owner-scoped RPC is exposed');
  perform public.test_apply_pipeline_assert(v_counts=array[(select count(*) from public.jobs),(select count(*) from public.apply_discovered_jobs),
    (select count(*) from public.apply_exact_postings),(select count(*) from public.apply_runs),(select count(*) from public.apply_tasks),
    (select count(*) from public.apply_binding_commands),(select count(*) from public.apply_submission_reservations),(select count(*) from public.job_apply_reviews)]
    and (select count(*) from public.apply_feed_review_saves)=3,'portal bookmarks never touch the public feed, queue, approvals, or submission workflow');
end $$;
rollback;
