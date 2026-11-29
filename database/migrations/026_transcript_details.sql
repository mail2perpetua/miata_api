-- 026 · Transcript details an admin corrects for one student.
--
--   student_transcripts                        the student's transcript corrections: the name it prints (NULL: the account
--                                              name) and who last changed a printed detail of it, and when
--   course_enrolments.transcript_course_title  a course's title as printed on that student's transcript (NULL: the course's
--                                              title)
--
-- Grades are not stored here: the transcript prints the student's module results (migration 024), which an admin may
-- correct from the same editor. Every change is recorded in activity_logs (transcript.updated, module_result.*).

CREATE TABLE student_transcripts (
  student_id    BIGINT      PRIMARY KEY,
  student_name  TEXT,
  edited_by     BIGINT,
  edited_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE student_transcripts ADD CONSTRAINT fk_student_transcripts_student   FOREIGN KEY (student_id) REFERENCES users (id) ON DELETE CASCADE;
ALTER TABLE student_transcripts ADD CONSTRAINT fk_student_transcripts_edited_by FOREIGN KEY (edited_by)  REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE student_transcripts ADD CONSTRAINT ck_student_transcripts_student_name
  CHECK (student_name IS NULL OR char_length(btrim(student_name)) BETWEEN 2 AND 120);

ALTER TABLE course_enrolments ADD COLUMN transcript_course_title TEXT;
ALTER TABLE course_enrolments ADD CONSTRAINT ck_course_enrolments_transcript_course_title
  CHECK (transcript_course_title IS NULL OR char_length(btrim(transcript_course_title)) BETWEEN 2 AND 200);
