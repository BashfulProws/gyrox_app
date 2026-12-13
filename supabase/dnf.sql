-- =====================================================================
-- GYROX: DNF (team quit midway) and team size (2 or 3).
-- Additive and safe to re-run. Apply in the Supabase SQL editor.
-- =====================================================================

alter table public.teams add column if not exists dnf     boolean not null default false;
alter table public.teams add column if not exists dnf_at  timestamptz;
alter table public.teams add column if not exists dnf_by  uuid references public.profiles(id);
alter table public.teams add column if not exists dnf_note text;
alter table public.teams add column if not exists size    smallint;
do $$ begin
  alter table public.teams add constraint teams_size_chk check (size in (2,3));
exception when duplicate_object then null; end $$;

-- Admin marks a team as DNF (did not finish) or undoes it. The team leaves its lane at once.
create or replace function public.admin_set_dnf(p_team uuid, p_dnf boolean, p_note text default null)
returns public.teams language plpgsql security definer set search_path = public as $$
declare t public.teams;
begin
  perform public.require_admin();
  update public.teams
     set dnf = p_dnf,
         dnf_at = case when p_dnf then now() else null end,
         dnf_by = case when p_dnf then auth.uid() else null end,
         dnf_note = case when p_dnf then nullif(trim(coalesce(p_note, '')), '') else null end
   where id = p_team returning * into t;
  if t.id is null then raise exception 'Team not found'; end if;
  return t;
end $$;
grant execute on function public.admin_set_dnf(uuid, boolean, text) to authenticated;

-- One alert in the admin feed when a team is marked DNF.
create or replace function public.ev_teams_dnf() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if not old.dnf and new.dnf then
    perform public.emit('high', 'dnf', new.id, null, new.name || ' did not finish (DNF)', coalesce(new.dnf_note, ''),
      'dnf:' || new.id || ':' || extract(epoch from new.dnf_at)::bigint);
  end if;
  return new;
end $$;
drop trigger if exists ev_teams_dnf on public.teams;
create trigger ev_teams_dnf after update on public.teams for each row execute function public.ev_teams_dnf();

-- The beta reset also clears DNF marks (same as before otherwise).
create or replace function public.admin_beta_reset() returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_seg int; n_pre int;
begin
  if auth.uid() is not null and not public.is_admin() then raise exception 'Admins only'; end if;
  if exists (select 1 from board_state where coalesce((state->>'live')::boolean, false)) then
    raise exception 'Event is LIVE: beta reset is disabled';
  end if;
  select count(*) into n_seg from segments;
  select count(*) into n_pre from station_presence where signed_out_at is null;
  delete from penalties where true;
  delete from pauses where true;
  delete from segments where true;
  delete from station_presence where signed_out_at is not null;
  update station_presence set signed_out_at = now() where signed_out_at is null;
  delete from outbox where status is distinct from 'sent';
  update teams set arrived_at = null, ready_at = null, called_at = null, lane = null,
         no_show = false, dq = false, dq_reason = null, dq_by = null, dq_at = null,
         dnf = false, dnf_at = null, dnf_by = null, dnf_note = null
   where arrived_at is not null or ready_at is not null or called_at is not null
      or lane is not null or coalesce(no_show,false) or coalesce(dq,false) or coalesce(dnf,false);
  delete from events where true;
  insert into audit_log(actor, tbl, op, new_row)
  values (auth.uid(), 'all', 'BETA_RESET', jsonb_build_object('segments', n_seg, 'presence', n_pre));
  return jsonb_build_object('ok', true, 'segments', n_seg, 'presence', n_pre);
end $$;
