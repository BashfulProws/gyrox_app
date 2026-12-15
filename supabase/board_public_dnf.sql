-- The public board now also gets the DNF flag, so a team marked DNF leaves "Still racing".
-- Only adds one field ('dnf') to the teams list. Nothing else changes.
create or replace function public.board_public() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'server_now', now(),
    'teams', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'name', name, 'category', category,
        'day', day, 'dq', dq, 'dnf', dnf)) from public.teams), '[]'::jsonb),
    'segments', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'team_id', team_id, 'seq', seq,
        'post', post, 'started_at', started_at, 'ended_at', ended_at)) from public.segments), '[]'::jsonb),
    'pauses', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'team_id', team_id, 'scope', scope,
        'paused_at', paused_at, 'resumed_at', resumed_at)) from public.pauses), '[]'::jsonb),
    'penalties', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'team_id', team_id,
        'seconds', seconds)) from public.penalties where deleted_at is null), '[]'::jsonb),
    'board', (select state from public.board_state where id = 1)
  );
$$;
