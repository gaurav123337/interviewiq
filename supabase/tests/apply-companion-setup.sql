/* Disposable database only: browser approval must not issue a worker lease or allow a second owner. */
begin;
insert into auth.users(id, email) values
  ('0a111111-1111-4111-8111-111111111111', 'companion-setup-a@example.test'),
  ('0b111111-1111-4111-8111-111111111111', 'companion-setup-b@example.test');
insert into public.entitlements(user_id, tier) values
  ('0a111111-1111-4111-8111-111111111111','platinum'),
  ('0b111111-1111-4111-8111-111111111111','platinum');
do $$
declare
  a constant uuid := '0a111111-1111-4111-8111-111111111111';
  b constant uuid := '0b111111-1111-4111-8111-111111111111';
  device constant uuid := 'd1111111-1111-4111-8111-111111111111';
  replacement constant uuid := 'd2222222-2222-4222-8222-222222222222';
  hash constant text := encode(sha256(convert_to('apply-companion-setup:device', 'UTF8')), 'hex');
  id uuid;
  result jsonb;
begin
  if has_table_privilege('authenticated','public.apply_companion_setup','SELECT') or
     has_function_privilege('anon','public.service_apply_companion_setup(text,uuid,uuid,uuid,text,text,uuid)','EXECUTE') then
    raise exception 'setup grants escaped service role';
  end if;
  id := (public.service_apply_companion_setup('begin', p_binding => device, p_hash => hash, p_label => 'Fixture PC')->>'id')::uuid;
  result := public.service_apply_companion_setup('finish', id, p_binding => device, p_hash => hash);
  if result is distinct from '{"pending":true}'::jsonb then raise exception 'an unapproved device was not kept pending'; end if;
  if exists (select 1 from public.apply_agent_bindings where apply_agent_bindings.id=device) then raise exception 'unapproved binding'; end if;
  result := public.service_apply_companion_setup('approve', id, a);
  if result is distinct from '{"approved":true}'::jsonb then raise exception 'approval failed'; end if;
  if public.service_apply_companion_setup('view', id, b) is not null then raise exception 'setup leaked across owners'; end if;
  if public.service_apply_companion_setup('approve', id, b) is not null then raise exception 'another owner could replace approval'; end if;
  if public.service_apply_companion_setup('finish', id, p_binding => device, p_hash => repeat('b',64)) is not null then raise exception 'wrong proof accepted'; end if;
  result := public.service_apply_companion_setup('finish', id, p_binding => device, p_hash => hash);
  if (result->>'bindingId')::uuid is distinct from device or not exists (select 1 from public.apply_agent_bindings q where q.id=device and q.user_id=a) then
    raise exception 'binding was not finalized for the approving owner';
  end if;
  if public.service_apply_companion_setup('finish', id, p_binding => device, p_hash => hash) is distinct from result then raise exception 'could not recover lost response'; end if;
  id := (public.service_apply_companion_setup('begin', p_binding => replacement, p_hash => repeat('c',64), p_replaces => device)->>'id')::uuid;
  if public.service_apply_companion_setup('approve', id, a) is not null then raise exception 'an active device could be replaced'; end if;
  update public.apply_agent_bindings set revoked_at = now() where apply_agent_bindings.id=device;
  if public.service_apply_companion_setup('approve', id, b) is not null then raise exception 'another owner could replace revoked binding'; end if;
  if public.service_apply_companion_setup('approve', id, a) is null then raise exception 'owner could not replace their revoked binding'; end if;
  update public.apply_companion_setup q set expires_at = now() - interval '1 second' where q.binding_id=replacement;
  if public.service_apply_companion_setup('finish', id, p_binding => replacement, p_hash => repeat('c',64)) is not null then raise exception 'expired proof accepted'; end if;
end;
$$;
rollback;
