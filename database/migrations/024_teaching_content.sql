-- 024 · Teaching content professors manage, class links, and issued certificates.
--
--   modules.created_by        who added the module. Professors add modules to the courses they teach (migration 002's
--                             admin-only curriculum is unchanged); a professor may delete a module they added while
--                             nothing is attached to it.
--   lessons.meeting_url …     a weekly session's class links (015–016): the online class it is held in (Google Meet,
--                             Zoom or Microsoft Teams; meeting_platform is derived from the link, never client-supplied)
--                             and a recording. Only sessions (lessons with a week) carry links.
--   course_materials          documents (PDF, Word, PowerPoint, Excel, …) and links in a course or module, course-wide
--                             (batch_id NULL) or for one batch: the assignment rules of migration 010, without selected
--                             students. A module restricted to other batches takes its material with it
--                             (material_available_to).
--   module_results            a student's grade in a module, one row per attempt (a resit is attempt 2, …): A–F, where
--                             A–D pass and E–F fail. Recorded by the module's professors (as for reviewing submissions:
--                             the batch's professors for a batched enrolment) or admins; the transcript (mark sheet)
--                             prints the latest attempt of each module.
--   course_certificates       the Professional Certificate of Course Completion of a completed enrolment: its number
--                             (MIATA-C<year>-<n>, assigned once, on the first download) and the completion date it states.

-- ─── Modules: who added them ────────────────────────────────────────────

ALTER TABLE modules ADD COLUMN created_by BIGINT;
ALTER TABLE modules ADD CONSTRAINT fk_modules_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL;

-- ─── Weekly sessions: class links ───────────────────────────────────────

ALTER TABLE lessons ADD COLUMN meeting_url      TEXT;
ALTER TABLE lessons ADD COLUMN meeting_platform TEXT;
ALTER TABLE lessons ADD COLUMN recording_url    TEXT;
ALTER TABLE lessons ADD COLUMN links_updated_by BIGINT;
ALTER TABLE lessons ADD COLUMN links_updated_at TIMESTAMPTZ;

ALTER TABLE lessons ADD CONSTRAINT fk_lessons_links_updated_by FOREIGN KEY (links_updated_by) REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE lessons ADD CONSTRAINT ck_lessons_links_on_sessions
  CHECK (week_number IS NOT NULL OR (meeting_url IS NULL AND recording_url IS NULL));
ALTER TABLE lessons ADD CONSTRAINT ck_lessons_meeting_platform
  CHECK ((meeting_url IS NULL) = (meeting_platform IS NULL)
         AND (meeting_platform IS NULL OR meeting_platform IN ('google_meet', 'zoom', 'teams')));
ALTER TABLE lessons ADD CONSTRAINT ck_lessons_link_urls
  CHECK ((meeting_url IS NULL OR meeting_url ~ '^https://') AND (recording_url IS NULL OR recording_url ~ '^https://'));

-- ─── Course materials ───────────────────────────────────────────────────

-- Uploaded course material is stored as files of kind 'material' (UPLOAD_DIR/materials).
ALTER TABLE files DROP CONSTRAINT ck_files_kind;
ALTER TABLE files ADD CONSTRAINT ck_files_kind
  CHECK (kind IN ('video', 'attachment', 'submission', 'payment_proof', 'application_document', 'material'));

CREATE TABLE course_materials (
  id            BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  course_id     BIGINT      NOT NULL,
  module_id     BIGINT,
  batch_id      BIGINT,
  kind          TEXT        NOT NULL,          -- file: an uploaded document · link: a web address
  title         TEXT        NOT NULL,
  description   TEXT,
  file_id       BIGINT,
  url           TEXT,
  position      INTEGER     NOT NULL DEFAULT 0,
  is_published  BOOLEAN     NOT NULL DEFAULT FALSE,
  published_at  TIMESTAMPTZ,
  created_by    BIGINT,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A material keeps its course and batch (RESTRICT, like assignments: the service lists them among the reasons a course or
-- batch cannot be deleted); a deleted module leaves it on the course. The file row is deleted with the material by the
-- service, which also removes the bytes.
ALTER TABLE course_materials ADD CONSTRAINT fk_course_materials_course     FOREIGN KEY (course_id)  REFERENCES courses (id) ON DELETE RESTRICT;
ALTER TABLE course_materials ADD CONSTRAINT fk_course_materials_module     FOREIGN KEY (module_id)  REFERENCES modules (id) ON DELETE SET NULL;
ALTER TABLE course_materials ADD CONSTRAINT fk_course_materials_batch      FOREIGN KEY (batch_id)   REFERENCES batches (id) ON DELETE RESTRICT;
ALTER TABLE course_materials ADD CONSTRAINT fk_course_materials_file       FOREIGN KEY (file_id)    REFERENCES files (id)   ON DELETE RESTRICT;
ALTER TABLE course_materials ADD CONSTRAINT fk_course_materials_created_by FOREIGN KEY (created_by) REFERENCES users (id)   ON DELETE SET NULL;

ALTER TABLE course_materials ADD CONSTRAINT uq_course_materials_file UNIQUE (file_id);
ALTER TABLE course_materials ADD CONSTRAINT ck_course_materials_kind CHECK (kind IN ('file', 'link'));
ALTER TABLE course_materials ADD CONSTRAINT ck_course_materials_content
  CHECK ((kind = 'file') = (file_id IS NOT NULL) AND (kind = 'link') = (url IS NOT NULL));
ALTER TABLE course_materials ADD CONSTRAINT ck_course_materials_url CHECK (url IS NULL OR url ~ '^https?://');
ALTER TABLE course_materials ADD CONSTRAINT ck_course_materials_title CHECK (length(trim(title)) BETWEEN 1 AND 200);
ALTER TABLE course_materials ADD CONSTRAINT ck_course_materials_published CHECK (NOT is_published OR published_at IS NOT NULL);

CREATE INDEX course_materials_course_idx ON course_materials (course_id, is_published);
CREATE INDEX course_materials_module_idx ON course_materials (module_id);
CREATE INDEX course_materials_batch_idx ON course_materials (batch_id);

CREATE TRIGGER course_materials_updated_at BEFORE UPDATE ON course_materials FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Same rule as assignment_assigned_to (010), without selected students: the module is available to the student, and the
-- material is course-wide or for the student's batch.
CREATE FUNCTION material_available_to(p_batch_id BIGINT, p_module_id BIGINT, p_student_id BIGINT) RETURNS BOOLEAN
LANGUAGE sql STABLE AS $$
  SELECT module_available_to(p_module_id, p_student_id)
     AND (p_batch_id IS NULL
          OR EXISTS (SELECT 1 FROM batch_students bs WHERE bs.batch_id = p_batch_id AND bs.student_id = p_student_id))
$$;

-- ─── Module results (the mark sheet) ────────────────────────────────────

CREATE TABLE module_results (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  module_id    BIGINT      NOT NULL,
  student_id   BIGINT      NOT NULL,
  attempt_no   INTEGER     NOT NULL DEFAULT 1,
  grade        TEXT        NOT NULL,
  result       TEXT        NOT NULL GENERATED ALWAYS AS (CASE WHEN grade IN ('A', 'B', 'C', 'D') THEN 'pass' ELSE 'fail' END) STORED,
  remarks      TEXT,
  recorded_by  BIGINT,
  recorded_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Results are student records: their module and student are kept (the services list them among the reasons a module or
-- student cannot be deleted).
ALTER TABLE module_results ADD CONSTRAINT fk_module_results_module      FOREIGN KEY (module_id)   REFERENCES modules (id) ON DELETE RESTRICT;
ALTER TABLE module_results ADD CONSTRAINT fk_module_results_student     FOREIGN KEY (student_id)  REFERENCES users (id)   ON DELETE RESTRICT;
ALTER TABLE module_results ADD CONSTRAINT fk_module_results_recorded_by FOREIGN KEY (recorded_by) REFERENCES users (id)   ON DELETE SET NULL;

ALTER TABLE module_results ADD CONSTRAINT uq_module_results_attempt UNIQUE (module_id, student_id, attempt_no);
ALTER TABLE module_results ADD CONSTRAINT ck_module_results_attempt CHECK (attempt_no BETWEEN 1 AND 20);
ALTER TABLE module_results ADD CONSTRAINT ck_module_results_grade CHECK (grade IN ('A', 'B', 'C', 'D', 'E', 'F'));

CREATE INDEX module_results_student_idx ON module_results (student_id, module_id, attempt_no DESC);

CREATE TRIGGER module_results_updated_at BEFORE UPDATE ON module_results FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- ─── Certificates ───────────────────────────────────────────────────────

CREATE SEQUENCE course_certificate_number_seq;

CREATE TABLE course_certificates (
  id                  BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enrolment_id        BIGINT      NOT NULL,
  certificate_number  TEXT        NOT NULL,
  completed_on        DATE        NOT NULL,   -- the completion date the certificate states
  issued_at           TIMESTAMPTZ NOT NULL DEFAULT now(),
  issued_by           BIGINT                  -- who first downloaded it (the student, or an admin)
);

-- An issued certificate is a record: its enrolment (which, once completed, cannot be deleted) is kept.
ALTER TABLE course_certificates ADD CONSTRAINT fk_course_certificates_enrolment FOREIGN KEY (enrolment_id) REFERENCES course_enrolments (id) ON DELETE RESTRICT;
ALTER TABLE course_certificates ADD CONSTRAINT fk_course_certificates_issued_by FOREIGN KEY (issued_by)    REFERENCES users (id)             ON DELETE SET NULL;
ALTER TABLE course_certificates ADD CONSTRAINT uq_course_certificates_enrolment UNIQUE (enrolment_id);
ALTER TABLE course_certificates ADD CONSTRAINT uq_course_certificates_number    UNIQUE (certificate_number);
