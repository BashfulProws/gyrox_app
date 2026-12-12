-- =====================================================================
-- GYROX volunteer rotation: the admin approves a round of swaps (run <-> station);
-- each volunteer moves only when their post is clear, from their own phone.
-- Additive and safe to re-run.
-- =====================================================================
create table if not exists public.rotations (
  id          uuid primary key default gen_random_uuid(),
  round       int not null,
  name        text not null,                 -- volunteer's name as signed in
  from_post   text not null,
  to_post     text not null,
  swap_with   text,                          -- name of the volunteer coming to from_post
  status      text not null default 'approved' check (status in ('approved','done','cancelled')),
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid(),
  done_at     timestamptz,
  simulation  boolean not null default public.sim_on()
);
alter table public.rotations enable row level security;
drop policy if exists staff_read on public.rotations;
drop policy if exists admin_all on public.rotations;
create policy staff_read on public.rotations for select to authenticated using (public.is_staff());
create policy admin_all  on public.rotations for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Volunteer confirms the move on their phone: closes the old sign-in, opens the new one.
create or replace function public.rotation_move(p_id uuid, p_presence uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare r public.rotations; newid uuid;
begin
  perform public.require_staff();
  update public.rotations set status = 'done', done_at = now() where id = p_id and status = 'approved' returning * into r;
  if not found then raise exception 'This move is no longer open'; end if;
  update public.station_presence set signed_out_at = now() where id = p_presence and signed_out_at is null;
  insert into public.station_presence (post, name, user_id) values (r.to_post, r.name, auth.uid()) returning id into newid;
  perform public.emit('normal', 'rotation_done', null, r.to_post, r.name || ' moved ' || r.from_post || ' → ' || r.to_post, 'rotation round ' || r.round, 'rot:' || r.id);
  return newid;
end $$;
grant execute on function public.rotation_move(uuid, uuid) to authenticated;

-- Reset simulation also clears simulation rotations.
create or replace function public.admin_sim_reset() returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_seg int; n_team int;
begin
  perform public.require_admin();
  if not public.sim_on() then raise exception 'Turn simulation on first. Reset only works in simulation.'; end if;
  delete from public.penalties where simulation;
  delete from public.pauses where simulation;
  delete from public.segments where simulation;
  get diagnostics n_seg = row_count;
  update public.teams t set arrived_at = null, ready_at = null, called_at = null, lane = null, no_show = false,
    dq = false, dq_reason = null, dq_by = null, dq_at = null
    where not exists (select 1 from public.segments s where s.team_id = t.id);
  get diagnostics n_team = row_count;
  delete from public.outbox where simulation;
  delete from public.station_presence where simulation;
  delete from public.rotations where simulation;
  delete from public.events where simulation;
  return jsonb_build_object('segments', n_seg, 'teams', n_team);
end $$;

do $$ begin
  alter publication supabase_realtime add table public.rotations;
exception when duplicate_object then null; end $$;
grant select, insert, update, delete on public.rotations to authenticated;
