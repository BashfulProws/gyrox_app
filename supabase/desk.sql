-- Registration desk page: any signed-in staff member can tick arrivals.
create or replace function public.desk_set(p_team uuid, p_action text) returns public.teams
language plpgsql security definer set search_path = public as $$
declare t public.teams;
begin
  perform public.require_staff();
  if p_action = 'arrive' then
    update public.teams set arrived_at = now(), no_show = false where id = p_team returning * into t;
  elsif p_action = 'unarrive' then
    update public.teams set arrived_at = null, ready_at = null where id = p_team and called_at is null returning * into t;
  elsif p_action = 'ready' then
    update public.teams set ready_at = now() where id = p_team and arrived_at is not null returning * into t;
  elsif p_action = 'noshow' then
    update public.teams set no_show = true, called_at = null, lane = null
      where id = p_team and not exists (select 1 from public.segments s where s.team_id = p_team) returning * into t;
  elsif p_action = 'unnoshow' then
    update public.teams set no_show = false where id = p_team returning * into t;
  else
    raise exception 'Unknown action %', p_action;
  end if;
  if t.id is null then raise exception 'Not changed (team already sent to start or racing?)'; end if;
  return t;
end $$;
grant execute on function public.desk_set(uuid, text) to authenticated;
