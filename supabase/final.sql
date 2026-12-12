-- =====================================================================
-- GYROX final add-on: simulation (sandbox) mode, admin notification feed,
-- volunteer station sign-in / handover. Additive and safe to re-run.
-- Never touches audit_log.
-- =====================================================================

-- ---------------------------------------------------------------------
-- Simulation flag lives in event_config.cfg.sandbox (admin toggles it).
-- ---------------------------------------------------------------------
create or replace function public.sim_on() returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select (cfg->>'sandbox')::boolean from public.event_config where id = 1), false);
$$;
grant execute on function public.sim_on() to authenticated;

-- Every race row made while simulation is on is marked, so reset wipes only those.
alter table public.segments  add column if not exists simulation boolean not null default public.sim_on();
alter table public.pauses    add column if not exists simulation boolean not null default public.sim_on();
alter table public.penalties add column if not exists simulation boolean not null default public.sim_on();
alter table public.outbox    add column if not exists simulation boolean not null default public.sim_on();

-- WhatsApp is blocked in simulation: a simulation message can never be approved or sent.
-- Approving one marks it skipped ("Simulation: not sent"), so the admin can still practise the flow.
create or replace function public.outbox_sim_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then new.simulation := new.simulation or public.sim_on(); end if;
  if new.simulation and new.status in ('approved','sending','sent') then
    new.status := 'skipped';
    new.error := 'Simulation: not sent';
  end if;
  return new;
end $$;
drop trigger if exists outbox_sim_guard on public.outbox;
create trigger outbox_sim_guard before insert or update on public.outbox
  for each row execute function public.outbox_sim_guard();

-- ---------------------------------------------------------------------
-- Volunteer station sign-in (shift handover). One row per sign-in.
-- ---------------------------------------------------------------------
create table if not exists public.station_presence (
  id            uuid primary key default gen_random_uuid(),
  post          text not null check (post ~ '^(A[1-4]|B[1-4]|R[1-4]|DESK)$'),
  name          text not null,
  user_id       uuid default auth.uid() references public.profiles(id),
  signed_in_at  timestamptz not null default now(),
  last_seen     timestamptz not null default now(),
  signed_out_at timestamptz,
  simulation    boolean not null default public.sim_on()
);
create index if not exists station_presence_open on public.station_presence (post) where signed_out_at is null;
alter table public.station_presence enable row level security;
drop policy if exists staff_read on public.station_presence;
drop policy if exists staff_ins on public.station_presence;
drop policy if exists staff_upd on public.station_presence;
drop policy if exists admin_all on public.station_presence;
create policy staff_read on public.station_presence for select to authenticated using (public.is_staff());
create policy staff_ins  on public.station_presence for insert to authenticated with check (public.is_staff() and user_id = auth.uid());
create policy staff_upd  on public.station_presence for update to authenticated using (public.is_staff() and user_id = auth.uid()) with check (public.is_staff());
create policy admin_all  on public.station_presence for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- ---------------------------------------------------------------------
-- Notification feed. tier: critical / high / normal / info.
-- Filled by database triggers (nothing is missed if the admin screen was closed)
-- and by the admin screen's monitor (late teams, queues, uncovered stations).
-- ---------------------------------------------------------------------
create table if not exists public.events (
  id          uuid primary key default gen_random_uuid(),
  at          timestamptz not null default now(),
  tier        text not null check (tier in ('critical','high','normal','info')),
  kind        text not null,
  ref         text unique,
  team_id     uuid references public.teams(id) on delete cascade,
  post        text,
  title       text not null,
  body        text not null default '',
  data        jsonb not null default '{}'::jsonb,
  actor       uuid default auth.uid(),
  actor_name  text,
  simulation  boolean not null default public.sim_on(),
  ack_at      timestamptz,
  ack_by      uuid references public.profiles(id),
  resolution  text
);
create index if not exists events_at on public.events (at desc);
alter table public.events enable row level security;
drop policy if exists staff_read on public.events;
drop policy if exists admin_all on public.events;
create policy staff_read on public.events for select to authenticated using (public.is_staff());
create policy admin_all  on public.events for all to authenticated using (public.is_admin()) with check (public.is_admin());

create or replace function public.emit(p_tier text, p_kind text, p_team uuid, p_post text, p_title text, p_body text default '', p_ref text default null, p_data jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  select coalesce(nullif(full_name,''), username) into nm from public.profiles where id = auth.uid();
  insert into public.events (tier, kind, team_id, post, title, body, ref, data, actor_name)
  values (p_tier, p_kind, p_team, p_post, p_title, coalesce(p_body,''), p_ref, coalesce(p_data,'{}'::jsonb), nm)
  on conflict (ref) do nothing;
end $$;

-- Volunteers raise issues and lane-switch requests through this (tier is fixed per kind).
create or replace function public.staff_event(p_kind text, p_post text, p_team uuid, p_title text, p_body text default '', p_data jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare tier text;
begin
  perform public.require_staff();
  tier := case p_kind when 'issue' then 'critical' when 'lane_req' then 'critical' when 'help' then 'critical' when 'note' then 'normal' else null end;
  if tier is null then raise exception 'Unknown kind %', p_kind; end if;
  perform public.emit(tier, p_kind, p_team, upper(p_post), p_title, p_body, null, p_data);
end $$;
grant execute on function public.staff_event(text, text, uuid, text, text, jsonb) to authenticated;

create or replace function public.fmt_dur(p interval) returns text language sql immutable as $$
  select to_char(p, 'FMMI:SS');
$$;

-- Segments: start, move to next station, station/run done, finish.
create or replace function public.ev_segments() returns trigger
language plpgsql security definer set search_path = public as $$
declare nm text; lbl text;
begin
  select name into nm from public.teams where id = coalesce(new.team_id, old.team_id);
  if tg_op = 'INSERT' then
    lbl := public.seq_label(new.seq);
    if new.seq = 1 then
      perform public.emit('normal', 'start', new.team_id, new.post, nm || ' started the race on ' || new.post, '', 'seg-start:' || new.id);
    else
      perform public.emit('normal', 'move', new.team_id, new.post, nm || ' started ' || new.post, lbl, 'seg-start:' || new.id);
    end if;
  elsif tg_op = 'UPDATE' and old.ended_at is null and new.ended_at is not null then
    if new.seq = 8 then
      perform public.emit('normal', 'finish', new.team_id, new.post, nm || ' finished the race', '', 'seg-end:' || new.id);
    else
      perform public.emit('info', 'done', new.team_id, new.post, nm || ' done ' || new.post || ' (' || public.fmt_dur(new.ended_at - new.started_at) || ')',
        case when new.post !~ '^R' then new.post || ' is free' else '' end, 'seg-end:' || new.id || ':' || extract(epoch from new.ended_at)::bigint);
    end if;
  elsif tg_op = 'UPDATE' and old.ended_at is not null and new.ended_at is null then
    perform public.emit('info', 'undo', new.team_id, new.post, nm || ': stop on ' || new.post || ' undone', '', null);
  elsif tg_op = 'DELETE' then
    perform public.emit('info', 'undo', old.team_id, old.post, coalesce(nm, 'Team') || ': start on ' || old.post || ' removed', '', null);
  end if;
  return coalesce(new, old);
end $$;
drop trigger if exists ev_segments on public.segments;
create trigger ev_segments after insert or update or delete on public.segments for each row execute function public.ev_segments();

-- Pauses: unexpected pause is critical, "station busy" is high; resume is normal.
create or replace function public.ev_pauses() returns trigger
language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  select name into nm from public.teams where id = new.team_id;
  if tg_op = 'INSERT' then
    perform public.emit(case when new.reason ilike 'station busy%' then 'high' else 'critical' end, 'pause', new.team_id, new.post,
      nm || ' paused' || coalesce(' at ' || new.post, ''), new.reason, 'pause:' || new.id);
  elsif old.reason is distinct from new.reason and new.resumed_at is null then
    update public.events set body = new.reason,
      tier = case when new.reason ilike 'station busy%' then 'high' else 'critical' end
      where ref = 'pause:' || new.id;
  elsif old.resumed_at is null and new.resumed_at is not null then
    perform public.emit('normal', 'resume', new.team_id, new.post, nm || ' resumed',
      'Paused ' || public.fmt_dur(new.resumed_at - new.paused_at) || ' · ' || new.reason, 'resume:' || new.id);
    update public.events set ack_at = coalesce(ack_at, now()), resolution = coalesce(resolution, 'resumed') where ref = 'pause:' || new.id;
  end if;
  return new;
end $$;
drop trigger if exists ev_pauses on public.pauses;
create trigger ev_pauses after insert or update on public.pauses for each row execute function public.ev_pauses();

-- Penalties: critical (check it is right); deleting one is info.
create or replace function public.ev_penalties() returns trigger
language plpgsql security definer set search_path = public as $$
declare nm text;
begin
  select name into nm from public.teams where id = new.team_id;
  if tg_op = 'INSERT' then
    perform public.emit('critical', 'penalty', new.team_id, new.post, '+' || new.seconds || 's penalty: ' || nm, new.reason, 'pen:' || new.id);
  elsif old.deleted_at is null and new.deleted_at is not null then
    perform public.emit('info', 'penalty_del', new.team_id, new.post, 'Penalty removed: ' || nm, coalesce(new.delete_reason, ''), null);
  end if;
  return new;
end $$;
drop trigger if exists ev_penalties on public.penalties;
create trigger ev_penalties after insert or update on public.penalties for each row execute function public.ev_penalties();

-- Teams: check-in (with lateness), sent to start, lane change, DQ, no-show.
create or replace function public.ev_teams() returns trigger
language plpgsql security definer set search_path = public as $$
declare late int;
begin
  if old.arrived_at is null and new.arrived_at is not null then
    late := case when new.report_at is not null then round(extract(epoch from new.arrived_at - new.report_at) / 60) end;
    perform public.emit('normal', 'checkin', new.id, 'DESK', new.name || ' checked in',
      case when late is null then 'no report time' when late > 2 then late || ' min late' when late < -2 then (-late) || ' min early' else 'on time' end,
      'checkin:' || new.id || ':' || extract(epoch from new.arrived_at)::bigint);
  end if;
  if old.called_at is null and new.called_at is not null then
    perform public.emit('normal', 'release', new.id, coalesce(new.lane, '') || '1', new.name || ' sent to ' || coalesce(new.lane, '?') || '1', '',
      'rel:' || new.id || ':' || extract(epoch from new.called_at)::bigint);
  end if;
  if old.lane is not null and new.lane is not null and old.lane <> new.lane then
    perform public.emit('high', 'lane_switch', new.id, null, new.name || ' moved to lane ' || new.lane, 'was lane ' || old.lane, null);
  end if;
  if not old.dq and new.dq then
    perform public.emit('critical', 'dq', new.id, null, new.name || ' disqualified', coalesce(new.dq_reason, ''), null);
  end if;
  if not old.no_show and new.no_show then
    perform public.emit('high', 'noshow', new.id, 'DESK', new.name || ' marked no-show', '', null);
  end if;
  return new;
end $$;
drop trigger if exists ev_teams on public.teams;
create trigger ev_teams after update on public.teams for each row execute function public.ev_teams();

-- Volunteers: sign-in is info; sign-out is normal (handover) or high when it leaves the post empty.
create or replace function public.ev_presence() returns trigger
language plpgsql security definer set search_path = public as $$
declare others int;
begin
  if tg_op = 'INSERT' then
    perform public.emit('info', 'vol_in', null, new.post, new.name || ' signed in at ' || new.post, '', 'vin:' || new.id);
  elsif old.signed_out_at is null and new.signed_out_at is not null then
    select count(*) into others from public.station_presence
      where post = new.post and signed_out_at is null and id <> new.id and last_seen > now() - interval '2 minutes';
    perform public.emit(case when others = 0 and new.post <> 'DESK' then 'high' else 'normal' end, 'vol_out', null, new.post,
      new.name || ' signed out of ' || new.post,
      case when others = 0 then new.post || ' has no volunteer now' else 'handover done' end, 'vout:' || new.id);
  end if;
  return new;
end $$;
drop trigger if exists ev_presence on public.station_presence;
create trigger ev_presence after insert or update on public.station_presence for each row execute function public.ev_presence();

-- ---------------------------------------------------------------------
-- Reset simulation: wipes ONLY rows made in simulation (timings, pauses, penalties,
-- notifications, sign-ins, messages) and the check-ins of teams that have no real
-- timings. Keeps teams, report times and the audit log. Only while simulation is on.
-- ---------------------------------------------------------------------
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
  delete from public.events where simulation;
  return jsonb_build_object('segments', n_seg, 'teams', n_team);
end $$;
grant execute on function public.admin_sim_reset() to authenticated;

-- Realtime + grants (this project has no default table grants).
do $$
declare tbl text;
begin
  foreach tbl in array array['events','station_presence'] loop
    begin execute format('alter publication supabase_realtime add table public.%I', tbl);
    exception when duplicate_object then null; end;
  end loop;
end $$;
grant select, insert, update, delete on public.events, public.station_presence to authenticated;
