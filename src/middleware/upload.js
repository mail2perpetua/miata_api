import crypto from 'node:crypto';
import path from 'node:path';
import multer from 'multer';
import { env } from '../config/env.js';
import { AppError, badRequest } from '../utils/AppError.js';
import { allowedExtensions, extensionOf, hasValidSignature, isAllowedDeclaredType, mimeFor } from '../utils/fileTypes.js';
import { discardUnpersistedUpload, STORAGE_DIRS } from '../services/storage.service.js';

const UPLOAD_KINDS = {
  video: { category: 'video', maxBytes: () => env.uploads.maxVideoBytes },
  attachment: { category: 'document', maxBytes: () => env.uploads.maxDocumentBytes },
  submission: { category: 'document', maxBytes: () => env.uploads.maxDocumentBytes },
  // Course material (slides, handouts, readings, images): the document types plus WebP/GIF, with their own, larger limit.
  material: { category: 'material', maxBytes: () => env.uploads.maxMaterialBytes },
  payment_proof: { category: 'proof', maxBytes: () => env.uploads.maxDocumentBytes },
  // Public Apply Now form: at most 10 MB per document (lower if MAX_DOCUMENT_SIZE_MB is lower).
  application_document: { category: 'application', maxBytes: () => Math.min(env.uploads.maxDocumentBytes, 10 * 1024 * 1024) },
};

// Control characters, quotes and slashes are replaced in stored display names.
// eslint-disable-next-line no-control-regex
const UNSAFE_FILENAME_CHARS = /[\u0000-\u001f\u007f"\\/]/g;
const REPLACEMENT_CHAR = '�';

/** Busboy decodes multipart filenames as latin1; recover UTF-8 names and strip anything path-like. */
function safeOriginalName(name) {
  const utf8 = Buffer.from(name, 'latin1').toString('utf8');
  const decoded = utf8.includes(REPLACEMENT_CHAR) ? name : utf8;
  return path.basename(decoded).replace(UNSAFE_FILENAME_CHARS, '_').slice(0, 200) || 'file';
}

/**
 * Accept exactly one file in `field`, written to UPLOAD_DIR/<kind dir>/<uuid>.<ext>.
 * Checks extension + declared MIME before writing and magic bytes after writing.
 */
export function uploadSingle(field, kind, { required = true } = {}) {
  const { category, maxBytes } = UPLOAD_KINDS[kind];
  const subdir = STORAGE_DIRS[kind];
  const multerUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, path.join(env.uploads.dir, subdir)),
      filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}.${extensionOf(file.originalname)}`),
    }),
    limits: { fileSize: maxBytes(), files: 1, fields: 30, fieldSize: 64 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (isAllowedDeclaredType(category, file.originalname, file.mimetype)) return cb(null, true);
      cb(new AppError(415, 'UNSUPPORTED_FILE_TYPE', `Allowed file types: ${allowedExtensions(category).join(', ')}`));
    },
  }).single(field);

  return (req, res, next) => {
    multerUpload(req, res, async (err) => {
      try {
        if (err) {
          await discardUnpersistedUpload(req.file);
          if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
              return next(new AppError(413, 'FILE_TOO_LARGE', `File must be ${Math.round(maxBytes() / 1048576)} MB or smaller`));
            }
            return next(badRequest(err.code === 'LIMIT_UNEXPECTED_FILE' ? `Upload the file in the "${field}" field` : err.message));
          }
          return next(err);
        }
        if (!req.file) {
          return required ? next(badRequest('A file is required', { [field]: 'Please choose a file' })) : next();
        }
        if (!(await hasValidSignature(category, req.file.originalname, req.file.path))) {
          await discardUnpersistedUpload(req.file);
          return next(new AppError(415, 'UNSUPPORTED_FILE_TYPE', 'The file content does not match its file type'));
        }
        req.file.storageKey = `${subdir}/${req.file.filename}`;
        req.file.safeName = safeOriginalName(req.file.originalname);
        req.file.canonicalMime = mimeFor(category, req.file.originalname);
        next();
      } catch (e) {
        await discardUnpersistedUpload(req.file);
        next(e);
      }
    });
  };
}

const uploadedFiles = (req) => Object.values(req.files ?? {}).flat();

/**
 * Accept several named file fields at once: `fields` = [{ name, maxCount }]. Files go to UPLOAD_DIR/<kind dir>/<uuid>.<ext>
 * with the same checks as uploadSingle (extension + declared MIME before writing, magic bytes after), and the whole
 * request is refused when the files together exceed `maxTotalBytes`. req.files = { field: [file, …] }. Required fields
 * are checked by the caller, after the text fields have been validated.
 */
export function uploadFields(fields, kind, { maxTotalBytes } = {}) {
  const { category, maxBytes } = UPLOAD_KINDS[kind];
  const subdir = STORAGE_DIRS[kind];
  const multerUpload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, cb) => cb(null, path.join(env.uploads.dir, subdir)),
      filename: (_req, file, cb) => cb(null, `${crypto.randomUUID()}.${extensionOf(file.originalname)}`),
    }),
    limits: { fileSize: maxBytes(), files: fields.reduce((n, f) => n + f.maxCount, 0), fields: 40, fieldSize: 64 * 1024 },
    fileFilter: (_req, file, cb) => {
      if (isAllowedDeclaredType(category, file.originalname, file.mimetype)) return cb(null, true);
      cb(
        new AppError(
          415,
          'UNSUPPORTED_FILE_TYPE',
          `"${safeOriginalName(file.originalname)}": allowed file types are ${allowedExtensions(category).join(', ')}`,
        ),
      );
    },
  }).fields(fields);
  const discardAll = (req) => Promise.all(uploadedFiles(req).map((f) => discardUnpersistedUpload(f)));

  return (req, res, next) => {
    multerUpload(req, res, async (err) => {
      try {
        if (err) {
          await discardAll(req);
          if (err instanceof multer.MulterError) {
            if (err.code === 'LIMIT_FILE_SIZE') {
              return next(new AppError(413, 'FILE_TOO_LARGE', `Each file must be ${Math.round(maxBytes() / 1048576)} MB or smaller`));
            }
            if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
              const field = fields.find((f) => f.name === err.field);
              return next(
                badRequest(field ? `Upload at most ${field.maxCount} file(s) for this document` : 'Unexpected file field', {
                  ...(err.field ? { [err.field]: field ? `At most ${field.maxCount} file(s)` : 'Not expected' } : {}),
                }),
              );
            }
            return next(badRequest(err.message));
          }
          return next(err);
        }
        const files = uploadedFiles(req);
        if (maxTotalBytes && files.reduce((n, f) => n + f.size, 0) > maxTotalBytes) {
          await discardAll(req);
          return next(
            new AppError(413, 'FILE_TOO_LARGE', `All documents together must be ${Math.round(maxTotalBytes / 1048576)} MB or smaller`),
          );
        }
        for (const file of files) {
          if (!(await hasValidSignature(category, file.originalname, file.path))) {
            await discardAll(req);
            return next(
              new AppError(
                415,
                'UNSUPPORTED_FILE_TYPE',
                `"${safeOriginalName(file.originalname)}": the file content does not match its file type`,
              ),
            );
          }
          file.storageKey = `${subdir}/${file.filename}`;
          file.safeName = safeOriginalName(file.originalname);
          file.canonicalMime = mimeFor(category, file.originalname);
        }
        next();
      } catch (e) {
        await discardAll(req);
        next(e);
      }
    });
  };
}
