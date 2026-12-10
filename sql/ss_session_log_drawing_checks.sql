-- Which of the three drawing checks a logged session touched.
--
-- Drawings are checked off three times, independently: Plates / Plasma,
-- Posts & Beams, and Fabricated. The app writes the ids of the checks that
-- changed during the session, comma-joined in that order, e.g. 'plates' or
-- 'plates, fab'. Null when the session only touched cut lists.
--
-- Safe to run more than once. Until it has been run, the app logs sessions
-- without this column (it retries the insert without it), so nothing is lost
-- if the app update goes out first.
--
-- The existing RLS insert/select policies on ss_session_log cover the new
-- column; no policy change needed.

alter table public.ss_session_log
  add column if not exists drawing_checks text;

comment on column public.ss_session_log.drawing_checks is
  'Drawing checks touched in the session: comma-joined ids from plates, beams, fab. Null if only cut lists were counted.';
