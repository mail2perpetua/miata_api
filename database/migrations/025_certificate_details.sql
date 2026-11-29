-- 025 · Certificate details an admin may correct, one student's certificate at a time.
--
--   course_certificates.student_name   the name printed on the certificate when it differs from the student's account name
--                                      (NULL: the account name, as before — so a later correction of the account follows)
--   course_certificates.course_title   the course as printed (NULL: the course's title)
--   course_certificates.issued_on      the date of issue printed (NULL: the day it was first issued, issued_at in APP_TIMEZONE)
--   course_certificates.edited_by      who last changed the details, and when (NULL: never changed)
--   course_certificates.edited_at
--
-- The certificate number and the completion date (completed_on) were already stored and may now be changed too. Every
-- change is recorded in activity_logs (certificate.updated) with the previous and new values.

ALTER TABLE course_certificates ADD COLUMN student_name TEXT;
ALTER TABLE course_certificates ADD COLUMN course_title TEXT;
ALTER TABLE course_certificates ADD COLUMN issued_on    DATE;
ALTER TABLE course_certificates ADD COLUMN edited_by    BIGINT;
ALTER TABLE course_certificates ADD COLUMN edited_at    TIMESTAMPTZ;

ALTER TABLE course_certificates ADD CONSTRAINT fk_course_certificates_edited_by FOREIGN KEY (edited_by) REFERENCES users (id) ON DELETE SET NULL;

-- A number is printed and used as the PDF's file name: letters, digits and hyphens (MIATA-C<year>-<n> when generated).
ALTER TABLE course_certificates ADD CONSTRAINT ck_course_certificates_number
  CHECK (certificate_number ~ '^[A-Z0-9][A-Z0-9-]{2,39}$');
ALTER TABLE course_certificates ADD CONSTRAINT ck_course_certificates_student_name
  CHECK (student_name IS NULL OR char_length(btrim(student_name)) BETWEEN 2 AND 120);
ALTER TABLE course_certificates ADD CONSTRAINT ck_course_certificates_course_title
  CHECK (course_title IS NULL OR char_length(btrim(course_title)) BETWEEN 2 AND 200);
ALTER TABLE course_certificates ADD CONSTRAINT ck_course_certificates_issued_after_completion
  CHECK (issued_on IS NULL OR issued_on >= completed_on);
ALTER TABLE course_certificates ADD CONSTRAINT ck_course_certificates_edited
  CHECK (edited_by IS NULL OR edited_at IS NOT NULL);
