import { env } from '../../config/env.js';
import { assertSessionUsable, loadSessionUser } from '../../middleware/authenticate.js';
import { readMediaCookie } from '../auth/auth.cookies.js';
import { verifyMediaSessionToken, verifyMediaToken } from '../../services/token.service.js';
import { getAccessibleVideo } from '../../services/videoAccess.service.js';
import { sendStoredFile } from '../../services/storage.service.js';
import { forbidden, unauthorized } from '../../utils/AppError.js';

/**
 * Stream a video. Authenticated by the signed `token` query parameter (a <video> element cannot send
 * headers). The token is bound to one video and user, it only plays in the browser it was issued to (with that
 * user's media cookie), and the user's access is re-checked on every request.
 */
export async function streamVideo(req, res) {
  // Only the site's players load streams: browsers mark a URL opened in a tab or frame as a navigation.
  if (req.get('sec-fetch-mode') === 'navigate') throw forbidden('This video can only be played on the MIATA website.');

  const { videoId } = req.valid.params;
  let payload;
  try {
    payload = verifyMediaToken(req.valid.query.token);
  } catch {
    throw unauthorized('This video link has expired. Reload the page to continue.', 'MEDIA_TOKEN_INVALID');
  }
  if (Number(payload.vid) !== videoId) throw forbidden();

  let session;
  try {
    session = verifyMediaSessionToken(readMediaCookie(req));
  } catch {
    throw unauthorized('Open this video from the MIATA website to watch it.', 'MEDIA_SESSION_REQUIRED');
  }
  if (session.sub !== payload.sub) throw forbidden();

  const user = await loadSessionUser(Number(payload.sub));
  assertSessionUsable(user, payload.tv);
  const video = await getAccessibleVideo(user, videoId);
  // helmet's same-site policy already covers miata-web on this site; on another site (COOKIE_SAMESITE=none) the
  // stream must be loadable cross-origin, and the signed token plus the media cookie protect it.
  if (env.auth.cookieSameSite === 'none') res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
  await sendStoredFile(res, video, { inline: true });
}
