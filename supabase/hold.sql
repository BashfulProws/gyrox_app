-- Hold: lets admin skip a team at the desk for now (release hold later). Run once.
alter table public.teams add column if not exists hold boolean not null default false;
