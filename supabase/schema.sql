-- =====================================================================
-- GYROX race timing — Supabase schema
-- Run this whole file once in Supabase → SQL Editor → New query → Run.
-- It is safe to re-run: it drops and recreates the GYROX objects.
-- WARNING: re-running wipes all GYROX data (teams, timings, logs).
-- =====================================================================

create extension if not exists pgcrypto with schema extensions;

drop table if exists public.audit_log cascade;
drop table if exists public.penalties cascade;
drop table if exists public.pauses cascade;
drop table if exists public.segments cascade;
drop table if exists public.teams cascade;
drop table if exists public.profiles cascade;

-- ---------------------------------------------------------------------
-- Tables
-- ---------------------------------------------------------------------

-- Staff accounts (volunteers/referees and admins). One row per auth user.
create table public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  username    text not null unique,
  full_name   text not null default '',
  role        text not null default 'volunteer' check (role in ('volunteer','admin')),
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);

-- Team codes: 4 characters, no look-alike characters (0/O, 1/I/L).
create or replace function public.gen_team_code() returns text
language plpgsql volatile set search_path = public as $$
declare
  alphabet text := 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  c text;
begin
  loop
    c := '';
    for i in 1..4 loop
      c := c || substr(alphabet, 1 + floor(random() * length(alphabet))::int, 1);
    end loop;
    exit when not exists (select 1 from public.teams where code = c);
  end loop;
  return c;
end $$;

create table public.teams (
  id          uuid primary key default gen_random_uuid(),
  code        text not null unique,
  name        text not null,
  category    text not null check (category in ('men','women','mixed')),
  day         smallint not null check (day in (1,2)),
  members     text not null default '',
  queue_no    int,
  called_at   timestamptz,
  dq          boolean not null default false,
  dq_reason   text,
  dq_by       uuid references public.profiles(id),
  dq_at       timestamptz,
  notes       text not null default '',
  created_at  timestamptz not null default now(),
  created_by  uuid default auth.uid() references public.profiles(id)
);
alter table public.teams alter column code set default public.gen_team_code();

-- One row per station/run a team does.
-- seq: 1=Station 1, 2=Run 1, 3=Station 2, 4=Run 2, 5=Station 3, 6=Run 3, 7=Station 4, 8=Run 4
-- post: A1..A4 / B1..B4 for stations (lane A or B), R1..R4 for runs.
create table public.segments (
  id          uuid primary key default gen_random_uuid(),
  team_id     uuid not null references public.teams(id) on delete cascade,
  seq         smallint not null check (seq between 1 and 8),
  post        text not null,
  started_at  timestamptz not null default now(),
  ended_at    timestamptz,
  started_by  uuid references public.profiles(id),
  ended_by    uuid references public.profiles(id),
  unique (team_id, seq),
  check (ended_at is null or ended_at >= started_at),
  check (
    (seq % 2 = 1 and post in ('A' || ((seq + 1) / 2), 'B' || ((seq + 1) / 2)))
    or (seq % 2 = 0 and post = 'R' || (seq / 2))
  )
);
create index on public.segments (post) where ended_at is null;

-- Discrepancy pauses. scope 'both' = during a station/run (pauses station + parent clock),
-- 'parent' = between stations (pauses parent clock only). Paused time is excluded.
create table public.pauses (
  id          uuid primary key default gen_random_uuid(),
  team_id     uuid not null references public.teams(id) on delete cascade,
  segment_id  uuid references public.segments(id) on delete set null,
  scope       text not null check (scope in ('both','parent')),
  post        text,
  reason      text not null,
  paused_at   timestamptz not null default now(),
  resumed_at  timestamptz,
  paused_by   uuid references public.profiles(id),
  resumed_by  uuid references public.profiles(id),
  check (resumed_at is null or resumed_at >= paused_at)
);
create unique index pauses_one_open on public.pauses (team_id) where resumed_at is null;

-- Time penalties (seconds added). Deletion is soft, so the log keeps everything.
create table public.penalties (
  id            uuid primary key default gen_random_uuid(),
  team_id       uuid not null references public.teams(id) on delete cascade,
  seq           smallint,
  post          text,
  seconds       numeric(8,1) not null check (seconds > 0),
  reason        text not null,
  created_at    timestamptz not null default now(),
  created_by    uuid default auth.uid() references public.profiles(id),
  deleted_at    timestamptz,
  deleted_by    uuid references public.profiles(id),
  delete_reason text
);

-- Every insert/update/delete on the tables above, with who did it.
create table public.audit_log (
  id          bigserial primary key,
  at          timestamptz not null default now(),
  actor       uuid,
  actor_name  text,
  tbl         text not null,
  op          text not null,
  row_id      uuid,
  team_id     uuid,
  old_row     jsonb,
  new_row     jsonb
);
create index on public.audit_log (at desc);

-- ---------------------------------------------------------------------
-- Role helpers
-- ---------------------------------------------------------------------
create or replace function public.is_staff() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active);
$$;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active and role = 'admin');
$$;

create or replace function public.require_staff() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_staff() then
    raise exception 'Not signed in as an active volunteer' using errcode = '42501';
  end if;
end $$;

create or replace function public.require_admin() returns void
language plpgsql stable security definer set search_path = public as $$
begin
  if not public.is_admin() then
    raise exception 'Admins only' using errcode = '42501';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Audit trigger
-- ---------------------------------------------------------------------
create or replace function public.audit_trigger() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  r jsonb;
  nm text;
begin
  r := coalesce(to_jsonb(new), to_jsonb(old));
  select coalesce(nullif(full_name,''), username) into nm from public.profiles where id = auth.uid();
  insert into public.audit_log (actor, actor_name, tbl, op, row_id, team_id, old_row, new_row)
  values (
    auth.uid(), coalesce(nm, case when auth.uid() is null then 'system/SQL' else null end),
    tg_table_name, tg_op,
    (r->>'id')::uuid,
    case when tg_table_name = 'teams' then (r->>'id')::uuid
         when tg_table_name = 'profiles' then null
         else (r->>'team_id')::uuid end,
    case when tg_op in ('UPDATE','DELETE') then to_jsonb(old) end,
    case when tg_op in ('INSERT','UPDATE') then to_jsonb(new) end
  );
  return coalesce(new, old);
end $$;

create trigger audit_teams     after insert or update or delete on public.teams     for each row execute function public.audit_trigger();
create trigger audit_segments  after insert or update or delete on public.segments  for each row execute function public.audit_trigger();
create trigger audit_pauses    after insert or update or delete on public.pauses    for each row execute function public.audit_trigger();
create trigger audit_penalties after insert or update or delete on public.penalties for each row execute function public.audit_trigger();
create trigger audit_profiles  after insert or update or delete on public.profiles  for each row execute function public.audit_trigger();

-- ---------------------------------------------------------------------
-- Row level security
--   * Active staff can read race data (they need it for live timers).
--   * Volunteers change data ONLY through the functions below.
--   * Admins can read and change everything directly.
--   * The public (team page) gets nothing except team_public(code).
-- ---------------------------------------------------------------------
alter table public.profiles  enable row level security;
alter table public.teams     enable row level security;
alter table public.segments  enable row level security;
alter table public.pauses    enable row level security;
alter table public.penalties enable row level security;
alter table public.audit_log enable row level security;

create policy staff_read  on public.profiles  for select to authenticated using (public.is_staff() or id = auth.uid());
create policy admin_all   on public.profiles  for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy staff_read  on public.teams     for select to authenticated using (public.is_staff());
create policy admin_all   on public.teams     for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy staff_read  on public.segments  for select to authenticated using (public.is_staff());
create policy admin_all   on public.segments  for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy staff_read  on public.pauses    for select to authenticated using (public.is_staff());
create policy admin_all   on public.pauses    for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy staff_read  on public.penalties for select to authenticated using (public.is_staff());
create policy admin_all   on public.penalties for all    to authenticated using (public.is_admin()) with check (public.is_admin());

create policy admin_read  on public.audit_log for select to authenticated using (public.is_admin());

-- ---------------------------------------------------------------------
-- Volunteer actions (all timestamps come from the database clock)
-- ---------------------------------------------------------------------
create or replace function public.server_now() returns timestamptz
language sql stable as $$ select now() $$;

create or replace function public.seq_label(p_seq int) returns text
language sql immutable as $$
  select case when p_seq % 2 = 1 then 'Station ' || ((p_seq + 1) / 2) else 'Run R' || (p_seq / 2) end;
$$;

create or replace function public.seq_for_post(p_post text) returns int
language sql immutable as $$
  select case
    when p_post ~ '^[AB][1-4]$' then substr(p_post, 2, 1)::int * 2 - 1
    when p_post ~ '^R[1-4]$'    then substr(p_post, 2, 1)::int * 2
  end;
$$;

create or replace function public.find_team(p_code text) returns public.teams
language plpgsql security definer set search_path = public as $$
declare t public.teams;
begin
  select * into t from public.teams where code = upper(trim(p_code)) for update;
  if not found then
    raise exception 'No team with code %', upper(trim(p_code));
  end if;
  return t;
end $$;

-- Start the team's next station/run at this post.
create or replace function public.start_segment(p_code text, p_post text) returns public.segments
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  last public.segments;
  nxt int;
  want int := public.seq_for_post(upper(p_post));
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
  if nxt <> want then
    raise exception 'Team % is due at % (%), not %', t.code, public.seq_label(nxt),
      case when nxt % 2 = 1 then 'A' || ((nxt+1)/2) || ' or B' || ((nxt+1)/2) else 'R' || (nxt/2) end,
      upper(p_post);
  end if;

  if upper(p_post) !~ '^R' then
    select tt.code into busy from public.segments ss join public.teams tt on tt.id = ss.team_id
      where ss.post = upper(p_post) and ss.ended_at is null limit 1;
    if busy is not null then
      raise exception 'Lane % is busy with team %. Stop that team first.', upper(p_post), busy;
    end if;
  end if;

  insert into public.segments (team_id, seq, post, started_by)
  values (t.id, nxt, upper(p_post), auth.uid()) returning * into s;
  return s;
end $$;

-- Stop the team's current station/run.
create or replace function public.end_segment(p_code text, p_post text) returns public.segments
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  s public.segments;
begin
  perform public.require_staff();
  t := public.find_team(p_code);
  select * into s from public.segments where team_id = t.id and ended_at is null for update;
  if not found then raise exception 'Team % is not on a station or run right now', t.code; end if;
  if s.post <> upper(p_post) and not public.is_admin() then
    raise exception 'Team % is on %, not %', t.code, s.post, upper(p_post);
  end if;
  if exists (select 1 from public.pauses where team_id = t.id and resumed_at is null) then
    raise exception 'Team % is paused. Resume it before stopping.', t.code;
  end if;
  update public.segments set ended_at = now(), ended_by = auth.uid() where id = s.id returning * into s;
  return s;
end $$;

-- Discrepancy: pause. During a station/run → both clocks; between stations → parent clock only.
create or replace function public.pause_team(p_code text, p_post text, p_reason text) returns public.pauses
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  s public.segments;
  p public.pauses;
  n int;
begin
  perform public.require_staff();
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for the pause'; end if;
  t := public.find_team(p_code);
  if exists (select 1 from public.pauses where team_id = t.id and resumed_at is null) then
    raise exception 'Team % is already paused', t.code;
  end if;
  select count(*) into n from public.segments where team_id = t.id;
  if n = 0 then raise exception 'Team % has not started yet', t.code; end if;
  if exists (select 1 from public.segments where team_id = t.id and seq = 8 and ended_at is not null) then
    raise exception 'Team % has already finished', t.code;
  end if;
  select * into s from public.segments where team_id = t.id and ended_at is null;
  insert into public.pauses (team_id, segment_id, scope, post, reason, paused_by)
  values (t.id, s.id, case when s.id is null then 'parent' else 'both' end, upper(p_post), trim(p_reason), auth.uid())
  returning * into p;
  return p;
end $$;

create or replace function public.resume_team(p_code text) returns public.pauses
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  p public.pauses;
begin
  perform public.require_staff();
  t := public.find_team(p_code);
  update public.pauses set resumed_at = now(), resumed_by = auth.uid()
    where team_id = t.id and resumed_at is null returning * into p;
  if not found then raise exception 'Team % is not paused', t.code; end if;
  return p;
end $$;

-- Any volunteer can log a time penalty.
create or replace function public.add_penalty(p_code text, p_seconds numeric, p_reason text, p_post text) returns public.penalties
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  cur int;
  r public.penalties;
begin
  perform public.require_staff();
  if p_seconds is null or p_seconds <= 0 then raise exception 'Penalty must be more than 0 seconds'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for the penalty'; end if;
  t := public.find_team(p_code);
  select max(seq) into cur from public.segments where team_id = t.id;
  insert into public.penalties (team_id, seq, post, seconds, reason, created_by)
  values (t.id, cur, upper(p_post), p_seconds, trim(p_reason), auth.uid()) returning * into r;
  return r;
end $$;

-- Undo a mistaken tap: the same volunteer can cancel a start (within 2 min, nothing paused)
-- or a stop (within 2 min, next segment not started). Everything else goes to an admin.
create or replace function public.undo_segment(p_segment uuid) returns text
language plpgsql security definer set search_path = public as $$
declare s public.segments;
begin
  perform public.require_staff();
  select * into s from public.segments where id = p_segment for update;
  if not found then raise exception 'Nothing to undo'; end if;
  if s.ended_at is not null then
    if not public.is_admin() and (s.ended_by <> auth.uid() or now() - s.ended_at > interval '2 minutes') then
      raise exception 'Too late to undo. Ask an admin.';
    end if;
    if exists (select 1 from public.segments where team_id = s.team_id and seq > s.seq) then
      raise exception 'The next station has already started. Ask an admin.';
    end if;
    if exists (select 1 from public.pauses where team_id = s.team_id and resumed_at is null) then
      raise exception 'Team is paused. Resume first.';
    end if;
    update public.segments set ended_at = null, ended_by = null where id = s.id;
    return 'stop undone';
  else
    if not public.is_admin() and (s.started_by <> auth.uid() or now() - s.started_at > interval '2 minutes') then
      raise exception 'Too late to undo. Ask an admin.';
    end if;
    if exists (select 1 from public.pauses where segment_id = s.id) then
      raise exception 'This start has a pause logged. Ask an admin.';
    end if;
    delete from public.segments where id = s.id;
    return 'start undone';
  end if;
end $$;

-- ---------------------------------------------------------------------
-- Admin actions
-- ---------------------------------------------------------------------
create or replace function public.admin_set_dq(p_team uuid, p_dq boolean, p_reason text) returns public.teams
language plpgsql security definer set search_path = public as $$
declare t public.teams;
begin
  perform public.require_admin();
  update public.teams set
    dq = p_dq,
    dq_reason = case when p_dq then p_reason end,
    dq_by = case when p_dq then auth.uid() end,
    dq_at = case when p_dq then now() end
  where id = p_team returning * into t;
  return t;
end $$;

create or replace function public.admin_delete_penalty(p_id uuid, p_reason text) returns public.penalties
language plpgsql security definer set search_path = public as $$
declare r public.penalties;
begin
  perform public.require_admin();
  update public.penalties set deleted_at = now(), deleted_by = auth.uid(), delete_reason = p_reason
    where id = p_id and deleted_at is null returning * into r;
  return r;
end $$;

-- Create a staff login. Username only; no email is ever sent.
create or replace function public.admin_create_user(p_username text, p_password text, p_full_name text, p_role text default 'volunteer')
returns uuid
language plpgsql security definer set search_path = public, extensions as $$
declare
  uid uuid := gen_random_uuid();
  u text := lower(trim(p_username));
  em text;
begin
  -- The first admin is created from the SQL editor (no one signed in); after that, admins only.
  if auth.uid() is not null then perform public.require_admin(); end if;
  if u !~ '^[a-z0-9._-]{2,30}$' then raise exception 'Username: 2-30 letters, digits, dot, dash or underscore'; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'Password must be at least 6 characters'; end if;
  if p_role not in ('volunteer','admin') then raise exception 'Role must be volunteer or admin'; end if;
  if exists (select 1 from public.profiles where username = u) then raise exception 'Username % is taken', u; end if;
  em := u || '@gyrox.app';
  -- Clean up a leftover login with this username from an earlier install of this schema.
  delete from auth.users au where au.email = em and not exists (select 1 from public.profiles pr where pr.id = au.id);

  insert into auth.users (instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
    raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
    confirmation_token, recovery_token, email_change_token_new, email_change, email_change_token_current)
  values ('00000000-0000-0000-0000-000000000000', uid, 'authenticated', 'authenticated', em,
    extensions.crypt(p_password, extensions.gen_salt('bf')), now(),
    '{"provider":"email","providers":["email"]}'::jsonb, jsonb_build_object('username', u),
    now(), now(), '', '', '', '', '');

  insert into auth.identities (id, user_id, provider_id, identity_data, provider, last_sign_in_at, created_at, updated_at)
  values (gen_random_uuid(), uid, uid::text,
    jsonb_build_object('sub', uid::text, 'email', em, 'email_verified', true), 'email', now(), now(), now());

  insert into public.profiles (id, username, full_name, role) values (uid, u, coalesce(trim(p_full_name), ''), p_role);
  return uid;
end $$;

create or replace function public.admin_set_password(p_user uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
begin
  perform public.require_admin();
  if length(coalesce(p_password, '')) < 6 then raise exception 'Password must be at least 6 characters'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now()
    where id = p_user;
end $$;

-- ---------------------------------------------------------------------
-- Public team page: a team sees only its own timings, by code.
-- ---------------------------------------------------------------------
create or replace function public.team_public(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t public.teams;
begin
  select * into t from public.teams where code = upper(trim(p_code));
  if not found then return null; end if;
  return jsonb_build_object(
    'server_now', now(),
    'team', jsonb_build_object('code', t.code, 'name', t.name, 'category', t.category, 'day', t.day,
                               'dq', t.dq, 'dq_reason', t.dq_reason, 'members', t.members),
    'segments', coalesce((select jsonb_agg(jsonb_build_object('seq', seq, 'post', post,
        'started_at', started_at, 'ended_at', ended_at) order by seq)
      from public.segments where team_id = t.id), '[]'::jsonb),
    'pauses', coalesce((select jsonb_agg(jsonb_build_object('scope', scope, 'paused_at', paused_at,
        'resumed_at', resumed_at, 'reason', reason) order by paused_at)
      from public.pauses where team_id = t.id), '[]'::jsonb),
    'penalties', coalesce((select jsonb_agg(jsonb_build_object('seq', seq, 'seconds', seconds,
        'reason', reason, 'created_at', created_at) order by created_at)
      from public.penalties where team_id = t.id and deleted_at is null), '[]'::jsonb)
  );
end $$;

-- ---------------------------------------------------------------------
-- Grants
-- ---------------------------------------------------------------------
revoke all on function public.admin_create_user(text, text, text, text) from public, anon;
revoke all on function public.admin_set_password(uuid, text) from public, anon;
revoke all on function public.find_team(text) from public, anon, authenticated;
grant execute on function public.admin_create_user(text, text, text, text) to authenticated;
grant execute on function public.admin_set_password(uuid, text) to authenticated;
grant execute on function public.team_public(text) to anon, authenticated;
grant execute on function public.server_now() to anon, authenticated;

-- ---------------------------------------------------------------------
-- Realtime (live timers on every screen)
-- ---------------------------------------------------------------------
do $$
declare tbl text;
begin
  foreach tbl in array array['teams','segments','pauses','penalties','profiles'] loop
    begin
      execute format('alter publication supabase_realtime add table public.%I', tbl);
    exception when duplicate_object then null;
    end;
  end loop;
end $$;

-- ---------------------------------------------------------------------
-- Public leaderboard: lets board.html work without a login.
-- Returns only what the leaderboard shows: team name, category, day, DQ flag and timings.
-- No team codes, member names, notes, reasons or volunteer ids.
create or replace function public.board_public() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'server_now', now(),
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'category', category,
        'day', day, 'dq', dq)) from public.teams), '[]'::jsonb),
    'segments', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'team_id', team_id, 'seq', seq,
        'post', post, 'started_at', started_at, 'ended_at', ended_at)) from public.segments), '[]'::jsonb),
    'pauses', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'team_id', team_id, 'scope', scope,
        'paused_at', paused_at, 'resumed_at', resumed_at)) from public.pauses), '[]'::jsonb),
    'penalties', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'team_id', team_id,
        'seconds', seconds)) from public.penalties where deleted_at is null), '[]'::jsonb)
  );
$$;
revoke all on function public.board_public() from public;
grant execute on function public.board_public() to anon, authenticated;

-- ---------------------------------------------------------------------
-- Pause first, reason after: lets the volunteer who paused (or any staff) fill in the
-- reason of a team's open pause once the clock is already stopped.
create or replace function public.set_pause_reason(p_code text, p_reason text) returns public.pauses
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  p public.pauses;
begin
  perform public.require_staff();
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for the pause'; end if;
  t := public.find_team(p_code);
  update public.pauses set reason = trim(p_reason)
    where team_id = t.id and resumed_at is null returning * into p;
  if not found then raise exception 'Team % is not paused', t.code; end if;
  return p;
end $$;
revoke all on function public.set_pause_reason(text, text) from public, anon;
grant execute on function public.set_pause_reason(text, text) to authenticated;
