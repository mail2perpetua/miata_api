// Lists every uploaded file the database knows about that the API cannot send: missing from UPLOAD_DIR, or there but not
// readable by this account (run it as the account that runs the API). Those videos will not play, and those materials
// and documents will not download. Read-only. Typical cause: the database was copied to a server (SQL script or dump)
// without the uploads folder, which git never carries (it is in .gitignore), or the folder was copied as another user.
//
//   npm run check:uploads
import fs from 'node:fs/promises';
import { env } from '../src/config/env.js';
import { pool } from '../src/config/db.js';
import { resolveStoragePath } from '../src/services/storage.service.js';

/** null when the file can be sent; otherwise why not. */
async function problemWith(file) {
  try {
    if (!(await fs.stat(file)).isFile()) return 'MISSING ';
    await fs.access(file, fs.constants.R_OK);
    return null;
  } catch (err) {
    return err.code === 'EACCES' || err.code === 'EPERM' ? 'NO READ ' : 'MISSING ';
  }
}

try {
  const { rows } = await pool.query(`
    SELECT f.id, f.kind, f.storage_key, f.original_name, f.size_bytes, v.title AS video_title
      FROM files f LEFT JOIN videos v ON v.file_id = f.id
     ORDER BY f.kind, f.id`);
  const bad = [];
  for (const row of rows) {
    const problem = await problemWith(resolveStoragePath(row.storage_key));
    if (problem) bad.push({ ...row, problem });
  }

  console.log(`Database: ${env.db.database}   UPLOAD_DIR: ${env.uploads.dir}`);
  console.log(`${rows.length} file(s) recorded, ${rows.length - bad.length} OK, ${bad.length} cannot be sent.`);
  for (const f of bad) {
    const what = f.video_title ? `video "${f.video_title}"` : `${f.kind} "${f.original_name}"`;
    console.log(`  ${f.problem} ${f.storage_key}  (${what}, ${(f.size_bytes / 1048576).toFixed(1)} MB)`);
  }
  if (bad.some((f) => f.problem.startsWith('MISSING'))) {
    console.log('\nMISSING: copy these files into UPLOAD_DIR at the paths shown (from the machine they were uploaded on, or');
    console.log('from database/seed/uploads for the seed data), or upload them again in the portal.');
  }
  if (bad.some((f) => f.problem.startsWith('NO READ'))) {
    console.log('\nNO READ: give the account that runs the API read access, e.g. sudo chown -R <api user> <UPLOAD_DIR>.');
  }
  process.exitCode = bad.length ? 1 : 0;
} finally {
  await pool.end();
}
