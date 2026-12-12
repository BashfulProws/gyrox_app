# GYROX race control

Race timing for **GYROX**, The Health Club's fitness race at GIM (14–15 Dec 2026, MPH).
A mobile web app (installable PWA) on **GitHub Pages**, with **Supabase** for logins, the live database and the audit trail.

| Page | Who | What |
|---|---|---|
| `volunteer.html` | Volunteers / referees (login) | Sign in once at the post the admin gave you (A1–A4, B1–B4, R1–R4); the post is then fixed (no Change post) and only the admin can move the volunteer, and the phone follows by itself. Sign out of the post = handover (no fixed shifts). See the next team coming (proposed / confirmed, with a beep and vibration, and a "Changed" flash), Start / Stop, Pause / Resume, + Penalty (always 10 s, pick the reason), report a problem, ask the admin for a lane switch, undo a mistaken tap (2 min) |
| `admin.html` | Health Club admins (login) | **Control centre** (live counts, needs attention, station map with who is on each post and who is next, all-team timings), **Alerts** (live notifications in 4 tiers with history), **Race control** (arrival ticks, automatic release into the safe lane, schedule drift, WhatsApp approvals), **Volunteers** (on duty now: Move, Sign out, uncovered posts; logins), register teams, full edit of every time, pause and penalty, DQ, volunteer logins, leaderboard, CSV export, audit log, **Test & reset** (simulation, beta reset) |
| `board.html` | Projector (admin login) | One live leaderboard for all teams of both days (no categories) + teams on course |
| `team.html` | Teams (no login) | Pick your team name, see own splits live |

Setup: see **[SETUP.md](SETUP.md)**.

## How timing works

- Course order: **S1 → R1 → S2 → R2 → S3 → R3 → S4 → R4**. Stations run on two lanes, **A** and **B** (A1/B1 … A4/B4). Runs are **R1–R4**, one shared route, no lanes.
- **Parent (race) clock** starts when Station 1 starts and stops when R4 ends. It includes transitions.
- **Station clock** covers only that station or run. Transition = gap between one segment's stop and the next one's start.
- **Discrepancy = pause / resume.** During a station or run it pauses both clocks; between stations it pauses the race clock only. Paused time is excluded.
- **Result = race time − paused time + penalties.** DQ teams are left out of the ranking.
- Every Start/Stop/Pause/Resume/Penalty uses the **database clock** (`now()`), never the phone's clock. Screens only display the difference.
- The database enforces the order (a team can't start S2 before R1 ends), one team per lane, one open pause per team, and roles (RLS).
- Every change to teams, times, pauses, penalties and logins is written to `audit_log` with who did it.

## Race control (event days)

- **Lanes are fixed.** A team races A1 → R1 → A2 → … → A4 → R4, or the same in lane B. The lane is set when the desk sends the team to the start (or at its first start) and the database refuses any other lane.
- **Arrival desk.** Admin → Race control → Day. Tick *Arrived* when a team reaches the MPH desk. It turns *Ready* after the warm-up (15 min, or *Ready now*).
- **Smart release.** For each lane the app predicts when every team in that lane will reach S2, S3 and S4 (learning each team's pace and the day's real segment times as results come in). It sends the next Ready team to the lane that is clear all the way round and idle longest, keeping at least 90 s between starts. With *Auto-release* on, the desk PC does this by itself; the team page turns green ("GO to A1 now") and A1/B1 volunteers see the team as Up next. In simulation this gave 0 station waits and a start about every 8 min.
- **If a team still meets a busy station,** the volunteer taps *Pause clock · station busy* and *Resume* when it frees. Paused time is not counted.
- **Plan report times** sets pairs every 16 min from 6:00 PM by Queue #. If the day runs late, a banner offers to push later report times and tell the group.
- **WhatsApp.** The page queues group messages (call-ups 45 min before a pair's report time, late notices 5 min after). Each one beeps and waits for **Send to group**. Only approved messages are sent, by `tools/outbox-sender.js` on the admin PC (copy it into the `whatsapp-group` folder, run `node outbox-sender.js --live`; without `--live` it is a dry run). If the sender is off, the page offers Copy text / Open in WhatsApp.
- Database add-on: `supabase/race_control.sql` (safe to re-run).

## Notifications (admin)

| Tier | What | Behaviour |
|---|---|---|
| Critical | Penalty, unexpected pause, DQ, problem reported at a post, lane-switch request, post closed, team due at a closed post, team expected at a post with no volunteer, run overdue | Red banner on every admin tab, repeating alarm until acknowledged |
| High | Team not arrived (+5 min), team 10+ min late (re-plan options), queue building, "station busy" pause, volunteer sign-out or admin move leaving a post empty, volunteer phone not responding, lane switched, no-show | Amber banner + beep, stays until dismissed |
| Normal | Check-in (with minutes early/late), sent to start, race start, moves to next station, resume, finish, handover, volunteer moved by admin (post still covered), re-plan confirmed | Alerts tab + counter |
| Info | Station/run done (post free), volunteer signs in, undo, penalty removed | Alerts tab (Everything) |

Database triggers write most of them (nothing is missed while the admin screen is closed); the desk PC screen adds the time-based ones (late teams, queues, uncovered posts, overdue runs). Database add-on: `supabase/final.sql` (safe to re-run).

## Simulation mode

Admin → Test & reset → *Turn simulation on*. Uses the real teams; the chosen day runs **today** from the chosen time (real dates are not changed). Every WhatsApp message is blocked in the database and by the sender. *Auto-play* moves teams through posts that have no volunteer signed in (one late team, one pause, one penalty). *Reset simulation* wipes only simulation timings, check-ins, pauses, penalties, notifications, sign-ins and messages; teams, report times and the audit log stay. *Practice speed* (4x, 6x, 8x) makes every expected time that many times shorter while simulation is on: report spacing, warm-up, gaps between starts, station and run predictions, slow-team alerts and auto-play. At 6x a station is expected to take about 40 s and a run about 55 s, so a 15-minute practice gets about 6 teams to the finish. Only the in-memory copy changes; the saved Timing settings stay real, and turning simulation off goes back to real speed. To go live: Reset, turn simulation off, Projector tab → Live, Race control → turn on auto-release / timed messages.

## Schedule import

Admin → Teams → *Import the schedule*: paste `team name, day, report time[, slot]` per line. Teams are matched by name.

## Moving volunteers (admin only)

Volunteers pick their post once, when they sign in, and stay on it. There is no *Change post* button and no automatic rotation. Only the admin moves someone: Volunteers tab → *On duty now* → *Move* → pick the new post. Their phone switches to the new post by itself, buzzes and shows *Moved by the admin*. If the move leaves the old post empty, the admin gets a High alert. *Sign out* sends a phone back to sign-in. Database add-on: `supabase/admin_move.sql` (safe to re-run; it also switches off the old rotation function; the unused `rotations` table stays).
