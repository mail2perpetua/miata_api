-- 021 · Apply Now form: only full name, e-mail, phone and country are mandatory.
--
-- Mode of study and the statement of purpose become optional (NULL when not given). The existing CHECK constraints
-- still apply when a value is present (study_mode hybrid / on_shore; statement 1–5000 characters). Every document upload
-- is optional too; that rule lives in the API, not the schema.

ALTER TABLE online_applications ALTER COLUMN study_mode DROP NOT NULL;
ALTER TABLE online_applications ALTER COLUMN statement DROP NOT NULL;
