-- 023 · Practical worksheets: clinical training logbooks set by professors or admins and completed by students.
--
--   practical_worksheets (course, module?, batch?) ─ 1:N ─ worksheet_submissions   one logbook per student and worksheet
--                                                         ├─ 1:N ─ worksheet_entries  the Clinical Scan Log rows
--                                                         └─ 1:N ─ worksheet_reviews  each review decision with feedback
--   practical_worksheets ─ N:M ─ students via worksheet_students   (selected students of a batch worksheet)
--
-- Who a worksheet is for follows the assignment rules of migration 010: course-wide (batch_id NULL), one batch, or
-- selected students of one batch; a module restricted to other batches takes its worksheets with it
-- (worksheet_assigned_to). The template (template_file_id) is the blank worksheet students download.
--
-- A student's logbook (worksheet_submissions), enforced by the trigger below:
--   (first save)          → draft        the student fills in the logbook details and scan log entries
--   draft | rework        → submitted    the student submits (at least one entry or a completed worksheet file)
--   submitted             → in_review    a reviewer opens it or annotates an entry
--   submitted | in_review → completed    sign-off: every entry is verified, the totals are recorded in the review
--   submitted | in_review → rework       feedback required; the student edits and submits again
--   completed             → rework       a reviewer reopens a signed-off logbook (feedback required)
-- Students edit only while draft or rework. A verified entry (verified_at) is signed by its reviewer; a student who
-- changes it clears the verification. The Specialty Summary is derived from the entries and never stored.

-- ─── Tables ─────────────────────────────────────────────────────────────

CREATE TABLE practical_worksheets (
  id                BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id         BIGINT      NOT NULL,
  module_id         BIGINT,
  batch_id          BIGINT,
  title             TEXT        NOT NULL,
  instructions      TEXT,
  due_at            TIMESTAMPTZ,
  is_published      BOOLEAN     NOT NULL DEFAULT FALSE,
  template_file_id  BIGINT,
  created_by        BIGINT,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE worksheet_students (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  worksheet_id  BIGINT      NOT NULL,
  student_id    BIGINT      NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE worksheet_submissions (
  id                      BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  worksheet_id            BIGINT      NOT NULL,
  student_id              BIGINT      NOT NULL,
  status                  TEXT        NOT NULL DEFAULT 'draft',
  training_site           TEXT,
  training_start          DATE,
  training_end            DATE,
  clinical_supervisor     TEXT,
  modality                TEXT,
  notes                   TEXT,
  file_id                 BIGINT,
  submitted_at            TIMESTAMPTZ,
  submit_count            INTEGER     NOT NULL DEFAULT 0,
  reviewed_at             TIMESTAMPTZ,
  reviewed_by             BIGINT,
  supervisor_designation  TEXT,
  created_at              TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at              TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE worksheet_entries (
  id                   BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  submission_id        BIGINT       NOT NULL,
  entry_date           DATE         NOT NULL,
  category             TEXT         NOT NULL,
  procedure_type       TEXT         NOT NULL,
  scan_count           INTEGER      NOT NULL DEFAULT 0,
  duration_hours       NUMERIC(4,2) NOT NULL DEFAULT 0,
  supervisor_name      TEXT,
  reflection           TEXT,
  supervisor_feedback  TEXT,
  verified_at          TIMESTAMPTZ,
  verified_by          BIGINT,
  created_at           TIMESTAMPTZ  NOT NULL DEFAULT now(),
  updated_at           TIMESTAMPTZ  NOT NULL DEFAULT now()
);

CREATE TABLE worksheet_reviews (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  submission_id   BIGINT       NOT NULL,
  reviewer_id     BIGINT       NOT NULL,
  decision        TEXT         NOT NULL,
  feedback        TEXT,
  verified_scans  INTEGER,
  verified_hours  NUMERIC(8,2),
  created_at      TIMESTAMPTZ  NOT NULL DEFAULT now()
);

-- ─── Relationships ──────────────────────────────────────────────────────
-- A worksheet keeps its course and batch (RESTRICT, like assignments); a deleted module leaves it on the course.
-- Logbooks are student records: they keep their worksheet, student, file and reviewers (RESTRICT).

ALTER TABLE practical_worksheets ADD CONSTRAINT fk_practical_worksheets_course     FOREIGN KEY (course_id)        REFERENCES courses (id) ON DELETE RESTRICT;
ALTER TABLE practical_worksheets ADD CONSTRAINT fk_practical_worksheets_module     FOREIGN KEY (module_id)        REFERENCES modules (id) ON DELETE SET NULL;
ALTER TABLE practical_worksheets ADD CONSTRAINT fk_practical_worksheets_batch      FOREIGN KEY (batch_id)         REFERENCES batches (id) ON DELETE RESTRICT;
ALTER TABLE practical_worksheets ADD CONSTRAINT fk_practical_worksheets_template   FOREIGN KEY (template_file_id) REFERENCES files (id)   ON DELETE SET NULL;
ALTER TABLE practical_worksheets ADD CONSTRAINT fk_practical_worksheets_created_by FOREIGN KEY (created_by)       REFERENCES users (id)   ON DELETE SET NULL;

ALTER TABLE worksheet_students ADD CONSTRAINT fk_worksheet_students_worksheet FOREIGN KEY (worksheet_id) REFERENCES practical_worksheets (id) ON DELETE CASCADE;
ALTER TABLE worksheet_students ADD CONSTRAINT fk_worksheet_students_student   FOREIGN KEY (student_id)   REFERENCES users (id)                ON DELETE CASCADE;

ALTER TABLE worksheet_submissions ADD CONSTRAINT fk_worksheet_submissions_worksheet   FOREIGN KEY (worksheet_id) REFERENCES practical_worksheets (id) ON DELETE RESTRICT;
ALTER TABLE worksheet_submissions ADD CONSTRAINT fk_worksheet_submissions_student     FOREIGN KEY (student_id)   REFERENCES users (id)                ON DELETE RESTRICT;
ALTER TABLE worksheet_submissions ADD CONSTRAINT fk_worksheet_submissions_file        FOREIGN KEY (file_id)      REFERENCES files (id)                ON DELETE RESTRICT;
ALTER TABLE worksheet_submissions ADD CONSTRAINT fk_worksheet_submissions_reviewed_by FOREIGN KEY (reviewed_by)  REFERENCES users (id)                ON DELETE SET NULL;

ALTER TABLE worksheet_entries ADD CONSTRAINT fk_worksheet_entries_submission  FOREIGN KEY (submission_id) REFERENCES worksheet_submissions (id) ON DELETE CASCADE;
ALTER TABLE worksheet_entries ADD CONSTRAINT fk_worksheet_entries_verified_by FOREIGN KEY (verified_by)   REFERENCES users (id)                 ON DELETE SET NULL;

ALTER TABLE worksheet_reviews ADD CONSTRAINT fk_worksheet_reviews_submission FOREIGN KEY (submission_id) REFERENCES worksheet_submissions (id) ON DELETE CASCADE;
ALTER TABLE worksheet_reviews ADD CONSTRAINT fk_worksheet_reviews_reviewer   FOREIGN KEY (reviewer_id)   REFERENCES users (id)                 ON DELETE RESTRICT;

-- ─── Constraints ────────────────────────────────────────────────────────

ALTER TABLE worksheet_students ADD CONSTRAINT uq_worksheet_students UNIQUE (worksheet_id, student_id);

ALTER TABLE worksheet_submissions ADD CONSTRAINT uq_worksheet_submissions UNIQUE (worksheet_id, student_id);
ALTER TABLE worksheet_submissions ADD CONSTRAINT uq_worksheet_submissions_file UNIQUE (file_id);
ALTER TABLE worksheet_submissions ADD CONSTRAINT ck_worksheet_submissions_status
  CHECK (status IN ('draft', 'submitted', 'in_review', 'rework', 'completed'));
-- A draft has never been submitted; anything else has, at least once.
ALTER TABLE worksheet_submissions ADD CONSTRAINT ck_worksheet_submissions_submitted
  CHECK ((status = 'draft') = (submit_count = 0) AND (status = 'draft' OR submitted_at IS NOT NULL));
ALTER TABLE worksheet_submissions ADD CONSTRAINT ck_worksheet_submissions_reviewed
  CHECK (status NOT IN ('completed', 'rework') OR reviewed_at IS NOT NULL);
ALTER TABLE worksheet_submissions ADD CONSTRAINT ck_worksheet_submissions_period
  CHECK (training_start IS NULL OR training_end IS NULL OR training_end >= training_start);

-- The specialty / examination categories of the logbook's Clinical Scan Log.
ALTER TABLE worksheet_entries ADD CONSTRAINT ck_worksheet_entries_category CHECK (category IN (
  'abdominal', 'obstetrics', 'gynaecology', 'small_parts_thyroid', 'breast', 'vascular_doppler', 'musculoskeletal',
  'scrotal', 'paediatric', 'cardiac_echo', 'general_ultrasound', 'other'));
ALTER TABLE worksheet_entries ADD CONSTRAINT ck_worksheet_entries_procedure CHECK (length(procedure_type) BETWEEN 1 AND 200);
ALTER TABLE worksheet_entries ADD CONSTRAINT ck_worksheet_entries_scans CHECK (scan_count BETWEEN 0 AND 500);
ALTER TABLE worksheet_entries ADD CONSTRAINT ck_worksheet_entries_hours CHECK (duration_hours >= 0 AND duration_hours <= 24);
ALTER TABLE worksheet_entries ADD CONSTRAINT ck_worksheet_entries_activity CHECK (scan_count > 0 OR duration_hours > 0);

ALTER TABLE worksheet_reviews ADD CONSTRAINT ck_worksheet_reviews_decision CHECK (decision IN ('completed', 'rework'));
ALTER TABLE worksheet_reviews ADD CONSTRAINT ck_worksheet_reviews_rework_feedback
  CHECK (decision <> 'rework' OR length(trim(coalesce(feedback, ''))) > 0);
-- A sign-off records the totals it verified.
ALTER TABLE worksheet_reviews ADD CONSTRAINT ck_worksheet_reviews_totals
  CHECK (decision <> 'completed' OR (verified_scans IS NOT NULL AND verified_hours IS NOT NULL));

-- ─── Indexes ────────────────────────────────────────────────────────────

CREATE INDEX practical_worksheets_course_idx ON practical_worksheets (course_id, is_published);
CREATE INDEX practical_worksheets_module_idx ON practical_worksheets (module_id);
CREATE INDEX practical_worksheets_batch_idx ON practical_worksheets (batch_id);
CREATE INDEX worksheet_students_student_idx ON worksheet_students (student_id);
CREATE INDEX worksheet_submissions_student_idx ON worksheet_submissions (student_id);
CREATE INDEX worksheet_submissions_status_idx ON worksheet_submissions (status, submitted_at DESC);
CREATE INDEX worksheet_entries_submission_idx ON worksheet_entries (submission_id, entry_date, id);
CREATE INDEX worksheet_reviews_submission_idx ON worksheet_reviews (submission_id, created_at);

-- ─── Triggers ───────────────────────────────────────────────────────────

CREATE TRIGGER practical_worksheets_updated_at  BEFORE UPDATE ON practical_worksheets  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER worksheet_submissions_updated_at BEFORE UPDATE ON worksheet_submissions FOR EACH ROW EXECUTE FUNCTION set_updated_at();
CREATE TRIGGER worksheet_entries_updated_at     BEFORE UPDATE ON worksheet_entries     FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- The services return friendly 409s first; this trigger guarantees no code path (or manual SQL) skips the lifecycle.
CREATE FUNCTION check_worksheet_status_transition() RETURNS trigger AS $$
BEGIN
  IF NEW.status = OLD.status
     OR (OLD.status IN ('draft', 'rework') AND NEW.status = 'submitted')
     OR (OLD.status = 'submitted' AND NEW.status IN ('in_review', 'completed', 'rework'))
     OR (OLD.status = 'in_review' AND NEW.status IN ('completed', 'rework'))
     OR (OLD.status = 'completed' AND NEW.status = 'rework') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Worksheet status cannot change from % to %', OLD.status, NEW.status
    USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER worksheet_submissions_status_transition
  BEFORE UPDATE OF status ON worksheet_submissions
  FOR EACH ROW EXECUTE FUNCTION check_worksheet_status_transition();

-- ─── Audience rule ──────────────────────────────────────────────────────
-- Same rule as assignment_assigned_to (010): the module is available to the student, and the worksheet is course-wide
-- or set for the student's batch (and, if students were selected, the student is one of them).

CREATE FUNCTION worksheet_assigned_to(p_worksheet_id BIGINT, p_batch_id BIGINT, p_module_id BIGINT, p_student_id BIGINT)
RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
  SELECT module_available_to(p_module_id, p_student_id)
     AND (p_batch_id IS NULL
          OR (EXISTS (SELECT 1 FROM batch_students bs WHERE bs.batch_id = p_batch_id AND bs.student_id = p_student_id)
              AND (NOT EXISTS (SELECT 1 FROM worksheet_students x WHERE x.worksheet_id = p_worksheet_id)
                   OR EXISTS (SELECT 1 FROM worksheet_students x
                               WHERE x.worksheet_id = p_worksheet_id AND x.student_id = p_student_id))))
$$;
