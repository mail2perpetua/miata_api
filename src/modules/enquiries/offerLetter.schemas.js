import { z } from 'zod';
import { isoDate, money, optionalId, optionalText, requiredText } from '../../validators/common.js';

export const OFFER_STATUSES = ['pending', 'generated', 'sent'];

/** A real calendar date ('2026-02-30' is rejected). */
const calendarDate = (label) =>
  isoDate.refine((v) => {
    const d = new Date(`${v}T00:00:00Z`);
    return !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v);
  }, `${label} is not a valid date`);

const amount = (label) => z.preprocess((v) => (v === '' || v === null || v === undefined ? 0 : v), money(label));

/** The details printed on the letter. Address: one line per row, at most 6 rows. */
export const offerLetterSchema = z
  .object({
    studentName: requiredText(160, 'Student name'),
    address: optionalText(400).refine((v) => !v || v.split(/\r?\n/).filter((l) => l.trim()).length <= 6, {
      message: 'Use at most 6 address lines',
    }),
    country: optionalText(80),
    courseId: optionalId,
    courseTitle: requiredText(200, 'Course title'),
    studyMode: optionalText(100),
    startDate: calendarDate('Start date'),
    endDate: calendarDate('End date'),
    currency: z
      .string({ error: 'Currency is required' })
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/, 'Use a 3-letter currency code, e.g. AUD'),
    tuitionFee: amount('Tuition fee'),
    depositAmount: amount('Initial deposit'),
    fullPaymentDiscount: amount('Full-payment discount'),
  })
  .superRefine((v, ctx) => {
    const issue = (path, message) => ctx.addIssue({ code: 'custom', path: [path], message });
    if (v.endDate <= v.startDate) issue('endDate', 'The end date must be after the start date');
    if (v.tuitionFee <= 0) issue('tuitionFee', 'Enter the tuition fee');
    if (v.depositAmount <= 0) issue('depositAmount', 'Enter the initial deposit');
    else if (v.depositAmount > v.tuitionFee) issue('depositAmount', 'The deposit cannot be more than the tuition fee');
    if (v.fullPaymentDiscount >= v.tuitionFee && v.tuitionFee > 0) {
      issue('fullPaymentDiscount', 'The discount must be less than the tuition fee');
    }
  });

export const offerPdfQuery = z.object({
  download: z
    .enum(['1', 'true', '0', 'false'])
    .optional()
    .transform((v) => v === '1' || v === 'true'),
});
