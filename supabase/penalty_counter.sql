-- =====================================================================
-- GYROX penalties as a simple tap counter (13 Dec 2026, Goutam). Safe to re-run.
--  * The volunteer taps Penalty: one row of 10 s is recorded for the team that is running at
--    the volunteer's OWN station. The phone only shows "Penalty n"; nothing is added to the timer.
--  * Undo removes the volunteer's most recent tap on that team's current run (soft delete, logged).
--  * The 10 s per penalty are added to the team's final time when it finishes (done in the app).
--  * add_penalty (free seconds + reason) is now admin only.
-- =====================================================================

create or replace function public.penalty_tap(p_code text, p_post text) returns int
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  s public.segments;
  pst text := upper(trim(p_post));
  n int;
begin
  perform public.require_staff();
  perform public.require_my_post(pst);
  t := public.find_team(p_code);
  select * into s from public.segments where team_id = t.id and post = pst and ended_at is null order by started_at desc limit 1;
  if s.id is null then raise exception 'No team is running at % right now', pst; end if;
  insert into public.penalties (team_id, seq, post, seconds, reason, created_by, segment_id)
  values (t.id, s.seq, pst, 10, 'Tapped at ' || pst, auth.uid(), s.id);
  select count(*) into n from public.penalties where segment_id = s.id and deleted_at is null;
  return n;
end $$;

create or replace function public.penalty_undo(p_code text, p_post text) returns int
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  s public.segments;
  pst text := upper(trim(p_post));
  pid uuid;
  n int;
begin
  perform public.require_staff();
  perform public.require_my_post(pst);
  t := public.find_team(p_code);
  select * into s from public.segments where team_id = t.id and post = pst and ended_at is null order by started_at desc limit 1;
  if s.id is null then raise exception 'No team is running at % right now', pst; end if;
  select id into pid from public.penalties where segment_id = s.id and deleted_at is null and (created_by = auth.uid() or public.is_admin()) order by created_at desc limit 1;
  if pid is not null then
    update public.penalties set deleted_at = now(), deleted_by = auth.uid(), delete_reason = 'Undone at ' || pst where id = pid;
  end if;
  select count(*) into n from public.penalties where segment_id = s.id and deleted_at is null;
  return n;
end $$;

-- Free-form penalties (any seconds, any reason) are for the admin only.
create or replace function public.add_penalty(p_code text, p_seconds numeric, p_reason text, p_post text) returns public.penalties
language plpgsql security definer set search_path = public as $$
declare
  t public.teams;
  cur int;
  r public.penalties;
begin
  perform public.require_staff();
  if not public.is_admin() then raise exception 'Only the admin can add a penalty by hand' using errcode = '42501'; end if;
  if p_seconds is null or p_seconds <= 0 then raise exception 'Penalty must be more than 0 seconds'; end if;
  if coalesce(trim(p_reason), '') = '' then raise exception 'Give a reason for the penalty'; end if;
  t := public.find_team(p_code);
  select max(seq) into cur from public.segments where team_id = t.id;
  insert into public.penalties (team_id, seq, post, seconds, reason, created_by)
  values (t.id, cur, upper(p_post), p_seconds, trim(p_reason), auth.uid()) returning * into r;
  return r;
end $$;

revoke all on function public.penalty_tap(text, text) from public, anon;
revoke all on function public.penalty_undo(text, text) from public, anon;
revoke all on function public.add_penalty(text, numeric, text, text) from public, anon;
grant execute on function public.penalty_tap(text, text) to authenticated;
grant execute on function public.penalty_undo(text, text) to authenticated;
grant execute on function public.add_penalty(text, numeric, text, text) to authenticated;
