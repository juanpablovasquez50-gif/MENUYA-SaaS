-- Production stabilization (Dec 2026)
-- Applied to menuya-production on 2026-12-12.
-- 1) Missing RPC used by first-login onboarding (was returning 404 in production).
create or replace function public.set_business_location_for_current_user(
  p_city text,
  p_department text
)
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_business_id uuid;
  v_city text := pg_catalog.btrim(coalesce(p_city, ''));
  v_department text := pg_catalog.btrim(coalesce(p_department, ''));
begin
  if auth.uid() is null then
    raise exception 'Debes iniciar sesión.' using errcode = '42501';
  end if;
  if pg_catalog.char_length(v_city) not between 2 and 100
     or pg_catalog.char_length(v_department) not between 2 and 100 then
    raise exception 'Ingresa una ciudad y un departamento válidos.' using errcode = '22023';
  end if;
  select b.id into v_business_id
    from public.businesses b
   where b.owner_id = auth.uid()
   order by b.created_at desc
   limit 1;
  if v_business_id is null then
    raise exception 'No encontramos un comercio asociado a esta cuenta.' using errcode = 'P0002';
  end if;
  update public.businesses
     set city = v_city,
         department = v_department,
         updated_at = pg_catalog.now()
   where id = v_business_id;
end;
$function$;

revoke all on function public.set_business_location_for_current_user(text, text) from public, anon;
grant execute on function public.set_business_location_for_current_user(text, text) to authenticated;

-- 2) SECURITY DEFINER functions that must not be callable without signing in.
revoke execute on function public.set_business_location(uuid, text, text) from public, anon;
grant execute on function public.set_business_location(uuid, text, text) to authenticated;

-- Internal helper: only called from other definer functions / triggers.
revoke execute on function public.refresh_business_verification_status(uuid) from public, anon, authenticated;

-- Trigger functions: never meant to be called through the REST API.
revoke execute on function public.create_partner_commission_after_subscription_activation() from public, anon, authenticated;
revoke execute on function public.sync_business_verification_status() from public, anon, authenticated;

-- 3) Duplicate indexes.
drop index if exists public.idx_support_conversations_agent_status;
drop index if exists public.idx_support_messages_conversation_created;

-- 4) RLS: evaluate auth.uid() once per query instead of once per row.
alter policy support_saved_replies_read on public.clickok_support_saved_replies
  using (is_active and (public.clickok_support_is_manager() or public.clickok_support_is_agent()
    or exists (select 1 from public.platform_admins p where p.user_id = (select auth.uid()))));

alter policy support_saved_replies_manage on public.clickok_support_saved_replies
  using (public.clickok_support_is_manager()
    or exists (select 1 from public.platform_admins p where p.user_id = (select auth.uid())))
  with check (public.clickok_support_is_manager()
    or exists (select 1 from public.platform_admins p where p.user_id = (select auth.uid())));

alter policy clickok_support_conversations_create on public.clickok_support_conversations
  with check (created_by = (select auth.uid()) and assigned_agent_id is null and status = 'open'
    and public.clickok_support_is_enabled() and public.clickok_support_can_access_business(business_id));

alter policy restaurant_tables_members_read on public.restaurant_tables
  using (exists (select 1 from public.business_memberships bm
    where bm.business_id = restaurant_tables.business_id and bm.user_id = (select auth.uid()) and bm.status = 'active'));

alter policy orders_waiter_read_own_business on public.orders
  using (waiter_user_id = (select auth.uid()) and exists (select 1 from public.business_memberships bm
    where bm.business_id = orders.business_id and bm.user_id = (select auth.uid())
      and bm.role = 'waiter' and bm.status = 'active'));

alter policy orders_waiter_create on public.orders
  with check (waiter_user_id = (select auth.uid()) and exists (select 1
    from public.businesses b join public.business_memberships bm on bm.business_id = b.id
    where b.id = orders.business_id and lower(coalesce(b.business_type, '')) like '%restaurante%'
      and bm.user_id = (select auth.uid()) and bm.role = 'waiter' and bm.status = 'active'));

alter policy orders_waiter_update_own on public.orders
  using (waiter_user_id = (select auth.uid()) and exists (select 1 from public.business_memberships bm
    where bm.business_id = orders.business_id and bm.user_id = (select auth.uid())
      and bm.role = 'waiter' and bm.status = 'active'))
  with check (waiter_user_id = (select auth.uid()));

alter policy support_read_states_self on public.clickok_support_read_states
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

alter policy support_events_team_read on public.clickok_support_events
  using (public.clickok_support_is_manager() or public.clickok_support_is_agent()
    or exists (select 1 from public.platform_admins p where p.user_id = (select auth.uid())));

alter policy support_events_team_insert on public.clickok_support_events
  with check (actor_user_id = (select auth.uid()) and (public.clickok_support_is_manager() or public.clickok_support_is_agent()
    or exists (select 1 from public.platform_admins p where p.user_id = (select auth.uid()))));
