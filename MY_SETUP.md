# Your own copy of GYROX

1. Supabase: create a project (or use an empty one). SQL Editor, run `supabase/schema.sql`, then `supabase/public_board.sql` and `supabase/pause_reason.sql` if the board or pause reasons are used.
2. Create your admin: `select public.admin_create_user('yourname', 'a-strong-password', 'Your Name', 'admin');`
3. Authentication, Sign In / Providers: turn off "Allow new users to sign up".
4. Project Settings, API: copy the Project URL and publishable key into `js/config.js`.
5. Push this folder to your own GitHub repo (public for free Pages), then Settings, Pages, Deploy from branch, main, root.
6. Add volunteers from Admin, Volunteers. See SETUP.md for the event-day checklist.
