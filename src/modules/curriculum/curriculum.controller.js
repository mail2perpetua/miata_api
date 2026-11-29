import { created, send } from '../../utils/http.js';
import * as service from './curriculum.service.js';

export async function addModule(req, res) {
  created(res, await service.addModule(req.user, req.valid.params.courseId, req.valid.body));
}

export async function updateModule(req, res) {
  send(res, await service.updateModule(req.user, req.valid.params.moduleId, req.valid.body));
}

export async function deleteModule(req, res) {
  await service.deleteModule(req.user, req.valid.params.moduleId);
  send(res, { deleted: true });
}

export async function addTopic(req, res) {
  created(res, await service.addTopic(req.user, req.valid.params.moduleId, req.valid.body));
}

export async function updateTopic(req, res) {
  send(res, await service.updateTopic(req.user, req.valid.params.lessonId, req.valid.body));
}

export async function deleteTopic(req, res) {
  await service.deleteTopic(req.user, req.valid.params.lessonId);
  send(res, { deleted: true });
}

export async function adminSetModuleStatus(req, res) {
  send(res, await service.setModuleStatus(req.user, req.valid.params.moduleId, req.valid.body.status));
}

export async function setSessionLinks(req, res) {
  send(res, await service.setSessionLinks(req.user, req.valid.params.lessonId, req.valid.body));
}
