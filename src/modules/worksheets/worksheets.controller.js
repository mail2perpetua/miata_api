import { created, send, sendPage } from '../../utils/http.js';
import { sendStoredFile } from '../../services/storage.service.js';
import * as service from './worksheets.service.js';

// ─── Managers (professors and admins; the service applies the professor's scope) ──

export async function list(req, res) {
  sendPage(res, await service.listWorksheets(req.user, req.valid.query), req.valid.query);
}

export async function get(req, res) {
  send(res, await service.getWorksheet(req.user, req.valid.params.worksheetId));
}

export async function create(req, res) {
  created(res, await service.createWorksheet(req.user, req.valid.body, req.file));
}

export async function update(req, res) {
  send(res, await service.updateWorksheet(req.user, req.valid.params.worksheetId, req.valid.body, req.file));
}

export async function remove(req, res) {
  await service.deleteWorksheet(req.user, req.valid.params.worksheetId);
  send(res, { deleted: true });
}

export async function template(req, res) {
  await sendStoredFile(res, await service.worksheetTemplate(req.user, req.valid.params.worksheetId));
}

export async function roster(req, res) {
  send(res, await service.worksheetStudents(req.user, req.valid.params.worksheetId));
}

export async function courseOptions(req, res) {
  send(res, await service.courseOptions(req.user));
}

export async function moduleOptions(req, res) {
  send(res, await service.moduleOptions(req.user, req.valid.params.courseId, req.valid.query.batchId ?? null));
}

export async function studentOptions(req, res) {
  send(res, await service.studentOptions(req.user, req.valid.query.courseId, req.valid.query.batchId));
}

export async function submissions(req, res) {
  sendPage(res, await service.listSubmissions(req.user, req.valid.query), req.valid.query);
}

export async function submission(req, res) {
  send(res, await service.getSubmission(req.user, req.valid.params.submissionId));
}

export async function submissionFile(req, res) {
  await sendStoredFile(res, await service.getSubmissionFile(req.user, req.valid.params.submissionId));
}

export async function startReview(req, res) {
  send(res, await service.startReview(req.user, req.valid.params.submissionId));
}

export async function annotate(req, res) {
  const { submissionId, entryId } = req.valid.params;
  send(res, await service.annotateEntry(req.user, submissionId, entryId, req.valid.body));
}

export async function review(req, res) {
  send(res, await service.review(req.user, req.valid.params.submissionId, req.valid.body));
}

// ─── Students (own logbooks only) ───────────────────────────────────────

export async function studentList(req, res) {
  send(res, await service.studentWorksheets(req.user.id, req.valid.query));
}

export async function studentGet(req, res) {
  send(res, await service.studentWorksheet(req.user, req.valid.params.worksheetId));
}

export async function studentTemplate(req, res) {
  await sendStoredFile(res, await service.studentTemplate(req.user.id, req.valid.params.worksheetId));
}

export async function saveDetails(req, res) {
  send(res, await service.saveDetails(req.user, req.valid.params.worksheetId, req.valid.body));
}

export async function addEntry(req, res) {
  created(res, await service.addEntry(req.user, req.valid.params.worksheetId, req.valid.body));
}

export async function updateEntry(req, res) {
  const { worksheetId, entryId } = req.valid.params;
  send(res, await service.updateEntry(req.user, worksheetId, entryId, req.valid.body));
}

export async function deleteEntry(req, res) {
  const { worksheetId, entryId } = req.valid.params;
  send(res, await service.deleteEntry(req.user, worksheetId, entryId));
}

export async function uploadFile(req, res) {
  send(res, await service.uploadFile(req.user, req.valid.params.worksheetId, req.file));
}

export async function removeFile(req, res) {
  send(res, await service.removeFile(req.user, req.valid.params.worksheetId));
}

export async function downloadFile(req, res) {
  await sendStoredFile(res, await service.studentFile(req.user.id, req.valid.params.worksheetId));
}

export async function submit(req, res) {
  send(res, await service.submit(req.user, req.valid.params.worksheetId, req.valid.body));
}
