import { clientIp, created, send, sendPage } from '../../utils/http.js';
import { sendStoredFile } from '../../services/storage.service.js';
import * as service from './applications.service.js';

// ─── Public (website Apply Now form) ────────────────────────────────────

export async function submit(req, res) {
  const { application } = await service.submitApplication(req.valid.body, req.files, clientIp(req));
  created(res, {
    id: application.id,
    referenceNumber: application.reference_number,
    message: 'Thank you! Your application has been received. Our admissions team will contact you within 24 hours.',
  });
}

// ─── Admin ──────────────────────────────────────────────────────────────

export async function list(req, res) {
  sendPage(res, await service.listApplications(req.valid.query), req.valid.query);
}

export async function counts(_req, res) {
  send(res, await service.applicationCounts());
}

export async function get(req, res) {
  send(res, await service.getApplication(req.valid.params.applicationId));
}

/** A document: inline (to view in the browser) or as a download with ?download=1. */
export async function document(req, res) {
  const { applicationId, documentId } = req.valid.params;
  await sendStoredFile(res, await service.documentFile(applicationId, documentId), { inline: !req.valid.query.download });
}

export async function update(req, res) {
  send(res, await service.updateApplication(req.valid.params.applicationId, req.valid.body, req.user));
}

export async function approve(req, res) {
  send(res, await service.approveApplication(req.valid.params.applicationId, req.valid.body, req.user));
}

export async function reject(req, res) {
  send(res, await service.rejectApplication(req.valid.params.applicationId, req.valid.body, req.user));
}

export async function remove(req, res) {
  send(res, await service.deleteApplication(req.valid.params.applicationId, req.user));
}
