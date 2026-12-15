-- Queue console: manual order + lane pin for teams that have not been sent yet, and a lane-change guard.
-- 1) release_rank: position set by dragging (lower goes first). lane_pin: the lane a team was dragged into (A or B).
alter table public.teams add column if not exists release_rank numeric;
alter table public.teams add column if not exists lane_pin text check (lane_pin in ('A', 'B'));

-- 2) A team that has started keeps its lane for the whole race: refuse any lane change once it has a station time.
create or replace function public.guard_lane_change() returns trigger
language plpgsql set search_path = public as $$
begin
  if new.lane is distinct from old.lane and exists (select 1 from public.segments s where s.team_id = old.id) then
    raise exception 'Team % has already started and stays in lane %', old.name, coalesce(old.lane, '?');
  end if;
  return new;
end $$;
drop trigger if exists guard_lane_change on public.teams;
create trigger guard_lane_change before update of lane on public.teams for each row execute function public.guard_lane_change();
