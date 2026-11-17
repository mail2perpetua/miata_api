-- 020 · Online applications: the website's Apply Now form.
--
--   online_applications ─ 1:N ─ application_documents ─ 1:1 ─ files (kind 'application_document')
--   online_applications.student_id → users   the student account created (or linked) when an admin approves it
--
-- An applicant sends their personal details, preferred mode of study, academic and identity documents and a statement of
-- purpose. Admins review it under Students → Online Applications:
--   status   pending → approved (a student account is created, or an existing student with the same e-mail is linked)
--            pending → rejected (and rejected → approved / pending if the decision is reconsidered).
-- Approved applications stay listed with their student. reference_number APP-<year>-<n> is quoted to the applicant.

CREATE SEQUENCE application_reference_seq START 1001;

CREATE TABLE online_applications (
  id                 BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  reference_number   TEXT        NOT NULL,
  full_name          TEXT        NOT NULL,
  email              TEXT        NOT NULL,
  phone              TEXT        NOT NULL,
  country            TEXT        NOT NULL,
  agent_name         TEXT,
  agent_contact      TEXT,
  study_mode         TEXT        NOT NULL,
  statement          TEXT        NOT NULL,
  status             TEXT        NOT NULL DEFAULT 'pending',
  review_note        TEXT,
  reviewed_by        BIGINT,
  reviewed_at        TIMESTAMPTZ,
  student_id         BIGINT,
  terms_accepted_at  TIMESTAMPTZ NOT NULL,
  ip_address         TEXT,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE application_documents (
  id              BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  application_id  BIGINT      NOT NULL,
  file_id         BIGINT      NOT NULL,
  category        TEXT        NOT NULL,
  created_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Relationships
ALTER TABLE online_applications   ADD CONSTRAINT fk_online_applications_reviewed_by FOREIGN KEY (reviewed_by)    REFERENCES users (id)               ON DELETE SET NULL;
ALTER TABLE online_applications   ADD CONSTRAINT fk_online_applications_student     FOREIGN KEY (student_id)     REFERENCES users (id)               ON DELETE SET NULL;
ALTER TABLE application_documents ADD CONSTRAINT fk_application_documents_application FOREIGN KEY (application_id) REFERENCES online_applications (id) ON DELETE CASCADE;
ALTER TABLE application_documents ADD CONSTRAINT fk_application_documents_file      FOREIGN KEY (file_id)        REFERENCES files (id)               ON DELETE CASCADE;

-- Constraints
ALTER TABLE online_applications ADD CONSTRAINT uq_online_applications_reference UNIQUE (reference_number);
ALTER TABLE online_applications ADD CONSTRAINT ck_online_applications_status CHECK (status IN ('pending', 'approved', 'rejected'));
ALTER TABLE online_applications ADD CONSTRAINT ck_online_applications_study_mode CHECK (study_mode IN ('hybrid', 'on_shore'));
ALTER TABLE online_applications ADD CONSTRAINT ck_online_applications_statement CHECK (length(statement) BETWEEN 1 AND 5000);
ALTER TABLE online_applications ADD CONSTRAINT ck_online_applications_reviewed CHECK (status = 'pending' OR reviewed_at IS NOT NULL);
ALTER TABLE application_documents ADD CONSTRAINT uq_application_documents_file UNIQUE (file_id);
ALTER TABLE application_documents ADD CONSTRAINT ck_application_documents_category CHECK (category IN (
  'degree_certificate', 'transcript', 'passport', 'cv', 'english_proficiency', 'reference_letter', 'work_experience'));

ALTER TABLE files DROP CONSTRAINT ck_files_kind;
ALTER TABLE files ADD CONSTRAINT ck_files_kind CHECK (kind IN ('video', 'attachment', 'submission', 'payment_proof', 'application_document'));

-- Indexes
CREATE INDEX online_applications_status_idx ON online_applications (status, created_at DESC);
CREATE INDEX online_applications_email_idx ON online_applications (lower(email));
CREATE INDEX application_documents_application_idx ON application_documents (application_id);

-- Triggers
CREATE TRIGGER online_applications_updated_at BEFORE UPDATE ON online_applications FOR EACH ROW EXECUTE FUNCTION set_updated_at();
