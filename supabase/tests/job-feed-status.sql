-- Disposable test only. Run after auto-apply-bootstrap.sql,
-- jobs-fetch-reports.sql, and 20261208090000_job_feed_status.sql.
begin;
truncate public.jobs_fetch_reports;
-- Mimic a Supabase project where the table is API-visible but protected by RLS.
grant select on public.jobs_fetch_reports to authenticated;

insert into public.jobs_fetch_reports(ran_at, total, per_source, errors) values
  (now() - interval '50 hours', 4, '{"rss:https://private-feed.example.test/token":4}', '{}'),
  (now() - interval '2 hours', 8, '{"greenhouse:private-board":6,"workday:old-success":2}', '{}'),
  (now() - interval '1 hour', 3, '{"greenhouse:another-private-board":3,"workday:failed-board":0,"lever:empty-board":0,"ashby:malformed":"99","unknown:hide-me":10}', '{"workday:failed-board":"private traceback","ashby:error-only":"private response"}'),
  (now() - interval '30 minutes', 2, '[{"targetId":"private-browser-target","host":"private-host.example.test","found":2,"added":0},{"targetId":"blocked-target","found":0,"error":"private browser error"}]', '{}'),
  (now() - interval '10 minutes', 0, '{"apply-engine":0}', '{"apply-engine":"unrelated private engine activity"}');

set local role anon;
do $$ begin
  perform public.job_feed_status();
  raise exception 'anonymous RPC access should have failed';
exception when insufficient_privilege then null;
end $$;
reset role;

set local role authenticated;
do $$ begin
  perform public.job_feed_status();
  raise exception 'missing JWT subject should have failed';
exception when insufficient_privilege then null;
end $$;
select set_config('request.jwt.claim.sub', '44444444-4444-4444-8444-444444444444', true);
do $$
declare result jsonb := public.job_feed_status();
begin
  if jsonb_typeof(result) is distinct from 'array' or jsonb_array_length(result) <> 7 then
    raise exception 'expected one result per supported source: %', result;
  end if;
  if exists (
    select 1 from jsonb_array_elements(result) t(row)
    where row - array['source','state','attemptedAt','succeededAt'] <> '{}'::jsonb
       or not row ?& array['source','state','attemptedAt','succeededAt']
  ) or result::text like '%private%' or result::text like '%apply-engine%' then
    raise exception 'unexpected exposed report fields: %', result;
  end if;
  if not result @> jsonb_build_array(
    jsonb_build_object('source','greenhouse','state','healthy','attemptedAt',now() - interval '1 hour','succeededAt',now() - interval '1 hour'),
    jsonb_build_object('source','workday','state','failed','attemptedAt',now() - interval '1 hour','succeededAt',now() - interval '2 hours'),
    jsonb_build_object('source','lever','state','empty','attemptedAt',now() - interval '1 hour','succeededAt',now() - interval '1 hour'),
    jsonb_build_object('source','ashby','state','failed','attemptedAt',now() - interval '1 hour','succeededAt',null),
    jsonb_build_object('source','rss','state','stale','attemptedAt',now() - interval '50 hours','succeededAt',now() - interval '50 hours'),
    jsonb_build_object('source','playwright','state','healthy','attemptedAt',now() - interval '30 minutes','succeededAt',now() - interval '30 minutes'),
    jsonb_build_object('source','remoteok','state','unknown','attemptedAt',null,'succeededAt',null)
  ) then raise exception 'wrong provider status or last attempt/success: %', result; end if;
  if exists(select 1 from public.jobs_fetch_reports) then raise exception 'raw reports visible to non-admin'; end if;
end $$;
reset role;
rollback;
