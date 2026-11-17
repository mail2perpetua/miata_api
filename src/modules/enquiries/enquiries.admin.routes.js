import { Router } from 'express';
import { validate } from '../../middleware/validate.js';
import * as ctrl from './enquiries.controller.js';
import * as s from './enquiries.schemas.js';
import { offerLetterSchema, offerPdfQuery } from './offerLetter.schemas.js';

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

// Conditional offer letter: details + draft, generate (save), PDF preview / download, e-mail to the enquirer.
router.get('/enquiries/:enquiryId/offer-letter', validate({ params: s.enquiryIdParams }), ctrl.getOfferLetter);
router.put('/enquiries/:enquiryId/offer-letter', validate({ params: s.enquiryIdParams, body: offerLetterSchema }), ctrl.saveOfferLetter);
router.get('/enquiries/:enquiryId/offer-letter/pdf', validate({ params: s.enquiryIdParams, query: offerPdfQuery }), ctrl.offerLetterPdf);
router.post('/enquiries/:enquiryId/offer-letter/send', validate({ params: s.enquiryIdParams }), ctrl.sendOfferLetter);

export default router;
