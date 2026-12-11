# GYROX race control

Race timing for **GYROX**, The Health Club's fitness race at GIM (14–15 Dec 2026, MPH).
A mobile web app (installable PWA) on **GitHub Pages**, with **Supabase** for logins, the live database and the audit trail.

| Page | Who | What |
|---|---|---|
| `volunteer.html` | Volunteers / referees (login) | Pick your post (A1–A4, B1–B4, R1–R4), type a team code, Start / Stop, Pause / Resume (discrepancy), + Penalty, undo a mistaken tap (2 min) |
| `admin.html` | Health Club admins (login) | **Race control** (arrival ticks, automatic release into the safe lane, schedule drift, WhatsApp approvals), course view, register teams and codes, full edit of every time, pause and penalty, DQ, volunteer logins, leaderboard, CSV export, audit log |
| `board.html` | Projector (admin login) | Live leaderboard (both days, Day 1/Day 2 tags, category filter) + teams on course |
| `team.html` | Teams (no login) | Enter team code, see own splits live |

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
