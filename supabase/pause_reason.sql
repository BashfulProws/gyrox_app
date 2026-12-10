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
