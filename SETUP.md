# GYROX setup and run guide

About 15 minutes, once. You need a free Supabase account and this GitHub repo.

## 1. Create the Supabase project

1. Go to <https://supabase.com/dashboard> → **New project**.
2. Name it `gyrox`, set a database password (keep it safe), region **South Asia (Mumbai)**. Free plan is fine.
3. Wait for it to finish setting up.

## 2. Create the database

1. In the project, open **SQL Editor** → **New query**.
2. Paste the whole of [`supabase/schema.sql`](supabase/schema.sql) and click **Run**. You should see "Success. No rows returned".
   Re-running it later **wipes all GYROX data**, so only do that before the event.
3. Create your own admin login. In a new query, run (change the password):

   ```sql
   select public.admin_create_user('vedant', 'choose-a-strong-password', 'Vedant', 'admin');
   ```

   Everyone else (volunteers and other admins) is created from the app: **Admin → Volunteers**.

## 3. Turn off public sign-ups

**Authentication → Sign In / Providers** → turn off **Allow new users to sign up** → Save.
All logins are created by admins, so nobody else can sign up.

## 4. Connect the app

1. **Project Settings → API Keys**. Copy the **Project URL** (also under **Project Settings → Data API**) and the **anon / publishable** key.
   Never use the `service_role` / secret key in the app.
2. Put them in [`js/config.js`](js/config.js) and commit:

   ```js
   export const SUPABASE_URL = 'https://abcdxyz.supabase.co';
   export const SUPABASE_ANON_KEY = 'sb_publishable_...';   // or the long eyJ... anon key
   ```

   Both values are meant to be public. Security comes from the database rules.

## 5. Publish on GitHub Pages

Repo **Settings → Pages** → Source: **Deploy from a branch** → Branch **main**, folder **/ (root)** → Save.
After a minute the app is live at `https://<github-user>.github.io/gyrox/`.
(GitHub Pages is free for public repos. Private repos need GitHub Pro.)

## 6. Before the event (do a full dry run)

- **Admin → Volunteers**: create a login for each volunteer (username + password, no email needed). Or run `create_logins.sql` to make the healthclub admin and vol01–vol20 in one go, then type each volunteer's name next to their username in **Admin → Volunteers**.
- **Admin → Teams**: register teams (one by one or bulk paste from the registration sheet: `name, category, day, queue #, members`). Each team gets a 4-character code. **Print code slips** prints cut-out slips with the team page link.
- On every volunteer phone: open `…/volunteer.html`, **Add to Home Screen**, sign in, pick the post. Set screen auto-lock to Never and keep a power bank at each station.
- Projector laptop: open `…/board.html`, sign in as admin, press **F** for full screen.
- Do a dry run with 2–3 fake teams through all 8 posts, then wipe test data in the SQL editor:

  ```sql
  truncate public.teams cascade;   -- removes teams, times, pauses, penalties
  truncate public.audit_log;
  ```

- Supabase free projects **pause after 7 days with no activity**. Open the dashboard the day before the event to make sure it's active.

## 7. Running the race

**Posts.** A1–A4 and B1–B4 are the two lanes of stations 1–4. AR1–AR4 (lane A) and BR1–BR4 (lane B) are the 1 km runs. One phone per post; a phone can track several teams at once.

**Volunteer flow (each post):**
1. Team arrives → type its code → **Find** → check the team name → **Start A2**.
2. Team finishes → **Stop A2** (the card stays under "On A2 now" until stopped).
3. Problem? **Pause** with a reason. During a station/run it pauses both clocks; between stations it pauses only the race clock. **Resume** when sorted.
4. Rule broken? **+ Penalty**, enter seconds and reason.
5. Wrong tap? **Undo start / Undo stop** works for 2 minutes for the volunteer who tapped. After that, an admin fixes it.

The app refuses mistakes with a clear message: wrong station for that team, lane already busy, team paused, team disqualified.

**Run posts (AR1–AR4, BR1–BR4):** the run volunteer starts the run when the runner leaves the MPH and stops it when they return. If the start and finish are watched by different people, both pick the same run post.

**Admin (Queue tab):** shows who is on each lane and run, who is waiting for a station (red when both lanes are busy), and the start queue for the day. When A1 or B1 is free, it suggests the next team to **Call**. Set the start order with **Queue #** in Teams.

**Admin (Teams → click a team):** edit any start/stop time, pause or segment; add a missing segment; add, delete or restore penalties (deleted ones stay visible, struck through); disqualify or reinstate; see that team's full change history.

**Teams** open `…/team.html` and enter their code to see their own splits, updating every 5 seconds.

**Projector** (`board.html`): keys **1–4** = All/Men/Women/Mixed, **D** = cycle Both days/Day 1/Day 2, **R** = auto-rotate categories every 15 s, **F** = full screen. Or use `board.html?cat=men&day=all&rotate=1`.

## Troubleshooting

| Problem | Fix |
|---|---|
| "Setup needed" on every page | `js/config.js` still has the placeholder values. |
| "Wrong username or password" | Usernames are lowercase. Admin can reset it in **Volunteers**. |
| Red dot in the top bar | Live connection dropped. The app still reloads every 20 s and after each action. Check Wi-Fi/data. |
| A volunteer tapped Stop on the wrong team | Undo stop within 2 min, or admin edits the time in Teams. |
| Need to change who did what | You can't from the app. The audit log keeps every change. |
| Results export | **Admin → Leaderboard → Export CSV** (all splits, transitions, penalties). |
