# GYROX race control

Race timing for **GYROX**, The Health Club's fitness race at GIM (14–15 Dec 2026, MPH).
A mobile web app (installable PWA) on **GitHub Pages**, with **Supabase** for logins, the live database and the audit trail.

| Page | Who | What |
|---|---|---|
| `volunteer.html` | Volunteers (login) | Sign in, wait for the admin to allot a station (A1–A4, B1–B4, runs AR1–AR4 for lane A and BR1–BR4 for lane B), then one screen: station, big timer, Start, Stop and a penalty counter. The login the admin allots to DESK sees the registration desk (arrival tick list) here instead. The team at the post is picked automatically. Sign out ends the login. |
| `admin.html` | Health Club admins (login) | six tabs: **Live** (counts, next start, messages, all 16 stations), **Teams**, **Results**, **Volunteers** (one table: username, station, On/Off duty, Sign out), **Projector**, **Setup** (add teams and schedule, timing, backup and beta reset, alert history, audit log) |
| `board.html` | Everyone, no login | One live leaderboard for all teams of both days, teams on course. The projector PC taps *Use this screen as the projector* once to get the music and video (no sign-in). |

Setup: see **[SETUP.md](SETUP.md)**.

## How timing works

- Course order: **S1 → Run 1 → S2 → Run 2 → S3 → Run 3 → S4 → Run 4**. 16 stations on two lanes: lane A = A1–A4 and runs AR1–AR4, lane B = B1–B4 and runs BR1–BR4.
- **Parent (race) clock** starts when Station 1 starts and stops when Run 4 ends. It includes transitions.
- **Station clock** covers only that station or run. Transition = gap between one segment's stop and the next one's start.
- **Discrepancy = pause / resume.** During a station or run it pauses both clocks; between stations it pauses the race clock only. Paused time is excluded.
- **Result = race time − paused time + penalties.** DQ teams are left out of the ranking.
- Every Start/Stop/Pause/Resume/Penalty uses the **database clock** (`now()`), never the phone's clock. Screens only display the difference.
- The database enforces the order (a team can't start S2 before R1 ends), one team per lane, one open pause per team, and roles (RLS).
- Every change to teams, times, pauses, penalties and logins is written to `audit_log` with who did it.

## Race control (event days)

- **Lanes are fixed.** A team races A1 → AR1 → A2 → … → A4 → AR4, or the same in lane B. The lane is set when the desk sends the team to the start (or at its first start) and the database refuses any other lane.
- **Arrival desk.** Arrivals are ticked on the registration desk screen (the login allotted to DESK sees it on `volunteer.html`; the admin opens it with the Registration desk link); the Live tab shows who is at the desk and sends the next ready team to its lane. Tick *Arrived* when a team reaches the MPH desk. It turns *Ready* after the warm-up (15 min, or *Ready now*).
- **Smart release.** For each lane the app predicts when every team in that lane will reach S2, S3 and S4 (learning each team's pace and the day's real segment times as results come in). It sends the next Ready team to the lane that is clear all the way round and idle longest, keeping at least 90 s between starts. With *Auto-release* on, the desk PC does this by itself; the team page turns green ("GO to A1 now") and A1/B1 volunteers see the team as Up next. In the planning model this gave 0 station waits and a start about every 8 min.
- **If a team still meets a busy station,** the volunteer taps *Pause clock · station busy* and *Resume* when it frees. Paused time is not counted.
- **Plan report times** sets pairs every 16 min from 6:00 PM by Queue #. If the day runs late, a banner offers to push later report times and tell the group.
- **WhatsApp.** The page queues group messages (call-ups 45 min before a pair's report time, late notices 5 min after). Each one beeps and waits for **Send to group**. Only approved messages are sent, by `tools/outbox-sender.js` on the admin PC (copy it into the `whatsapp-group` folder, run `node outbox-sender.js --live`; without `--live` it is a dry run). If the sender is off, the page offers Copy text / Open in WhatsApp.
- Database add-on: `supabase/race_control.sql` (safe to re-run).

## Notifications (admin)

| Tier | What | Behaviour |
|---|---|---|
| Critical | Penalty, unexpected pause, DQ, problem reported at a post, lane-switch request, post closed, team due at a closed post, team expected at a post with no volunteer, run overdue | Red banner on every admin tab (history: Setup → Alert history), repeating alarm until acknowledged |
| High | Team not arrived (+5 min), team 10+ min late (re-plan options), queue building, "station busy" pause, volunteer sign-out or admin move leaving a post empty, volunteer phone not responding, lane switched, no-show | Amber banner + beep, stays until dismissed |
| Normal | Check-in (with minutes early/late), sent to start, race start, moves to next station, resume, finish, handover, volunteer moved by admin (post still covered), re-plan confirmed | Setup → Alert history + counter |
| Info | Station/run done (post free), volunteer signs in, undo, penalty removed | Setup → Alert history (Everything) |

Database triggers write most of them (nothing is missed while the admin screen is closed); the desk PC screen adds the time-based ones (late teams, queues, uncovered posts, overdue runs). Database add-on: `supabase/final.sql` (safe to re-run).

## Sign-in and sign-out

Sign-out is enforced by the database, not just the page. Every staff check (`is_staff()`, `is_admin()`, so every table read and every RPC) also checks that the login's session still exists in `auth.sessions`. *Sign out* (volunteer or admin) deletes that session; the admin's *Sign out* in the Volunteers table deletes every session of that account (all devices) and its refresh tokens. The old token then reads nothing and can do nothing, cannot be refreshed, and the phone (which checks every 8 s and on wake-up) goes back to the sign-in page. Database add-on: `supabase/simplify.sql`.

## Volunteer accounts

50 accounts, `volunteer1` … `volunteer50`, with no fixed station. On the day they sign in first; then the admin allots a station to each logged-in volunteer (Admin → Volunteers, one volunteer per station, DESK = registration desk page). Until then the phone shows a waiting screen, then the station. Passwords are random, stored only as bcrypt hashes by Supabase Auth; the list and printable slips are private files, never in this repo. Signing in puts the volunteer on duty; only the admin sets or changes a station (`admin_set_station`), there is no post picker. Database add-on: `supabase/stations.sql`.

## Backup

Admin → top bar *Backup now*, or Setup → *Backup and reset*: **Backup now (Excel)** downloads one .xlsx with tabs Runs (one row per run, with its own run ID), Results, Penalties, Pauses, Teams, Volunteers, Info. It opens offline. Optionally set a Google Sheet address (Apps Script, see `tools/backup-sheet/Code.gs`); while the admin page is open on that PC it fills the sheet about 2 to 6 seconds after each change (and at least every 20 seconds). The sheet has three tabs: **Day 1 (14 Dec)** and **Day 2 (15 Dec)** (teams in schedule order with report time; one row per team, one minutes:seconds cell per step, penalty seconds, total) and **Volunteer stations**. The script only fills a cell that is empty or still holds the app's last value, so if the app fails mid-event the progress so far is already there and volunteers keep typing in the same cells; hand-typed cells are never overwritten. The address is kept only in that browser, never in the repo or database. It needs internet. `paper-fallback.html` is a printable A4 sheet for volunteers if everything is down.

## Schedule import

Admin → Teams → *Import the schedule*: paste `team name, day, report time[, slot]` per line. Teams are matched by name.

