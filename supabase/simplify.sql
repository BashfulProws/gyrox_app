-- =====================================================================
-- Apply AFTER schema.sql, final.sql and the other add-ons. Re-running final.sql later would bring simulation back: do not.
-- GYROX post-meeting simplification (13 Dec 2026). Safe to re-run.
--  1. Real sign-out: every staff check also checks that the login (auth session)
--     still exists. Sign out deletes the session, so the old token stops working
--     at once for every read, write and RPC, and cannot be refreshed.
--  2. Fixed station per volunteer account (profiles.station); going on duty is
--     automatic at that station. No post changing, no moving, no rotation.
--  3. Simulation removed (flag, guard trigger, reset RPC, simulation columns).
--  4. Separate 1 km runs per lane: R1-R4 for lane A, BR1-BR4 for lane B.
--  5. penalties.segment_id (optional) so penalties can later belong to one run.
-- =====================================================================

-- ---------------------------------------------------------------------
-- 1. Sessions
-- ---------------------------------------------------------------------
create or replace function public.session_ok() returns boolean
language sql stable security definer set search_path = public, auth as $$
  select auth.uid() is not null and exists (
    select 1 from auth.sessions s
    where s.id = nullif(auth.jwt() ->> 'session_id', '')::uuid
      and s.user_id = auth.uid()
      and (s.not_after is null or s.not_after > now()));
$$;

create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select public.session_ok() and exists (select 1 from public.profiles where id = auth.uid() and active);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select public.session_ok() and exists (select 1 from public.profiles where id = auth.uid() and active and role = 'admin');
$$;

-- The phone asks this every few seconds; false = signed out (by itself, the admin or another device).
create or replace function public.session_alive() returns boolean
language sql stable security definer set search_path = public as $$ select public.is_staff(); $$;

-- ---------------------------------------------------------------------
-- 2. Fixed stations
-- ---------------------------------------------------------------------
alter table public.profiles add column if not exists station text;
alter table public.profiles drop constraint if exists profiles_station_check;
alter table public.profiles add constraint profiles_station_check
  check (station is null or station ~ '^(A[1-4]|B[1-4]|R[1-4]|BR[1-4]|DESK)$');

alter table public.station_presence drop constraint if exists station_presence_post_check;
alter table public.station_presence add constraint station_presence_post_check
  check (post ~ '^(A[1-4]|B[1-4]|R[1-4]|BR[1-4]|DESK)$');

-- On duty = signed in at the account's own station. Called right after login.
create or replace function public.go_on_duty() returns public.station_presence
language plpgsql security definer set search_path = public as $$
declare p public.profiles; r public.station_presence;
begin
  perform public.require_staff();
  select * into p from public.profiles where id = auth.uid();
  if p.station is null then raise exception 'No station is assigned to %. Ask the admin.', p.username; end if;
  select * into r from public.station_presence
    where user_id = auth.uid() and signed_out_at is null and post = p.station order by signed_in_at desc limit 1;
  if found then
    update public.station_presence set last_seen = now() where id = r.id returning * into r;
    return r;
  end if;
  update public.station_presence set signed_out_at = now() where user_id = auth.uid() and signed_out_at is null;
  insert into public.station_presence (post, name, user_id)
  values (p.station, coalesce(nullif(p.full_name, ''), p.username), auth.uid()) returning * into r;
  return r;
end $$;

-- Volunteer (or admin) signs out of this device: off duty, and this login is deleted.
create or replace function public.sign_me_out() returns void
language plpgsql security definer set search_path = public, auth as $$
begin
  if auth.uid() is null then return; end if;
  update public.station_presence set signed_out_at = now() where user_id = auth.uid() and signed_out_at is null;
  delete from auth.sessions where user_id = auth.uid() and id = nullif(auth.jwt() ->> 'session_id', '')::uuid;
end $$;

-- Admin signs a volunteer out: off duty and EVERY login of that account deleted
-- (all devices). Refresh tokens go with the sessions (on delete cascade).
create or replace function public.admin_sign_out(p_user uuid) returns jsonb
language plpgsql security definer set search_path = public, auth as $$
declare n_sess int; n_pre int;
begin
  perform public.require_admin();
  update public.station_presence set signed_out_at = now() where user_id = p_user and signed_out_at is null;
  get diagnostics n_pre = row_count;
  delete from auth.sessions where user_id = p_user;
  get diagnostics n_sess = row_count;
  delete from auth.refresh_tokens where user_id = p_user::text;
  insert into public.audit_log(actor, tbl, op, row_id, new_row)
  values (auth.uid(), 'auth.sessions', 'ADMIN_SIGN_OUT', p_user, jsonb_build_object('sessions', n_sess, 'presence', n_pre));
  return jsonb_build_object('sessions', n_sess, 'presence', n_pre);
end $$;

revoke all on function public.session_ok(), public.session_alive(), public.go_on_duty(), public.sign_me_out(), public.admin_sign_out(uuid) from public, anon;
grant execute on function public.session_ok(), public.session_alive(), public.go_on_duty(), public.sign_me_out(), public.admin_sign_out(uuid) to authenticated;

-- Staff may only close their own presence row (no inserts from the page any more: go_on_duty does it).
drop policy if exists staff_ins on public.station_presence;
drop policy if exists staff_upd on public.station_presence;
create policy staff_upd on public.station_presence for update to authenticated
  using (public.is_staff() and user_id = auth.uid()) with check (public.is_staff() and user_id = auth.uid());

-- ---------------------------------------------------------------------
-- Post moving and rotation: gone.
-- ---------------------------------------------------------------------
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
      case when others = 0 then new.post || ' has no volunteer now' else 'another volunteer is still there' end, 'vout:' || new.id);
  end if;
  return new;
end $$;

drop function if exists public.admin_move_volunteer(uuid, text);
drop function if exists public.rotation_move(uuid, text);
drop function if exists public.rotation_move(text, text);
do $$ declare f record; begin
  for f in select oid::regprocedure as sig from pg_proc where pronamespace = 'public'::regnamespace and proname in ('admin_move_volunteer', 'rotation_move') loop
    execute 'drop function ' || f.sig;
  end loop;
end $$;
alter table public.station_presence drop column if exists moved_to;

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
         no_show = false, dq = false, dq_reason = null, dq_by = null, dq_at = null
   where arrived_at is not null or ready_at is not null or called_at is not null
      or lane is not null or coalesce(no_show,false) or coalesce(dq,false);
  delete from events where true;
  insert into audit_log(actor, tbl, op, new_row)
  values (auth.uid(), 'all', 'BETA_RESET', jsonb_build_object('segments', n_seg, 'presence', n_pre));
  return jsonb_build_object('ok', true, 'segments', n_seg, 'presence', n_pre);
end $$;

drop table if exists public.rotations;

-- ---------------------------------------------------------------------
-- 3. Simulation: gone. (outbox.simulation stays, default false, because the
--    WhatsApp sender on the desk PC still reads that column.)
-- ---------------------------------------------------------------------
drop trigger if exists outbox_sim_guard on public.outbox;
drop function if exists public.outbox_sim_guard();
drop function if exists public.admin_sim_reset();
alter table public.outbox alter column simulation set default false;
alter table public.segments drop column if exists simulation;
alter table public.pauses drop column if exists simulation;
alter table public.penalties drop column if exists simulation;
alter table public.events drop column if exists simulation;
alter table public.station_presence drop column if exists simulation;
drop function if exists public.sim_on();
update public.event_config
   set cfg = cfg - 'sandbox' - 'sim_day' - 'sim_date' - 'sim_start' - 'sim_speed' - 'rot_every_min' - 'rot_on'
 where id = 1;

-- ---------------------------------------------------------------------
-- 4. Separate runs per lane: lane A runs R1-R4, lane B runs BR1-BR4.
-- ---------------------------------------------------------------------
create or replace function public.seq_for_post(p_post text) returns int
language sql immutable as $$
  select case
    when p_post ~ '^[AB][1-4]$' then substr(p_post, 2, 1)::int * 2 - 1
    when p_post ~ '^R[1-4]$'    then substr(p_post, 2, 1)::int * 2
    when p_post ~ '^BR[1-4]$'   then substr(p_post, 3, 1)::int * 2
  end;
$$;

alter table public.segments drop constraint if exists segments_check1;
alter table public.segments add constraint segments_check1 check (
  (seq % 2 = 1 and post in ('A' || ((seq + 1) / 2), 'B' || ((seq + 1) / 2)))
  or (seq % 2 = 0 and post in ('R' || (seq / 2), 'BR' || (seq / 2))));

create or replace function public.start_segment(p_code text, p_post text) returns public.segments
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  last public.segments;
  nxt int;
  pst text := upper(trim(p_post));
  want int := public.seq_for_post(upper(trim(p_post)));
  lane text;
  busy text;
  s public.segments;
begin
  perform public.require_staff();
  if want is null then raise exception 'Unknown post %', p_post; end if;
  t := public.find_team(p_code);
  if t.dq then raise exception 'Team % is disqualified', t.code; end if;
  if exists (select 1 from public.pauses where team_id = t.id and resumed_at is null) then
    raise exception 'Team % is paused. Resume it first.', t.code;
  end if;
  select * into last from public.segments where team_id = t.id order by seq desc limit 1;
  if found and last.ended_at is null then
    raise exception 'Team % is still on % (%). Stop it there first.', t.code, last.post, public.seq_label(last.seq);
  end if;
  nxt := coalesce(last.seq, 0) + 1;
  if nxt > 8 then raise exception 'Team % has already finished', t.code; end if;
  lane := coalesce(t.lane, left(last.post, 1));
  if nxt <> want then
    raise exception 'Team % is due at % (%), not %', t.code, public.seq_label(nxt),
      case when nxt % 2 = 1 then coalesce(lane, 'A') || ((nxt+1)/2) || case when lane is null then ' or B' || ((nxt+1)/2) else '' end
           else case when lane = 'B' then 'BR' else 'R' end || (nxt/2) end,
      pst;
  end if;
  if nxt % 2 = 0 then
    -- 1 km run: lane A teams run R1-R4, lane B teams run BR1-BR4. Many teams can be on one run.
    if pst <> case when lane = 'B' then 'BR' else 'R' end || (nxt/2) then
      raise exception 'Team % races in lane %. Its run is %, not %.', t.code, coalesce(lane, 'A'),
        case when lane = 'B' then 'BR' else 'R' end || (nxt/2), pst;
    end if;
  else
    if lane is not null and left(pst, 1) <> lane then
      raise exception 'Team % races in lane %. Start it on %, not %.', t.code, lane, lane || ((nxt+1)/2), pst;
    end if;
    select tt.code into busy from public.segments ss join public.teams tt on tt.id = ss.team_id
      where ss.post = pst and ss.ended_at is null limit 1;
    if busy is not null then
      raise exception '% is busy with team %. Pause this team (reason: station busy) until it frees.', pst, busy;
    end if;
    if t.lane is null then update public.teams set lane = left(pst, 1) where id = t.id; end if;
  end if;
  insert into public.segments (team_id, seq, post, started_by)
  values (t.id, nxt, pst, auth.uid()) returning * into s;
  return s;
end $$;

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
        case when new.seq % 2 = 1 then new.post || ' is free' else '' end, 'seg-end:' || new.id || ':' || extract(epoch from new.ended_at)::bigint);
    end if;
  elsif tg_op = 'UPDATE' and old.ended_at is not null and new.ended_at is null then
    perform public.emit('info', 'undo', new.team_id, new.post, nm || ': stop on ' || new.post || ' undone', '', null);
  elsif tg_op = 'DELETE' then
    perform public.emit('info', 'undo', old.team_id, old.post, coalesce(nm, 'Team') || ': start on ' || old.post || ' removed', '', null);
  end if;
  return coalesce(new, old);
end $$;

-- ---------------------------------------------------------------------
-- 5. Penalties can later point at one run (segment). Rules come later.
-- ---------------------------------------------------------------------
alter table public.penalties add column if not exists segment_id uuid references public.segments(id) on delete set null;
