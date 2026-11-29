import { clientIp, created, send, sendPage } from '../../utils/http.js';
import * as service from './enquiries.service.js';
import * as offers from './offerLetter.service.js';

// ─── Public (website contact form) ──────────────────────────────────────

export async function submit(req, res) {
  const { enquiry } = await service.submitWebsiteEnquiry(req.valid.body, clientIp(req));
  created(res, { id: enquiry.id, message: 'Thank you! Your enquiry has been received. Our team will contact you soon.' });
}

// ─── Admin ──────────────────────────────────────────────────────────────

export async function list(req, res) {
  sendPage(res, await service.listEnquiries(req.valid.query), req.valid.query);
}

export async function counts(_req, res) {
  send(res, await service.enquiryStatusCounts());
}

export async function get(req, res) {
  send(res, await service.getEnquiry(req.valid.params.enquiryId));
}

export async function create(req, res) {
  created(res, await service.createManualEnquiry(req.valid.body, req.user));
}

export async function update(req, res) {
  send(res, await service.updateEnquiry(req.valid.params.enquiryId, req.valid.body, req.user));
}

export async function updateDetails(req, res) {
  send(res, await service.updateEnquiryDetails(req.valid.params.enquiryId, req.valid.body, req.user));
}

export async function remove(req, res) {
  send(res, await service.deleteEnquiry(req.valid.params.enquiryId, req.user));
}

export async function addNote(req, res) {
  created(res, await service.addNote(req.valid.params.enquiryId, req.valid.body.note, req.user));
}

export async function retryNotification(req, res) {
  send(res, await service.retryNotification(req.valid.params.enquiryId));
}

// ─── Offer letters (conditional / unconditional) ────────────────────────

export async function getOfferLetter(req, res) {
  const { enquiryId, type } = req.valid.params;
  send(res, await offers.getOfferLetter(enquiryId, type));
}

export async function saveOfferLetter(req, res) {
  const { enquiryId, type } = req.valid.params;
  send(res, await offers.saveOfferLetter(enquiryId, type, req.valid.body, req.user));
}

/** The letter as a PDF: inline for the preview, or as a download with ?download=1. */
export async function offerLetterPdf(req, res) {
  const { enquiryId, type } = req.valid.params;
  const { pdf, fileName } = await offers.offerLetterPdf(enquiryId, type);
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${req.valid.query.download ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );
  res.setHeader('Content-Length', pdf.length);
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(pdf);
}

export async function sendOfferLetter(req, res) {
  const { enquiryId, type } = req.valid.params;
  send(res, await offers.sendOfferLetter(enquiryId, type, req.user));
}
