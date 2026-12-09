-- The underlying reports stay admin-only (jobs-fetch-reports.sql). The signed-in
-- Jobs page can see provider-level timing and state, not boards or raw reports.
create or replace function public.job_feed_status()
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null then
    raise exception 'Sign in to see job feed status' using errcode = '42501';
  end if;

  return (
    with providers(source, stale_after) as (values
      ('greenhouse', interval '24 hours'), ('ashby', interval '24 hours'),
      ('lever', interval '24 hours'), ('workday', interval '24 hours'),
      ('remoteok', interval '24 hours'), ('rss', interval '24 hours'),
      ('playwright', interval '48 hours')
    ), reports as (
      select id, ran_at, per_source,
        case when jsonb_typeof(errors) = 'object' then errors else '{}'::jsonb end as errors
      from public.jobs_fetch_reports
    ), attempts as (
      select r.id, r.ran_at, split_part(label.key, ':', 1) as source,
        r.per_source -> label.key as found,
        jsonb_typeof(r.errors -> label.key) = 'string' and btrim(r.errors ->> label.key) <> '' as failed
      from reports r
      cross join lateral (
        select key from jsonb_object_keys(case when jsonb_typeof(r.per_source) = 'object' then r.per_source else '{}'::jsonb end) as counts(key)
        union
        select key from jsonb_object_keys(r.errors) as errors(key)
      ) label
      where jsonb_typeof(r.per_source) = 'object' and split_part(label.key, ':', 1) <> 'playwright'
      union all
      select r.id, r.ran_at, 'playwright', item -> 'found',
        (jsonb_typeof(item -> 'error') = 'string' and btrim(item ->> 'error') <> '')
        or (jsonb_typeof(r.errors -> (item ->> 'targetId')) = 'string' and btrim(r.errors ->> (item ->> 'targetId')) <> '')
      from reports r
      cross join lateral jsonb_array_elements(case when jsonb_typeof(r.per_source) = 'array' then r.per_source else '[]'::jsonb end) target(item)
      where jsonb_typeof(item -> 'targetId') = 'string' and btrim(item ->> 'targetId') <> ''
    ), counts as (
      select a.*, case when jsonb_typeof(a.found) = 'number' then a.found::numeric end as n
      from attempts a join providers p using (source)
    ), outcomes as (
      select id, ran_at, source, case
        when failed then 'failed'
        when n = 0 then 'empty'
        when n > 0 and trunc(n) = n then 'healthy'
      end as state
      from counts
    ), runs as (
      -- A provider with useful postings can have a failing sibling board.
      -- If none returned jobs, prefer a real failure over a partial empty.
      select id, ran_at, source, case
        when bool_or(state = 'healthy') then 'healthy'
        when bool_or(state = 'failed') then 'failed'
        else 'empty'
      end as state
      from outcomes where state is not null group by id, ran_at, source
    ), latest as (
      select distinct on (source) source, ran_at, state
      from runs order by source, ran_at desc, id desc
    ), succeeded as (
      select source, max(ran_at) as ran_at
      from runs where state in ('healthy', 'empty') group by source
    )
    select jsonb_agg(jsonb_build_object(
      'source', p.source,
      'state', case
        when a.ran_at is null then 'unknown'
        when a.state = 'failed' then 'failed'
        when a.ran_at < now() - p.stale_after then 'stale'
        else a.state
      end,
      'attemptedAt', a.ran_at,
      'succeededAt', s.ran_at
    ) order by p.source)
    from providers p
    left join latest a using (source)
    left join succeeded s using (source)
  );
end;
$$;

revoke all on function public.job_feed_status() from public, anon, authenticated, service_role;
grant execute on function public.job_feed_status() to authenticated;
