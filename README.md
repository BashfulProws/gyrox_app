# GYROX race control

Race timing for **GYROX**, The Health Club's fitness race at GIM (14–15 Dec 2026, MPH).
A mobile web app (installable PWA) on **GitHub Pages**, with **Supabase** for logins, the live database and the audit trail.

| Page | Who | What |
|---|---|---|
| `volunteer.html` | Volunteers / referees (login) | Pick your post (A1–A4, B1–B4, R1–R4), type a team code, Start / Stop, Pause / Resume (discrepancy), + Penalty, undo a mistaken tap (2 min) |
| `admin.html` | Health Club admins (login) | Queue view and "call next team", register teams and codes, full edit of every time, pause and penalty, DQ, volunteer logins, leaderboard, CSV export, audit log |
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
