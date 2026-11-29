import { created, send, sendPage } from '../../utils/http.js';
import { sendStoredFile } from '../../services/storage.service.js';
import * as service from './materials.service.js';

// ─── Managers (professors and admins; the service applies the professor's scope) ──

export async function list(req, res) {
  sendPage(res, await service.listMaterials(req.user, req.valid.query), req.valid.query);
}

export async function get(req, res) {
  send(res, await service.getMaterial(req.user, req.valid.params.materialId));
}

export async function create(req, res) {
  created(res, await service.createMaterial(req.user, req.valid.body, req.file));
}

export async function update(req, res) {
  send(res, await service.updateMaterial(req.user, req.valid.params.materialId, req.valid.body, req.file));
}

export async function publish(req, res) {
  send(res, await service.setPublished(req.user, req.valid.params.materialId, req.valid.body.isPublished));
}

export async function remove(req, res) {
  await service.deleteMaterial(req.user, req.valid.params.materialId);
  send(res, { deleted: true });
}

export async function download(req, res) {
  await sendStoredFile(res, await service.materialFile(req.user, req.valid.params.materialId));
}

// ─── Students ───────────────────────────────────────────────────────────

export async function studentList(req, res) {
  send(res, await service.studentMaterials(req.user.id, req.valid.query));
}

export async function studentDownload(req, res) {
  await sendStoredFile(res, await service.studentMaterialFile(req.user.id, req.valid.params.materialId));
}
