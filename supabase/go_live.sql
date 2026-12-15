-- Go-live gate for Day 2 (board shows a waiting card, auto-release stays off until this time).
-- 1) event_config.cfg.go_live_at = 5:30 PM IST on 15 Dec 2026
update public.event_config set cfg = cfg || jsonb_build_object('go_live_at', '2026-12-15T17:30:00+05:30') where id = 1;
-- 2) public board feed also carries the live flag and the go-live time
create or replace function public.board_public() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'server_now', now(),
    'board', (select jsonb_build_object('live', coalesce((state->>'live')::boolean, false)) from public.board_state where id = 1),
    'go_live_at', (select cfg->>'go_live_at' from public.event_config where id = 1),
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'category', category,
        'day', day, 'dq', dq, 'members', members)) from public.teams where not coalesce(dnf, false)), '[]'::jsonb),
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
