import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import * as ctrl from './enquiries.controller.js';
import * as s from './enquiries.schemas.js';
import { OFFER_LETTER_SCHEMAS, offerLetterParams, offerPdfQuery } from './offerLetter.schemas.js';

const router = Router();

router.get('/enquiries', validate({ query: s.listEnquiriesQuery }), ctrl.list);
router.get('/enquiries/counts', ctrl.counts);
router.post('/enquiries', validate({ body: s.enquirySchema }), ctrl.create);
router.get('/enquiries/:enquiryId', validate({ params: s.enquiryIdParams }), ctrl.get);
router.patch('/enquiries/:enquiryId', validate({ params: s.enquiryIdParams, body: s.updateEnquirySchema }), ctrl.update);
// Edit the enquirer's details (same fields as the form) / delete the enquiry with its notes and offer letter.
router.put('/enquiries/:enquiryId', validate({ params: s.enquiryIdParams, body: s.enquirySchema }), ctrl.updateDetails);
router.delete('/enquiries/:enquiryId', validate({ params: s.enquiryIdParams }), ctrl.remove);
router.post('/enquiries/:enquiryId/notes', validate({ params: s.enquiryIdParams, body: s.noteSchema }), ctrl.addNote);
router.post('/enquiries/:enquiryId/notify', validate({ params: s.enquiryIdParams }), ctrl.retryNotification);

// Offer letters, :type conditional or unconditional: details + draft, generate (save), PDF preview / download, e-mail
// to the enquirer. The details a letter is saved with depend on its type (only the conditional one has payment terms).
const offerLetterBody = (req, res, next) =>
  validate({
    params: offerLetterParams,
    body: Object.hasOwn(OFFER_LETTER_SCHEMAS, req.params.type) ? OFFER_LETTER_SCHEMAS[req.params.type] : undefined,
  })(req, res, next);
router.get('/enquiries/:enquiryId/offer-letters/:type', validate({ params: offerLetterParams }), ctrl.getOfferLetter);
router.put('/enquiries/:enquiryId/offer-letters/:type', offerLetterBody, ctrl.saveOfferLetter);
router.get(
  '/enquiries/:enquiryId/offer-letters/:type/pdf',
  validate({ params: offerLetterParams, query: offerPdfQuery }),
  ctrl.offerLetterPdf,
);
router.post('/enquiries/:enquiryId/offer-letters/:type/send', validate({ params: offerLetterParams }), ctrl.sendOfferLetter);

export default router;
