-- =====================================================================
-- GYROX penalty types (13 Dec 2026, Goutam). Safe to re-run.
--  * penalty_types: name + seconds, edited by the admin in Setup. No delete: deactivate instead.
--  * A volunteer taps Add penalty and picks a type. The penalty row stores the type and the
--    seconds AT THAT TIME, so changing a type later never rewrites past results.
--  * Seed: ONE placeholder "General" = 10 s so the app works today. Real types come from the admin.
-- =====================================================================
create table if not exists public.penalty_types (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) > 0),
  seconds numeric(6,1) not null check (seconds > 0),
  active boolean not null default true,
  sort int not null default 0,
  created_at timestamptz not null default now()
);
create unique index if not exists penalty_types_name_uq on public.penalty_types (lower(trim(name)));
alter table public.penalty_types enable row level security;
drop policy if exists staff_read on public.penalty_types;
create policy staff_read on public.penalty_types for select to authenticated using (public.is_staff());
drop policy if exists admin_write on public.penalty_types;
create policy admin_write on public.penalty_types for all to authenticated using (public.is_admin()) with check (public.is_admin());
revoke all on public.penalty_types from anon, authenticated;
grant select, insert, update on public.penalty_types to authenticated;

drop trigger if exists audit_penalty_types on public.penalty_types;
create trigger audit_penalty_types after insert or update or delete on public.penalty_types for each row execute function public.audit_trigger();
do $$ begin alter publication supabase_realtime add table public.penalty_types; exception when duplicate_object then null; end $$;

insert into public.penalty_types (name, seconds, sort)
select 'General', 10, 1 where not exists (select 1 from public.penalty_types);

alter table public.penalties add column if not exists type_id uuid references public.penalty_types(id);
alter table public.penalties add column if not exists type_name text;
update public.penalties set type_name = coalesce(type_name, 'General') where type_name is null and deleted_at is null and reason like 'Tapped at %';

-- The old two-argument tap is replaced: a tap always names a type.
drop function if exists public.penalty_tap(text, text);
create or replace function public.penalty_tap(p_code text, p_post text, p_type uuid) returns int
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  s public.segments;
  ty public.penalty_types;
  pst text := upper(trim(p_post));
  n int;
begin
  perform public.require_staff();
  perform public.require_my_post(pst);
  select * into ty from public.penalty_types where id = p_type and active;
  if ty.id is null then raise exception 'That penalty type is not available'; end if;
  t := public.find_team(p_code);
  select * into s from public.segments where team_id = t.id and post = pst and ended_at is null order by started_at desc limit 1;
  if s.id is null then raise exception 'No team is running at % right now', pst; end if;
  insert into public.penalties (team_id, seq, post, seconds, reason, created_by, segment_id, type_id, type_name)
  values (t.id, s.seq, pst, ty.seconds, ty.name, auth.uid(), s.id, ty.id, ty.name);
  select count(*) into n from public.penalties where segment_id = s.id and deleted_at is null;
  return n;
end $$;
revoke all on function public.penalty_tap(text, text, uuid) from public, anon;
grant execute on function public.penalty_tap(text, text, uuid) to authenticated;
