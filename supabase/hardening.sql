-- =====================================================================
-- GYROX hardening after the security review of simplify.sql (13 Dec 2026). Safe to re-run.
--  1. A volunteer login can only start/stop at its OWN assigned station (profiles.station),
--     checked in the database, not just on the page. Admins are exempt.
--  2. Functions: nothing writable is callable without a login any more (anon); internal helpers
--     (emit, triggers) are not callable by signed-in volunteers (no forged alerts).
--  3. Table privileges TRUNCATE / REFERENCES / TRIGGER removed from anon and authenticated.
--  4. profiles: own-row read also needs a live session.
--  5. Changing a password ends every login of that account.
-- =====================================================================

create or replace function public.require_my_post(p_post text) returns void
language plpgsql stable security definer set search_path = public as $$
declare st text;
begin
  if public.is_admin() then return; end if;
  select station into st from public.profiles where id = auth.uid();
  if st is null or st <> upper(trim(p_post)) then
    raise exception 'This login is assigned to %. It cannot record at %.', coalesce(st, 'no station'), upper(trim(p_post)) using errcode = '42501';
  end if;
end $$;

-- start_segment: same as simplify.sql plus the station check (no CASE inside an IF condition).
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
           else case when lane = 'B' then 'BR' else 'R' end || (nxt/2) end,
      pst;
  end if;
  if nxt % 2 = 0 then
    want_run := case when lane = 'B' then 'BR' else 'R' end || (nxt/2);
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

create or replace function public.end_segment(p_code text, p_post text) returns public.segments
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  s public.segments;
begin
  perform public.require_staff();
  perform public.require_my_post(p_post);
  t := public.find_team(p_code);
  select * into s from public.segments where team_id = t.id and ended_at is null for update;
  if not found then raise exception 'Team % is not on a station or run right now', t.code; end if;
  if s.post <> upper(trim(p_post)) and not public.is_admin() then
    raise exception 'Team % is on %, not %', t.code, s.post, upper(trim(p_post));
  end if;
  if exists (select 1 from public.pauses where team_id = t.id and resumed_at is null) then
    raise exception 'Team % is paused. Resume it before stopping.', t.code;
  end if;
  update public.segments set ended_at = now(), ended_by = auth.uid() where id = s.id returning * into s;
  return s;
end $$;

-- 2. Function privileges
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig, p.proname, p.prorettype
           from pg_proc p where p.pronamespace = 'public'::regnamespace and p.prokind = 'f' loop
    execute format('revoke execute on function %s from public, anon', f.sig);
    if f.proname in ('board_public', 'team_public', 'team_names', 'server_now', 'seq_for_post', 'seq_label', 'fmt_dur', 'gen_team_code') then
      execute format('grant execute on function %s to anon, authenticated', f.sig);
    end if;
    if f.proname = 'emit' or f.proname = 'rls_auto_enable' or f.proname = 'audit_trigger' or f.proname like 'ev\_%' or f.proname = 'outbox_sim_guard' then
      execute format('revoke execute on function %s from authenticated', f.sig);
    end if;
  end loop;
end $$;
grant execute on function public.is_staff(), public.is_admin(), public.session_ok() to authenticated;

-- 3. Table privileges nobody needs through the API
do $$ declare t record; begin
  for t in select tablename from pg_tables where schemaname = 'public' loop
    execute format('revoke truncate, references, trigger on public.%I from anon, authenticated', t.tablename);
  end loop;
end $$;

-- 4. profiles: the own-row read also needs a live session
drop policy if exists staff_read on public.profiles;
create policy staff_read on public.profiles for select to authenticated
  using (public.is_staff() or (public.session_ok() and id = auth.uid()));

-- 5. New password = every old login of that account ends
create or replace function public.admin_set_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions, auth as $$
begin
  perform public.require_admin();
  if length(coalesce(p_password, '')) < 6 then raise exception 'Password must be at least 6 characters'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now()
    where id = p_user;
  update public.station_presence set signed_out_at = now() where user_id = p_user and signed_out_at is null;
  delete from auth.sessions where user_id = p_user;
end $$;
revoke execute on function public.admin_set_password(uuid, text) from public, anon;
