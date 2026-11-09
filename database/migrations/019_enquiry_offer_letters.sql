-- 019 · Conditional offer letters: an admin prepares a Conditional Letter of Offer from an enquiry, previews the PDF
-- and emails it to the enquirer.
--
--   enquiries ─ 1:1 ─ enquiry_offer_letters   No row = the offer letter is "pending" (not generated yet).
--
-- The row holds every detail printed on the letter (student, programme, dates and fees), captured when the admin
-- generates it, so the PDF can be rendered again exactly for the preview, the e-mail and downloads.
--   status            generated → sent. Changing the details of a sent letter makes it "generated" again until re-sent.
--   reference_number  MIATA-<year>-<n>, assigned once (first generation) from offer_letter_reference_seq; kept on edits.
--   email_status      outcome of the last send attempt: sending (in flight) | sent | failed | skipped; email_error why.
--   sent_at, sent_to, sent_by, sent_count, sent_pdf_key
--                     the last successful send; sent_pdf_key is the stored copy of exactly the PDF that was e-mailed.

CREATE SEQUENCE offer_letter_reference_seq START 1001;

CREATE TABLE enquiry_offer_letters (
  id                     BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  enquiry_id             BIGINT        NOT NULL,
  reference_number       TEXT          NOT NULL,
  status                 TEXT          NOT NULL DEFAULT 'generated',
  letter_date            DATE          NOT NULL,
  student_name           TEXT          NOT NULL,
  address                TEXT,
  country                TEXT,
  course_id              BIGINT,
  course_title           TEXT          NOT NULL,
  study_mode             TEXT,
  start_date             DATE          NOT NULL,
  end_date               DATE          NOT NULL,
  currency               TEXT          NOT NULL DEFAULT 'AUD',
  tuition_fee            NUMERIC(12,2) NOT NULL,
  deposit_amount         NUMERIC(12,2) NOT NULL,
  full_payment_discount  NUMERIC(12,2) NOT NULL DEFAULT 0,
  email_status           TEXT,
  email_error            TEXT,
  send_started_at        TIMESTAMPTZ,
  sent_at                TIMESTAMPTZ,
  sent_to                TEXT,
  sent_count             INTEGER       NOT NULL DEFAULT 0,
  sent_pdf_key           TEXT,
  generated_by           BIGINT,
  sent_by                BIGINT,
  created_at             TIMESTAMPTZ   NOT NULL DEFAULT now(),
  updated_at             TIMESTAMPTZ   NOT NULL DEFAULT now()
);

-- Relationships
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT fk_enquiry_offer_letters_enquiry      FOREIGN KEY (enquiry_id)   REFERENCES enquiries (id) ON DELETE CASCADE;
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT fk_enquiry_offer_letters_course       FOREIGN KEY (course_id)    REFERENCES courses (id)   ON DELETE SET NULL;
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT fk_enquiry_offer_letters_generated_by FOREIGN KEY (generated_by) REFERENCES users (id)     ON DELETE SET NULL;
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT fk_enquiry_offer_letters_sent_by      FOREIGN KEY (sent_by)      REFERENCES users (id)     ON DELETE SET NULL;

-- Constraints
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT uq_enquiry_offer_letters_enquiry   UNIQUE (enquiry_id);
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT uq_enquiry_offer_letters_reference UNIQUE (reference_number);
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_status CHECK (status IN ('generated', 'sent'));
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_email_status
  CHECK (email_status IS NULL OR email_status IN ('sending', 'sent', 'failed', 'skipped'));
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_dates CHECK (end_date > start_date);
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_currency CHECK (currency ~ '^[A-Z]{3}$');
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_amounts CHECK (
  tuition_fee > 0
  AND deposit_amount >= 0 AND deposit_amount <= tuition_fee
  AND full_payment_discount >= 0 AND full_payment_discount < tuition_fee);
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_sent CHECK (
  status <> 'sent' OR (sent_at IS NOT NULL AND sent_to IS NOT NULL AND sent_count > 0));

-- Indexes (the enquiry list filters by offer letter status)
CREATE INDEX enquiry_offer_letters_status_idx ON enquiry_offer_letters (status);

-- Triggers
CREATE TRIGGER enquiry_offer_letters_updated_at BEFORE UPDATE ON enquiry_offer_letters FOR EACH ROW EXECUTE FUNCTION set_updated_at();
