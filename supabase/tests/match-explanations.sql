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
do $$ declare f jsonb; s jsonb; j jsonb; begin
  f:='{"skills":{"value":["typescript","sql"],"source":"user","confirmedAt":"2026-11-14T00:00:00Z"},"role":{"value":"Software Engineer","source":"user","confirmedAt":"2026-11-14T00:00:00Z"},"locations":{"value":["Remote"],"source":"user","confirmedAt":"2026-11-14T00:00:00Z"}}';
  s:='{"enabled":true,"autoSubmit":true,"threshold":60,"dailyCap":10,"weeklyCap":50,"employerDailyCap":2,"timeZone":"UTC","roles":[],"locations":[],"countries":[],"excludeCompanies":[],"requireWorkAuthorization":false,"allowSponsorship":true,"maxAgeDays":14,"aiConsent":false}';
  j:='{"jobUrl":"https://boards.greenhouse.io/proof/jobs/1","title":"Software Engineer","company":"Proof Employer","description":"Build software","skills":["typescript","sql"],"location":"Remote","country":"US","postedAt":"2026-11-14T10:00:00Z"}';
  perform public.test_apply_pipeline_assert(public.apply_pipeline_match(f,s||'{"locations":["Bengaluru"],"countries":["IN"]}',j||'{"location":"Bengaluru","country":"India"}','2026-11-14T12:00:00Z')='{"score":100,"reason":null}'::jsonb,'country name and ISO code compare through one normalizer');
  perform public.test_apply_pipeline_assert(public.apply_pipeline_match(f,s||'{"locations":["Bengaluru"],"countries":["India"]}',j||'{"location":"Bengaluru","country":"IN"}','2026-11-14T12:00:00Z')='{"score":100,"reason":null}'::jsonb,'country filter normalizes in either direction');
  perform public.test_apply_pipeline_assert(public.apply_pipeline_match(f,s||'{"locations":["Bengaluru"],"countries":["IN"]}',j||'{"location":"Bengaluru","country":"US"}','2026-11-14T12:00:00Z')->>'reason'='country_filter','a different country remains rejected');
  perform public.test_apply_pipeline_assert(public.apply_pipeline_match(f,s||'{"locations":["Bengaluru"],"countries":["IN"]}',(j||'{"location":"Bengaluru"}')-'country','2026-11-14T12:00:00Z')->>'reason'='country_filter','missing country is not guessed from the city');
end $$;
rollback;
