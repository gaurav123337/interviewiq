/* P3.1 match explanations. Apply after 20261210090000_greenhouse_eu_manual_review.

   Two narrow, guarded changes, applied to both preview surfaces:
   1. Country filters compare through apply_pipeline_country on both operands,
      so a verified job country of "India" matches a saved "IN" (and vice
      versa). Missing country evidence still fails the filter; the city is
      never promoted to a country here.
   2. Exact preview and the feed shortlist return no percentage when the
      matcher stopped before scoring. A genuine scored result of 0
      (below_threshold) stays 0. The exact preview also returns the saved age
      limit for an honest age explanation. */

begin;

do $$
declare
  body text := replace(pg_get_functiondef('public.apply_pipeline_match(jsonb,jsonb,jsonb,timestamptz)'::regprocedure), E'\r\n', E'\n');
  old_part text := $was$if jsonb_array_length(p_settings->'countries')>0 and not exists(select 1 from jsonb_array_elements_text(p_settings->'countries') x where lower(btrim(x))=lower(btrim(p_job->>'country'))) then return jsonb_build_object('score',0,'reason','country_filter'); end if;$was$;
  new_part text := $now$if jsonb_array_length(p_settings->'countries')>0 and not exists(select 1 from jsonb_array_elements_text(p_settings->'countries') x where btrim(x)<>'' and public.apply_pipeline_country(btrim(x))=public.apply_pipeline_country(coalesce(p_job->>'country',''))) then return jsonb_build_object('score',0,'reason','country_filter'); end if;$now$;
begin
  if to_regprocedure('public.apply_pipeline_country(text)') is null then
    raise exception 'apply_pipeline_country is required before match explanations';
  end if;
  old_part := replace(old_part, E'\r\n', E'\n');
  new_part := replace(new_part, E'\r\n', E'\n');
  if strpos(body, new_part) > 0 then
    if (length(body)-length(replace(body,new_part,'')))=length(new_part)
      and strpos(replace(body,new_part,''),old_part)=0 then return; end if;
  elsif (length(body)-length(replace(body,old_part,'')))=length(old_part) then
    execute replace(body, old_part, new_part); return;
  end if;
  raise exception 'country normalization requires the expected matcher body';
end $$;

do $$
declare
  body text := replace(pg_get_functiondef('public.apply_pipeline_feed_match(public.apply_verified_profiles,public.apply_pipeline_settings,jsonb,timestamptz)'::regprocedure), E'\r\n', E'\n');
  old_part text := $was$return jsonb_build_object('state',v_state,'score',v_match->'score','reason',v_reason,'matched',v_matched,'missing',v_missing);$was$;
  new_part text := $now$return jsonb_build_object('state',v_state,'score',case when v_reason in ('invalid_job_url','excluded_company','confirmed_role_required','role_filter','confirmed_locations_required','location_filter','country_filter','salary_unknown_or_below_minimum','work_authorization_unconfirmed','sponsorship_unconfirmed_or_required','posting_age_unknown_or_stale','confirmed_skills_required') then null else v_match->'score' end,'reason',v_reason,'matched',v_matched,'missing',v_missing);$now$;
begin
  old_part := replace(old_part, E'\r\n', E'\n');
  new_part := replace(new_part, E'\r\n', E'\n');
  if strpos(body, new_part) > 0 then
    if (length(body)-length(replace(body,new_part,'')))=length(new_part)
      and strpos(replace(body,new_part,''),old_part)=0 then return; end if;
  elsif (length(body)-length(replace(body,old_part,'')))=length(old_part) then
    execute replace(body, old_part, new_part); return;
  end if;
  raise exception 'feed match explanations require the expected shortlist body';
end $$;

do $$
declare
  body text := replace(pg_get_functiondef('public.apply_pipeline_exact_action(uuid,text,jsonb)'::regprocedure), E'\r\n', E'\n');
  old_part text := $was$'state',v_state,'score',v_match->'score','reason',v_reason,$was$;
  /* These reasons are returned before apply_pipeline_match computes a score.
     below_threshold is deliberately absent: a real scored zero must stay zero. */
  new_part text := $now$'state',v_state,'score',case when v_reason in ('invalid_job_url','excluded_company','confirmed_role_required','role_filter','confirmed_locations_required','location_filter','country_filter','salary_unknown_or_below_minimum','work_authorization_unconfirmed','sponsorship_unconfirmed_or_required','posting_age_unknown_or_stale','confirmed_skills_required') then null else v_match->'score' end,'reason',v_reason,'maxAgeDays',case when v_settings.user_id is null then null else (v_settings.data->>'maxAgeDays')::integer end,$now$;
begin
  old_part := replace(old_part, E'\r\n', E'\n');
  new_part := replace(new_part, E'\r\n', E'\n');
  if strpos(body, new_part) > 0 then
    if (length(body)-length(replace(body,new_part,'')))=length(new_part)
      and strpos(replace(body,new_part,''),old_part)=0 then return; end if;
  elsif (length(body)-length(replace(body,old_part,'')))=length(old_part) then
    execute replace(body, old_part, new_part); return;
  end if;
  raise exception 'match explanation requires the expected exact-preview body';
end $$;

do $$ begin
  if strpos(pg_get_functiondef('public.apply_pipeline_exact_action(uuid,text,jsonb)'::regprocedure), $q$'maxAgeDays',$q$) = 0 then
    raise exception 'match explanation postcondition failed';
  end if;
  if strpos(pg_get_functiondef('public.apply_pipeline_feed_match(public.apply_verified_profiles,public.apply_pipeline_settings,jsonb,timestamptz)'::regprocedure), $q$case when v_reason in$q$) = 0 then
    raise exception 'feed match explanation postcondition failed';
  end if;
end $$;

commit;
