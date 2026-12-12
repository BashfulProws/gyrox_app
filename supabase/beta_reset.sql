-- Beta-only full reset. Wipes all race progress, keeps teams, logins, settings and audit_log.
-- Refuses to run once the board is live (board_state.state.live = true).
create or replace function public.admin_beta_reset() returns jsonb
language plpgsql security definer set search_path = public as $$
declare n_seg int; n_pre int;
begin
  if auth.uid() is not null and not is_admin() then
    raise exception 'Admins only';
  end if;
  if exists (select 1 from board_state where coalesce((state->>'live')::boolean, false)) then
    raise exception 'Event is LIVE: beta reset is disabled';
  end if;
  select count(*) into n_seg from segments;
  select count(*) into n_pre from station_presence where signed_out_at is null;
  delete from penalties where true;
  delete from pauses where true;
  delete from segments where true;
  delete from rotations where true;
  -- close open sign-ins (phones see signed_out_at and go back to the post list), drop old closed rows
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
revoke all on function public.admin_beta_reset() from public, anon;
grant execute on function public.admin_beta_reset() to authenticated;
