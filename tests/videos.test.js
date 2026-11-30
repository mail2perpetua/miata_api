import fs from 'node:fs/promises';
import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../src/config/db.js';
import { resolveStoragePath } from '../src/services/storage.service.js';
import { api, closeDatabase, createCourse, createModule, enrol, mp4Bytes, resetDatabase, uploadVideo, userWithToken } from './helpers.js';

let admin, student, outsider, course, video, draft;

/** The `miata_media` cookie (name=value) a video detail or preview response set, as a browser would send it back. */
const mediaCookie = (res) => res.headers['set-cookie'].find((c) => c.startsWith('miata_media=')).split(';')[0];

before(async () => {
  await resetDatabase();
  admin = await userWithToken('admin');
  student = await userWithToken('student');
  outsider = await userWithToken('student');
  course = await createCourse(admin.auth);
  const mod = await createModule(admin.auth, course.id, 'Physics');
  await enrol(admin.auth, course.id, [student.user.id]);
  video = await uploadVideo(admin.auth, { courseId: course.id, moduleId: mod.id, seconds: 95 });
  draft = await uploadVideo(admin.auth, { courseId: course.id, published: false, title: 'Draft' });
});
after(closeDatabase);

describe('video upload', () => {
  it('stores metadata in PostgreSQL and takes the duration from the MP4 itself', async () => {
    assert.equal(video.durationSeconds, 95, 'the browser-reported value (1) is overridden by the file');
    assert.equal(video.mimeType, 'video/mp4');
    assert.equal(video.storageKey, undefined, 'storage paths are never exposed');
  });

  it('rejects non-video files and mismatched content', async () => {
    const fake = await api()
      .post('/api/admin/videos')
      .set(admin.auth)
      .field('courseId', String(course.id))
      .field('title', 'Fake')
      .field('durationSeconds', '10')
      .attach('video', Buffer.from('not a video at all'), { filename: 'lecture.mp4', contentType: 'video/mp4' });
    assert.equal(fake.status, 415);

    const pdf = await api()
      .post('/api/admin/videos')
      .set(admin.auth)
      .field('courseId', String(course.id))
      .field('title', 'Pdf')
      .field('durationSeconds', '10')
      .attach('video', Buffer.from('%PDF-1.4'), { filename: 'notes.pdf', contentType: 'application/pdf' });
    assert.equal(pdf.status, 415);
  });

  it('validates that the module belongs to the course', async () => {
    const other = await createCourse(admin.auth);
    const foreign = await createModule(admin.auth, other.id, 'Elsewhere');
    const res = await api()
      .post('/api/admin/videos')
      .set(admin.auth)
      .field('courseId', String(course.id))
      .field('moduleId', String(foreign.id))
      .field('title', 'Wrong module')
      .field('durationSeconds', '10')
      .attach('video', mp4Bytes(10), { filename: 'x.mp4', contentType: 'video/mp4' });
    assert.equal(res.status, 422);
    assert.ok(res.body.error.details.moduleId);
  });
});

describe('video access', () => {
  it('hides unpublished videos and other courses from students', async () => {
    assert.equal((await api().get(`/api/student/videos/${draft.id}`).set(student.auth)).status, 404);
    assert.equal((await api().get(`/api/student/videos/${video.id}`).set(outsider.auth)).status, 404);
    const list = await api().get('/api/student/videos').set(student.auth);
    assert.deepEqual(
      list.body.data.map((v) => v.id),
      [video.id],
    );
  });

  it('streams through a signed URL with HTTP range support', async () => {
    const detail = await api().get(`/api/student/videos/${video.id}`).set(student.auth);
    assert.equal(detail.status, 200);
    const { url } = detail.body.data.stream;
    const res = await api().get(url).set('Cookie', mediaCookie(detail)).set('Range', 'bytes=0-99');
    assert.equal(res.status, 206);
    assert.equal(res.headers['content-type'], 'video/mp4');
    assert.equal(res.headers['content-length'], '100');
    assert.equal(res.headers['cross-origin-resource-policy'], 'same-site');
  });

  it('plays a signed URL only in the browser it was issued to, and never as a page of its own', async () => {
    const detail = await api().get(`/api/student/videos/${video.id}`).set(student.auth);
    const { url } = detail.body.data.stream;
    const setCookie = detail.headers['set-cookie'].find((c) => c.startsWith('miata_media='));
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /Path=\/api\/media/);

    // Copied into another browser (no cookie), or played with someone else's media cookie.
    const copied = await api().get(url);
    assert.equal(copied.status, 401);
    assert.equal(copied.body.error.code, 'MEDIA_SESSION_REQUIRED');
    const preview = await api().get(`/api/admin/videos/${video.id}/access`).set(admin.auth);
    assert.equal((await api().get(url).set('Cookie', mediaCookie(preview))).status, 403);

    // Pasted into the address bar of the same browser.
    const opened = await api().get(url).set('Cookie', mediaCookie(detail)).set('Sec-Fetch-Mode', 'navigate');
    assert.equal(opened.status, 403);
    // The page's own <video> request.
    assert.equal((await api().get(url).set('Cookie', mediaCookie(detail)).set('Sec-Fetch-Mode', 'no-cors')).status, 200);

    // The admin's preview URL plays with the admin's cookie.
    assert.equal((await api().get(preview.body.data.url).set('Cookie', mediaCookie(preview))).status, 200);
  });

  it('clears the media cookie on logout', async () => {
    const res = await api().post('/api/auth/logout').set('X-Requested-With', 'XMLHttpRequest');
    const cleared = res.headers['set-cookie'].find((c) => c.startsWith('miata_media='));
    assert.match(cleared, /Path=\/api\/media/);
    assert.match(cleared, /Expires=Thu, 01 Jan 1970/);
  });

  it('rejects missing, forged or mismatched media tokens', async () => {
    const detail = await api().get(`/api/student/videos/${video.id}`).set(student.auth);
    const token = new URL(detail.body.data.stream.url, 'http://x').searchParams.get('token');
    assert.equal((await api().get(`/api/media/videos/${video.id}/stream`)).status, 422);
    assert.equal((await api().get(`/api/media/videos/${video.id}/stream?token=${token.slice(0, -3)}xyz`)).status, 401);
    assert.equal((await api().get(`/api/media/videos/${draft.id}/stream?token=${token}`)).status, 403);
  });

  it('stops streaming when the video is unpublished', async () => {
    const detail = await api().get(`/api/student/videos/${video.id}`).set(student.auth);
    await api().patch(`/api/admin/videos/${video.id}/publish`).set(admin.auth).send({ isPublished: false }).expect(200);
    assert.equal((await api().get(detail.body.data.stream.url).set('Cookie', mediaCookie(detail))).status, 404);
    await api().patch(`/api/admin/videos/${video.id}/publish`).set(admin.auth).send({ isPublished: true }).expect(200);
  });

  it('reports a video whose file is missing from the upload folder as FILE_MISSING, not a server error', async () => {
    const lost = await uploadVideo(admin.auth, { courseId: course.id, title: 'Lost file' });
    const { rows } = await pool.query('SELECT f.storage_key FROM videos v JOIN files f ON f.id = v.file_id WHERE v.id = $1', [lost.id]);
    await fs.rm(resolveStoragePath(rows[0].storage_key));
    const preview = await api().get(`/api/admin/videos/${lost.id}/access`).set(admin.auth);
    const res = await api().get(preview.body.data.url).set('Cookie', mediaCookie(preview));
    assert.equal(res.status, 404);
    assert.equal(res.body.error.code, 'FILE_MISSING');
  });
});
