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
