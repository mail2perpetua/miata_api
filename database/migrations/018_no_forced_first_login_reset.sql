-- 018 · No forced password change at first sign-in.
--
-- Admin-created accounts (reason account_created) and accounts given a temporary password or seeded (reason admin_request)
-- used to be sent to the Reset Password page at their next sign-in. They now sign in straight to their dashboard, so the
-- pending resets those reasons left behind are cleared. A reset owed under the course-completion policy (course_completed)
-- is kept.

UPDATE users
   SET must_reset_password = FALSE, password_reset_reason = NULL
 WHERE must_reset_password AND password_reset_reason IN ('account_created', 'admin_request');
