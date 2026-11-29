import { created, send } from '../../utils/http.js';
import { notFound } from '../../utils/AppError.js';
import { pool } from '../../config/db.js';
import * as service from './results.service.js';

export async function roster(req, res) {
  send(res, await service.moduleRoster(req.user, req.valid.params.moduleId, req.valid.query));
}

export async function get(req, res) {
  send(res, await service.studentResult(req.user, req.valid.params.moduleId, req.valid.params.studentId));
}

export async function record(req, res) {
  send(res, await service.recordResult(req.user, req.valid.params.moduleId, req.valid.params.studentId, req.valid.body));
}

export async function resit(req, res) {
  created(res, await service.recordResit(req.user, req.valid.params.moduleId, req.valid.params.studentId, req.valid.body));
}

export async function ownResults(req, res) {
  send(res, await service.studentResults(req.user.id, req.valid.query.courseId ?? null));
}

export async function adminStudentResults(req, res) {
  const { rowCount } = await pool.query(`SELECT 1 FROM users WHERE id = $1 AND role = 'student'`, [req.valid.params.studentId]);
  if (!rowCount) throw notFound('Student');
  send(res, await service.studentResults(req.valid.params.studentId, req.valid.query.courseId ?? null));
}
