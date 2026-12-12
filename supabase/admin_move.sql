-- =====================================================================
-- GYROX: only the admin moves a volunteer to another post.
-- Replaces volunteer rotation (rotation_move is switched off; the rotations
-- table stays, unused). Additive and safe to re-run.
-- =====================================================================
alter table public.station_presence add column if not exists moved_to uuid;

-- Admin moves a signed-in volunteer: closes their sign-in at the old post and opens
-- one at the new post (same person, same login). The phone follows moved_to by itself.
create or replace function public.admin_move_volunteer(p_presence uuid, p_post text) returns uuid
language plpgsql security definer set search_path = public as $$
declare r public.station_presence; newid uuid; np text := upper(trim(p_post));
begin
  perform public.require_admin();
  if np not in ('A1','A2','A3','A4','B1','B2','B3','B4','R1','R2','R3','R4') then
    raise exception 'Unknown post %', p_post;
  end if;
  select * into r from public.station_presence where id = p_presence and signed_out_at is null for update;
  if not found then raise exception 'This volunteer is no longer signed in'; end if;
  if r.post = np then raise exception '% is already at %', r.name, np; end if;
  insert into public.station_presence (post, name, user_id) values (np, r.name, r.user_id) returning id into newid;
  update public.station_presence set signed_out_at = now(), moved_to = newid where id = r.id;
  return newid;
end $$;
revoke all on function public.admin_move_volunteer(uuid, text) from public, anon;
grant execute on function public.admin_move_volunteer(uuid, text) to authenticated;

-- Notifications: a move says so (High when it leaves the old post empty).
create or replace function public.ev_presence() returns trigger
language plpgsql security definer set search_path = public as $$
declare others int; np text;
begin
  if tg_op = 'INSERT' then
    perform public.emit('info', 'vol_in', null, new.post, new.name || ' signed in at ' || new.post, '', 'vin:' || new.id);
  elsif old.signed_out_at is null and new.signed_out_at is not null then
    select count(*) into others from public.station_presence
      where post = new.post and signed_out_at is null and id <> new.id and last_seen > now() - interval '2 minutes';
    if new.moved_to is not null then
      select post into np from public.station_presence where id = new.moved_to;
      perform public.emit(case when others = 0 then 'high' else 'normal' end, 'vol_moved', null, new.post,
        new.name || ' moved ' || new.post || ' → ' || coalesce(np, '?') || ' (by admin)',
        case when others = 0 then new.post || ' has no volunteer now' else 'moved by admin' end, 'vmove:' || new.id);
    else
      perform public.emit(case when others = 0 and new.post <> 'DESK' then 'high' else 'normal' end, 'vol_out', null, new.post,
        new.name || ' signed out of ' || new.post,
        case when others = 0 then new.post || ' has no volunteer now' else 'handover done' end, 'vout:' || new.id);
    end if;
  end if;
  return new;
end $$;

-- Rotation is removed from the app: nobody can trigger a rotation move any more.
revoke execute on function public.rotation_move(uuid, uuid) from authenticated, public, anon;
