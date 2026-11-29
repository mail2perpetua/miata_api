-- 027 · Offer letter types: besides the Conditional Letter of Offer (migration 019), an admin can issue an
-- Unconditional Letter of Offer from the same enquiry.
--
--   enquiries ─ 1:N ─ enquiry_offer_letters   at most one letter of each type per enquiry; no row of a type = that
--                                             letter is "pending".
--
--   letter_type             conditional (every letter before this migration) | unconditional. Each letter has its own
--                           reference number, status, e-mail outcome and stored copy of the sent PDF.
--   deposit_amount,
--   full_payment_discount   the payment terms of a conditional letter. An unconditional letter prints no payment terms,
--                           so both are NULL on it (and required on a conditional one, as before).

ALTER TABLE enquiry_offer_letters ADD COLUMN letter_type TEXT NOT NULL DEFAULT 'conditional';
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_type CHECK (letter_type IN ('conditional', 'unconditional'));

ALTER TABLE enquiry_offer_letters DROP CONSTRAINT uq_enquiry_offer_letters_enquiry;
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT uq_enquiry_offer_letters_enquiry_type UNIQUE (enquiry_id, letter_type);

ALTER TABLE enquiry_offer_letters ALTER COLUMN deposit_amount DROP NOT NULL;
ALTER TABLE enquiry_offer_letters ALTER COLUMN full_payment_discount DROP NOT NULL;
ALTER TABLE enquiry_offer_letters DROP CONSTRAINT ck_enquiry_offer_letters_amounts;
ALTER TABLE enquiry_offer_letters ADD CONSTRAINT ck_enquiry_offer_letters_amounts CHECK (
  tuition_fee > 0
  AND CASE letter_type
        WHEN 'conditional' THEN deposit_amount IS NOT NULL AND full_payment_discount IS NOT NULL
        ELSE deposit_amount IS NULL AND full_payment_discount IS NULL
      END
  AND (deposit_amount IS NULL OR (deposit_amount >= 0 AND deposit_amount <= tuition_fee))
  AND (full_payment_discount IS NULL OR (full_payment_discount >= 0 AND full_payment_discount < tuition_fee)));
