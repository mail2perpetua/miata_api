import { send } from '../../utils/http.js';
import { notFound } from '../../utils/AppError.js';
import * as service from './documents.service.js';
import { studentInfo } from './documents.repository.js';

/** Send generated PDF bytes: a download, or shown in the browser with ?inline=true. Never cached. */
function sendPdf(req, res, { pdf, fileName }) {
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader(
    'Content-Disposition',
    `${req.valid.query?.inline ? 'inline' : 'attachment'}; filename*=UTF-8''${encodeURIComponent(fileName)}`,
  );
  res.setHeader('Content-Length', pdf.length);
  res.setHeader('Cache-Control', 'private, no-store');
  res.end(pdf);
}

// ─── Students (their own) ───────────────────────────────────────────────

export async function summary(req, res) {
  send(res, await service.documentsSummary(req.user.id));
}

export async function ownCertificate(req, res) {
  sendPdf(req, res, await service.certificate(req.user.id, req.valid.params.courseId, req.user));
}

export async function ownTranscript(req, res) {
  sendPdf(req, res, await service.transcript(req.user.id, req.valid.query.courseId ?? null));
}

export async function ownLogbook(req, res) {
  const { courseId = null, worksheetId = null } = req.valid.query;
  sendPdf(req, res, await service.logbook(req.user.id, { courseId, worksheetId }));
}

// ─── Admins (any student) ───────────────────────────────────────────────

export async function studentSummary(req, res) {
  if (!(await studentInfo(req.valid.params.studentId))) throw notFound('Student');
  send(res, await service.documentsSummary(req.valid.params.studentId));
}

export async function studentCertificate(req, res) {
  sendPdf(req, res, await service.certificate(req.valid.params.studentId, req.valid.params.courseId, req.user));
}

export async function certificateDetails(req, res) {
  send(res, await service.certificateDetails(req.valid.params.studentId, req.valid.params.courseId));
}

export async function updateCertificateDetails(req, res) {
  const { studentId, courseId } = req.valid.params;
  send(res, await service.updateCertificateDetails(studentId, courseId, req.valid.body, req.user));
}

export async function transcriptDetails(req, res) {
  send(res, await service.transcriptDetails(req.valid.params.studentId));
}

export async function updateTranscriptDetails(req, res) {
  send(res, await service.updateTranscriptDetails(req.valid.params.studentId, req.valid.body, req.user));
}

export async function studentTranscript(req, res) {
  sendPdf(req, res, await service.transcript(req.valid.params.studentId, req.valid.query.courseId ?? null));
}

export async function studentLogbook(req, res) {
  const { courseId = null, worksheetId = null } = req.valid.query;
  sendPdf(req, res, await service.logbook(req.valid.params.studentId, { courseId, worksheetId }));
}

// ─── Reviewers (professors in scope, admins) ────────────────────────────

export async function reviewerLogbook(req, res) {
  sendPdf(req, res, await service.reviewerLogbook(req.user, req.valid.params.submissionId));
}
