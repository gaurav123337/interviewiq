-- Catalog proof that the guarded P3.1 patches are installed; behavioral country
-- assertions live in apply-pipeline-matching.sql.
begin;
select public.test_apply_pipeline_assert(
  strpos(pg_get_functiondef('public.apply_pipeline_exact_action(uuid,text,jsonb)'::regprocedure), $q$'maxAgeDays',$q$) > 0,
  'exact preview returns the saved age limit');
select public.test_apply_pipeline_assert(
  strpos(pg_get_functiondef('public.apply_pipeline_match(jsonb,jsonb,jsonb,timestamptz)'::regprocedure), 'apply_pipeline_country(btrim(x))') > 0,
  'country filter uses the shared normalizer');
select public.test_apply_pipeline_assert(
  strpos(pg_get_functiondef('public.apply_pipeline_exact_action(uuid,text,jsonb)'::regprocedure), $q$'posting_age_unknown_or_stale'$q$) > 0,
  'exact preview suppresses a percentage for a pre-scoring age rejection');
select public.test_apply_pipeline_assert(
  strpos(pg_get_functiondef('public.apply_pipeline_feed_match(public.apply_verified_profiles,public.apply_pipeline_settings,jsonb,timestamptz)'::regprocedure), $q$case when v_reason in$q$) > 0,
  'feed shortlist suppresses a percentage for a pre-scoring rejection');
rollback;
