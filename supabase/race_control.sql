-- =====================================================================
-- GYROX race control add-on: arrival tick, lane lock, release (called_at + lane),
-- planned report times, WhatsApp message queue (outbox) and event settings.
-- Additive: safe to run on a live database, keeps all existing data. Safe to re-run.
-- =====================================================================

-- Teams: day and category can be filled in later (registrations still open).
alter table public.teams alter column day drop not null;
alter table public.teams alter column category drop not null;

alter table public.teams add column if not exists arrived_at timestamptz;   -- ticked at the MPH desk
alter table public.teams add column if not exists ready_at   timestamptz;   -- optional "ready now" override
alter table public.teams add column if not exists report_at  timestamptz;   -- planned report time (from "Plan day")
alter table public.teams add column if not exists lane       text;          -- 'A' or 'B', fixed at release / first start
alter table public.teams add column if not exists no_show    boolean not null default false;
do $$ begin
  alter table public.teams add constraint teams_lane_chk check (lane in ('A','B'));
exception when duplicate_object then null; end $$;

-- Event settings (one row). Readable by staff, editable by admins.
create table if not exists public.event_config (
  id         int primary key default 1 check (id = 1),
  cfg        jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into public.event_config (id, cfg) values (1, jsonb_build_object(
  'day_dates', jsonb_build_object('1', '2026-12-14', '2', '2026-12-15'),
  'start_time', '18:00', 'first_start_after_min', 30, 'pair_every_min', 16,
  'warmup_min', 15, 'call_before_min', 45, 'late_after_min', 5, 'min_gap_sec', 90,
  'walkup_sec', 120, 'z', 1.645, 'auto_release', true, 'group_name', 'Gyrox 2026'
)) on conflict (id) do nothing;
alter table public.event_config enable row level security;
drop policy if exists staff_read on public.event_config;
drop policy if exists admin_all on public.event_config;
create policy staff_read on public.event_config for select to authenticated using (public.is_staff());
create policy admin_all  on public.event_config for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- WhatsApp outbox. The admin page queues messages, an admin approves each one,
-- and the sender script on the admin PC sends approved ones and marks them sent.
create table if not exists public.outbox (
  id          uuid primary key default gen_random_uuid(),
  ref         text unique,                       -- de-duplication key, e.g. call:1:3
  kind        text not null default 'manual',
  target      text not null default 'group',
  body        text not null,
  due_at      timestamptz not null default now(),
  status      text not null default 'pending' check (status in ('pending','approved','sending','sent','failed','skipped')),
  approved_at timestamptz,
  approved_by uuid references public.profiles(id),
  sent_at     timestamptz,
  error       text,
  created_at  timestamptz not null default now()
);
alter table public.outbox enable row level security;
drop policy if exists admin_all on public.outbox;
create policy admin_all on public.outbox for all to authenticated using (public.is_admin()) with check (public.is_admin());

do $$
declare tbl text;
begin
  foreach tbl in array array['outbox','event_config'] loop
    begin execute format('alter publication supabase_realtime add table public.%I', tbl);
    exception when duplicate_object then null; end;
  end loop;
end $$;

-- Lane lock: a team runs its whole race in one lane (A1..A4 or B1..B4).
-- The lane is set when the desk releases the team, or at its first start.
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
      case when nxt % 2 = 1 then coalesce(t.lane, 'A') || ((nxt+1)/2) || case when t.lane is null then ' or B' || ((nxt+1)/2) else '' end else 'R' || (nxt/2) end,
      upper(p_post);
  end if;

  if upper(p_post) !~ '^R' then
    if t.lane is not null and left(upper(p_post), 1) <> t.lane then
      raise exception 'Team % races in lane %. Start it on %, not %.', t.code, t.lane, t.lane || ((nxt+1)/2), upper(p_post);
    end if;
    select tt.code into busy from public.segments ss join public.teams tt on tt.id = ss.team_id
      where ss.post = upper(p_post) and ss.ended_at is null limit 1;
    if busy is not null then
      raise exception '% is busy with team %. Pause this team (reason: station busy) until it frees.', upper(p_post), busy;
    end if;
    if t.lane is null then
      update public.teams set lane = left(upper(p_post), 1) where id = t.id;
    end if;
  end if;

  insert into public.segments (team_id, seq, post, started_by)
  values (t.id, nxt, upper(p_post), auth.uid()) returning * into s;
  return s;
end $$;

-- Team page: also show the lane, planned report time and whether the desk has released the team.
create or replace function public.team_public(p_code text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare t public.teams;
begin
  select * into t from public.teams where code = upper(trim(p_code));
  if not found then return null; end if;
  return jsonb_build_object(
    'server_now', now(),
    'team', jsonb_build_object('code', t.code, 'name', t.name, 'category', t.category, 'day', t.day,
                               'dq', t.dq, 'dq_reason', t.dq_reason, 'members', t.members,
                               'lane', t.lane, 'report_at', t.report_at, 'arrived_at', t.arrived_at,
                               'called_at', t.called_at),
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
grant execute on function public.team_public(text) to anon, authenticated;

-- Heartbeat from the WhatsApp sender script on the admin PC (shown in the admin page).
alter table public.event_config add column if not exists sender_seen_at timestamptz;
alter table public.event_config add column if not exists sender_mode text;

-- Team page finds a team by name (no codes for teams to remember).
create or replace function public.team_names() returns jsonb
language sql stable security definer set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('name', name, 'code', code) order by name), '[]'::jsonb) from public.teams;
$$;
grant execute on function public.team_names() to anon, authenticated;

-- Projector video/music controls (admin Projector tab -> board page).
create table if not exists public.board_state (
  id         int primary key default 1 check (id = 1),
  state      jsonb not null default '{}'::jsonb,
  now        jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);
insert into public.board_state (id) values (1) on conflict (id) do nothing;
alter table public.board_state enable row level security;
drop policy if exists staff_read on public.board_state;
drop policy if exists admin_all on public.board_state;
create policy staff_read on public.board_state for select to authenticated using (public.is_staff());
create policy admin_all  on public.board_state for all to authenticated using (public.is_admin()) with check (public.is_admin());
do $$ begin
  alter publication supabase_realtime add table public.board_state;
exception when duplicate_object then null; end $$;

-- Supabase projects without default table grants need these for the new tables (RLS still applies).
grant select, insert, update, delete on public.board_state, public.event_config, public.outbox to authenticated;
