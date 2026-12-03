/* Browser-approved companion enrollment. No bearer is issued to the browser:
   the native client generates it; only its hash is stored here. */
create table if not exists public.apply_companion_setup (
  id uuid primary key default gen_random_uuid(),
  binding_id uuid not null unique,
  token_hash text not null check (token_hash ~ '^[0-9a-f]{64}$'),
  label text not null check (char_length(label) between 1 and 80),
  replaces uuid,
  owner_id uuid references auth.users(id) on delete cascade,
  expires_at timestamptz not null default (now() + interval '5 minutes'),
  completed boolean not null default false,
  check (replaces is distinct from binding_id)
);
alter table public.apply_companion_setup enable row level security;
revoke all on table public.apply_companion_setup from public, anon, authenticated;
grant select, insert, update, delete on table public.apply_companion_setup to service_role;
create index if not exists apply_companion_setup_expiry_idx on public.apply_companion_setup(expires_at);

create or replace function public.service_apply_companion_setup(
  p_step text, p_id uuid default null, p_user uuid default null, p_binding uuid default null,
  p_hash text default null, p_label text default null, p_replaces uuid default null
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  r public.apply_companion_setup;
begin
  if p_step = 'begin' then
    delete from public.apply_companion_setup where expires_at < now();
    insert into public.apply_companion_setup(binding_id, token_hash, label, replaces)
    values(p_binding, p_hash, coalesce(nullif(left(btrim(p_label), 80), ''), 'Windows PC'), p_replaces)
    returning * into r;
    return jsonb_build_object('id', r.id, 'expiresAt', r.expires_at);
  end if;

  select * into r from public.apply_companion_setup where id = p_id and expires_at > clock_timestamp() for update;
  if not found then return null; end if;

  if p_step in ('view', 'approve') then
    if not public.service_apply_agent_has_access(p_user) or (r.owner_id is not null and r.owner_id is distinct from p_user) then return null; end if;
    if r.replaces is not null and not exists (
      select 1 from public.apply_agent_bindings b where b.id = r.replaces and b.user_id = p_user and b.revoked_at is not null
    ) then return null; end if;
    if p_step = 'view' then
      return jsonb_build_object('label', r.label, 'repair', r.replaces is not null, 'approved', r.owner_id is not null, 'paired', r.completed);
    end if;
    update public.apply_companion_setup set owner_id = p_user where id = r.id and owner_id is null;
    return jsonb_build_object('approved', true);
  end if;

  if p_step <> 'finish' or p_binding is distinct from r.binding_id or p_hash is distinct from r.token_hash then return null; end if;
  if r.owner_id is null then return jsonb_build_object('pending', true); end if;
  if not public.service_apply_agent_has_access(r.owner_id) then return null; end if;
  if r.replaces is not null and not exists (
    select 1 from public.apply_agent_bindings b where b.id = r.replaces and b.user_id = r.owner_id and b.revoked_at is not null
  ) then return null; end if;
  if r.completed then
    -- A lost response can be retried without issuing a second binding.
    if not exists (select 1 from public.apply_agent_bindings b where b.id = r.binding_id and b.revoked_at is null) then return null; end if;
  else
    insert into public.apply_agent_bindings(id, user_id, token_hash, label) values(r.binding_id, r.owner_id, r.token_hash, r.label);
    update public.apply_companion_setup set completed = true where id = r.id;
  end if;
  return jsonb_build_object('bindingId', r.binding_id);
end;
$$;
revoke all on function public.service_apply_companion_setup(text, uuid, uuid, uuid, text, text, uuid) from public, anon, authenticated;
grant execute on function public.service_apply_companion_setup(text, uuid, uuid, uuid, text, text, uuid) to service_role;
