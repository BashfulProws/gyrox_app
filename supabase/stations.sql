-- ---------------------------------------------------------------------------
-- GYROX stations: 16 stations, allotted by the admin on the day (12 Dec, Goutam).
--   1. The 1 km runs of lane A are AR1-AR4 (were R1-R4); lane B stays BR1-BR4.
--   2. Volunteers are NOT pre-assigned. They log in, then the admin allots a station
--      (admin_set_station). Until then the phone shows a waiting screen.
--      One volunteer per station (DESK, the registration desk, may have several).
--   3. All old fixed assignments are cleared.
-- Safe to re-run.
-- ---------------------------------------------------------------------------

-- Forget the pre-filled stations and old presence rows (they may name R1-R4).
update public.profiles set station = null where station is not null;
delete from public.station_presence where true;

alter table public.profiles drop constraint if exists profiles_station_check;
alter table public.profiles add constraint profiles_station_check
  check (station is null or station ~ '^(A[1-4]|B[1-4]|AR[1-4]|BR[1-4]|DESK)$');

alter table public.station_presence drop constraint if exists station_presence_post_check;
alter table public.station_presence alter column post drop not null;     -- logged in, no station yet
alter table public.station_presence add constraint station_presence_post_check
  check (post is null or post ~ '^(A[1-4]|B[1-4]|AR[1-4]|BR[1-4]|DESK)$');

-- One volunteer per station (the desk is allowed several).
drop index if exists public.profiles_station_unique;
create unique index profiles_station_unique on public.profiles (station) where station is not null and station <> 'DESK';

-- Runs of lane A are AR1-AR4.
alter table public.segments drop constraint if exists segments_check1;
alter table public.segments add constraint segments_check1 check (
  (seq % 2 = 1 and (post = 'A' || ((seq + 1) / 2) or post = 'B' || ((seq + 1) / 2)))
  or (seq % 2 = 0 and (post = 'AR' || (seq / 2) or post = 'BR' || (seq / 2))));

create or replace function public.seq_for_post(p_post text) returns integer
language sql immutable as $$
  select case
    when p_post ~ '^[AB][1-4]$'  then substr(p_post, 2, 1)::int * 2 - 1
    when p_post ~ '^[AB]R[1-4]$' then substr(p_post, 3, 1)::int * 2
  end;
$$;

create or replace function public.start_segment(p_code text, p_post text)
returns public.segments language plpgsql security definer set search_path to 'public' as $$
declare
  t public.teams;
  last public.segments;
  nxt int;
  pst text := upper(trim(p_post));
  want int := public.seq_for_post(upper(trim(p_post)));
  lane text;
  busy text;
  want_run text;
  s public.segments;
begin
  perform public.require_staff();
  perform public.require_my_post(p_post);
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
           else coalesce(lane, 'A') || 'R' || (nxt/2) end,
      pst;
  end if;
  if nxt % 2 = 0 then
    -- 1 km run: lane A teams run AR1-AR4, lane B teams run BR1-BR4. Many teams can be on one run.
    want_run := coalesce(lane, 'A') || 'R' || (nxt/2);
    if pst <> want_run then
      raise exception 'Team % races in lane %. Its run is %, not %.', t.code, coalesce(lane, 'A'), want_run, pst;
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

-- Presence: a volunteer is "logged in" with or without a station.
create or replace function public.ev_presence() returns trigger
language plpgsql security definer set search_path to 'public' as $$
declare others int;
begin
  if new.post is null then return new; end if;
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

-- Called by the volunteer phone every few seconds: marks the login on duty and returns the
-- presence row, whose post is the station allotted by the admin (null = still waiting).
create or replace function public.go_on_duty() returns public.station_presence
language plpgsql security definer set search_path to 'public' as $$
declare p public.profiles; r public.station_presence;
begin
  perform public.require_staff();
  select * into p from public.profiles where id = auth.uid();
  select * into r from public.station_presence
    where user_id = auth.uid() and signed_out_at is null and post is not distinct from p.station
    order by signed_in_at desc limit 1;
  if found then
    if r.last_seen < now() - interval '25 seconds' then
      update public.station_presence set last_seen = now() where id = r.id returning * into r;
    end if;
    return r;
  end if;
  update public.station_presence set signed_out_at = now() where user_id = auth.uid() and signed_out_at is null;
  insert into public.station_presence (post, name, user_id)
  values (p.station, coalesce(nullif(p.full_name, ''), p.username), auth.uid()) returning * into r;
  return r;
end $$;

-- Admin: allot a station to a volunteer (null or '' clears it).
create or replace function public.admin_set_station(p_user uuid, p_station text) returns jsonb
language plpgsql security definer set search_path to 'public' as $$
declare st text := nullif(upper(trim(coalesce(p_station, ''))), ''); other text; uname text;
begin
  perform public.require_admin();
  select username into uname from public.profiles where id = p_user and role = 'volunteer';
  if uname is null then raise exception 'Volunteer not found'; end if;
  if st is not null and st !~ '^(A[1-4]|B[1-4]|AR[1-4]|BR[1-4]|DESK)$' then raise exception 'Unknown station %', st; end if;
  if st is not null and st <> 'DESK' then
    select username into other from public.profiles where station = st and id <> p_user;
    if other is not null then raise exception '% is already allotted to %. Clear it there first.', st, other; end if;
  end if;
  update public.profiles set station = st where id = p_user;
  update public.station_presence set post = st where user_id = p_user and signed_out_at is null;
  return jsonb_build_object('username', uname, 'station', st);
end $$;

-- Admin: clear every allotment (start of a new day or session).
create or replace function public.admin_clear_stations() returns integer
language plpgsql security definer set search_path to 'public' as $$
declare n int;
begin
  perform public.require_admin();
  update public.profiles set station = null where station is not null;
  get diagnostics n = row_count;
  update public.station_presence set post = null where signed_out_at is null and post is not null;
  return n;
end $$;

revoke execute on function public.admin_set_station(uuid, text) from public, anon;
revoke execute on function public.admin_clear_stations() from public, anon;
grant execute on function public.admin_set_station(uuid, text) to authenticated;
grant execute on function public.admin_clear_stations() to authenticated;
