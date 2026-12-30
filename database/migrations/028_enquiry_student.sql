-- 028 · Students added from enquiries, and a notes list without the automatic entries.
--
--   enquiries.student_id     the student account created with "Add student" on a converted enquiry. UNIQUE: one student
--                            per enquiry. NULL again when that student is deleted.
--   enquiry_notes.is_system  status changes and offer letter events that used to be written as notes. They are kept but
--                            no longer listed (the activity log records these events); new ones are not written.

ALTER TABLE enquiries ADD COLUMN student_id BIGINT;
ALTER TABLE enquiries ADD CONSTRAINT fk_enquiries_student FOREIGN KEY (student_id) REFERENCES users (id) ON DELETE SET NULL;
ALTER TABLE enquiries ADD CONSTRAINT uq_enquiries_student UNIQUE (student_id);

ALTER TABLE enquiry_notes ADD COLUMN is_system BOOLEAN NOT NULL DEFAULT FALSE;
UPDATE enquiry_notes SET is_system = TRUE
 WHERE note ~ '^Status changed from (New|Contacted|Follow-up|Converted|Closed) to (New|Contacted|Follow-up|Converted|Closed)$'
    OR note ~ '^(Conditional|Unconditional) offer letter MIATA-[0-9]{4}-[0-9]+ (generated$|updated after it was sent — send it again$|e-mailed to )';
