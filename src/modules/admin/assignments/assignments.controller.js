import { created, send, sendPage } from '../../../utils/http.js';
import { sendStoredFile } from '../../../services/storage.service.js';
import * as authoring from '../../professor/professor.service.js';
import * as service from './assignments.service.js';

export async function list(req, res) {
  sendPage(res, await service.listAssignments(req.valid.query), req.valid.query);
}

export async function get(req, res) {
  send(res, await service.getAssignment(req.valid.params.assignmentId));
}

export async function attachment(req, res) {
  await sendStoredFile(res, await service.getAttachment(req.valid.params.assignmentId));
}

// Authoring and review share the professors' service; for an admin it applies no teaching scope.

export async function create(req, res) {
  created(res, await authoring.createAssignment(req.user, req.valid.body, req.file));
}

export async function update(req, res) {
  send(res, await authoring.updateAssignment(req.user, req.valid.params.assignmentId, req.valid.body, req.file));
}

export async function remove(req, res) {
  await authoring.deleteAssignment(req.user, req.valid.params.assignmentId);
  send(res, { deleted: true });
}

export async function startReview(req, res) {
  send(res, await authoring.startReview(req.user, req.valid.params.submissionId));
}

export async function comment(req, res) {
  created(res, await authoring.addComment(req.user, req.valid.params.submissionId, req.valid.body.body));
}

export async function review(req, res) {
  send(res, await authoring.review(req.user, req.valid.params.submissionId, req.valid.body));
}

export async function listSubmissions(req, res) {
  sendPage(res, await service.listSubmissions(req.valid.query), req.valid.query);
}

export async function getSubmission(req, res) {
  send(res, await service.getSubmission(req.valid.params.submissionId));
}

export async function submissionFile(req, res) {
  await sendStoredFile(res, await service.getSubmissionFile(req.valid.params.submissionId));
}
