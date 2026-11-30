# MIATA — Production: protecting images, videos and files

How MIATA's media is protected once the site is live, and the web server setup that keeps it that way. Local setup is in
[setup.md](../setup.md).

## What protects what

| Content | Where it lives | Protection |
|---|---|---|
| Lecture videos | `UPLOAD_DIR/videos` | Streamed only by the API (`/api/media/videos/:id/stream`) through a 2-hour signed URL tied to one user and one video. The URL plays only with the httpOnly `miata_media` cookie set in the browser it was issued to, so a copied URL fails in another browser, a private window or for another user. Opened directly in a tab it is refused (`403`). Access (enrolment, batch, published) is re-checked on every request. Logout clears the cookie. |
| Course materials, assignment files, submissions, worksheets, payment proofs, application documents, offer letters | `UPLOAD_DIR/*` | Sent only by the API to a signed-in user with access to that file (bearer token in the `Authorization` header). The portal fetches them in the background and shows them through temporary in-page links. Their API URLs return `401` when opened or shared. File names on disk are random; storage paths are never returned. |
| Website images, intro video, brochure | `miata_web/dist/assets` | Public by nature: anyone can visit the website. With the server rules below, an image or video opened in a tab on its own (pasted URL, "Open image in new tab") is refused, while the pages show them as before. |
| Every page | browser | The right-click menu (Inspect, Save image / video as, Copy, Save as, Print) is blocked. So are F12 / Ctrl+Shift+I / J / C / K, view source (Ctrl+U), save page (Ctrl+S) and print (Ctrl+P). Page content cannot be selected, copied or cut (form fields still can). Images and videos cannot be dragged out or long-press saved, printed pages show only a notice, and video players have no download button. Developer tools opened from the browser menu keep pausing in the debugger. See `src/utils/contentProtection.js` in miata-web; it is on unless `VITE_CONTENT_PROTECTION=false`. |

### Limits

Browser-side measures are deterrents, not access control. A visitor can still open developer tools from the browser menu,
use the network panel, take screenshots or record the screen. They cannot be stopped from a web page. What the server
guarantees is that course content reaches only signed-in users with access, in their own browser session. For stronger
protection of lecture videos, use a streaming service with DRM and per-viewer watermarking (for example Mux, Cloudflare
Stream, VdoCipher or AWS MediaConvert + CloudFront signed URLs).

## Checklist

1. **API `.env`**: `NODE_ENV=production`, `TRUST_PROXY=true`, `COOKIE_SECURE=true`, `COOKIE_SAMESITE=lax`,
   `FRONTEND_URL=https://<your domain>`.
2. **`UPLOAD_DIR` outside the web root**, e.g. `/var/lib/miata/uploads`, readable only by the account running the API.
   The web server must never have a `location`, `alias` or virtual directory pointing at it. Every file goes through the API.
3. **Serve the website and the API from the same site**: one domain with `/api` proxied (below, recommended), or
   `api.<your domain>` with `VITE_API_URL` set. The video cookie, like the sign-in cookie, needs the same site. Separate
   domains need `COOKIE_SAMESITE=none`, and browsers that block third-party cookies (Safari) will then not play videos.
4. **Build the web app** with `npm run build` in miata-web, from the current code, and upload the new `dist`. Do not set
   `VITE_CONTENT_PROTECTION=false` on the build machine. Source maps are off (`vite.config.js`), and the server rules
   below refuse `.map` files anyway. Deploy the current miata-api too: the video cookie is checked there.
5. **Web server**: use the nginx or Apache configuration below. It turns off folder listings, refuses hidden files and
   source maps, proxies the API, streams videos and refuses direct opening of website media.
6. **HTTPS only.**

## nginx

```nginx
# /etc/nginx/sites-available/miata: miata-web (built files) and miata-api on one domain. Replace every CHANGE_ME.
# The API runs on its own (npm start in miata-api, kept alive by systemd or pm2) on port 5000.

server {
    listen 80;
    server_name CHANGE_ME.example www.CHANGE_ME.example;
    return 301 https://$host$request_uri;
}

server {
    listen 443 ssl http2;
    server_name CHANGE_ME.example www.CHANGE_ME.example;
    ssl_certificate     /etc/letsencrypt/live/CHANGE_ME.example/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/CHANGE_ME.example/privkey.pem;

    root /var/www/miata_web/dist;    # CHANGE_ME: the contents of miata-web/dist
    index index.html;
    autoindex off;                   # never list a folder's files
    server_tokens off;

    add_header Strict-Transport-Security "max-age=31536000" always;    # browsers use HTTPS only
    add_header X-Content-Type-Options "nosniff" always;
    add_header Referrer-Policy "strict-origin-when-cross-origin" always;
    add_header X-Frame-Options "SAMEORIGIN" always;                   # no framing of the site by other sites
    add_header Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()" always;

    # Hidden files (.env, .git …) and source maps are never served. certbot's /.well-known stays reachable.
    location ~ /\.(?!well-known/) { deny all; }
    location ~* \.map$ { deny all; }

    # The API, and through it every uploaded file after its access checks. nginx itself never serves UPLOAD_DIR.
    location ^~ /api/ {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 1100m;      # video uploads: MAX_VIDEO_SIZE_MB (1024) plus the form
        proxy_request_buffering off;     # pass large uploads straight through
        proxy_read_timeout 600s;
        proxy_send_timeout 600s;
    }

    # Lecture video streams (HTTP Range requests): passed straight through, never buffered to disk or cached.
    location ^~ /api/media/ {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }

    # Website images and videos load in the pages as usual, but opening one directly in a tab (a pasted URL, or "Open
    # image in new tab") is refused: browsers mark such requests Sec-Fetch-Mode: navigate, and never mark the page's
    # own <img>, <video> or CSS image requests that way.
    location ~* \.(?:jpe?g|png|gif|webp|avif|svg|ico|mp4|m4v|webm)$ {
        if ($http_sec_fetch_mode = "navigate") { return 403; }
        try_files $uri =404;
    }

    # Everything else is the single-page app. A folder path gets the app (its "page not found"), never a listing.
    location / {
        try_files $uri /index.html;
    }
}
```

Enable it with `ln -s /etc/nginx/sites-available/miata /etc/nginx/sites-enabled/`, then `nginx -t && systemctl reload nginx`.

### Live server (miataedu.org): site and API on separate subdomains

The live server runs the site on `www.miataedu.org` (`FRONTEND_URL`) and the API on `api.miataedu.org` (`VITE_API_URL`),
each in its own nginx `server` block. Checked from outside on 30 Nov 2026, it needs these changes:

1. **`api.miataedu.org` server block: allow large uploads.** It still has nginx's default 1 MB request limit, so every
   video (and any material or document over 1 MB) is refused with `413 Request Entity Too Large` before it reaches the
   API. Add inside that `server { … }`:

   ```nginx
   client_max_body_size 1100m;      # MAX_VIDEO_SIZE_MB (1024) plus the form
   proxy_request_buffering off;     # pass large uploads straight to the API
   proxy_read_timeout 600s;
   proxy_send_timeout 600s;

   location ^~ /api/media/ {        # lecture video streams: passed straight through
       proxy_pass http://127.0.0.1:5000;        # the same address as the block's other proxy_pass
       proxy_http_version 1.1;
       proxy_set_header Host $host;
       proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
       proxy_set_header X-Forwarded-Proto $scheme;
       proxy_buffering off;
       proxy_read_timeout 3600s;
   }
   ```

2. **`www.miataedu.org` server block: security headers and direct-media rule.** Add the five `add_header` lines, the
   hidden-file / source-map `location`s and the website-media `location` from the configuration above. None are there
   yet.
3. **`app.miataedu.org`** serves the same site, but the API only accepts `www.miataedu.org` (CORS), so signing in there
   fails. Redirect it: `server { listen 443 ssl; server_name app.miataedu.org; … return 301 https://www.miataedu.org$request_uri; }`.
4. **`miataedu.org` (no www)** has no certificate. Browsers show a security warning, and over HTTPS the API answers.
   Add it to the certificate (`certbot --nginx -d miataedu.org -d www.miataedu.org`) and redirect it to
   `https://www.miataedu.org`.
5. **Uploaded files.** If the database was copied to the server (SQL script or dump) instead of filled through the
   portal, copy the uploads folder too: git never carries it. On the server, `npm run check:uploads` in miata-api lists
   every file the database expects that is missing (those videos will not play: `404 FILE_MISSING`).

Then `sudo nginx -t && sudo systemctl reload nginx`, and restart the API.

## Apache (if the server runs Apache instead)

In the site's `<VirtualHost *:443>` (needs `mod_proxy`, `mod_proxy_http`, `mod_headers`, `mod_rewrite`):

```apache
DocumentRoot /var/www/miata_web/dist
ProxyPreserveHost On
ProxyPass        /api/ http://127.0.0.1:5000/api/ flushpackets=on timeout=600
ProxyPassReverse /api/ http://127.0.0.1:5000/api/
RequestHeader set X-Forwarded-Proto "https"
LimitRequestBody 1153433600

<Directory /var/www/miata_web/dist>
    Options -Indexes
    AllowOverride None
    Header always set Strict-Transport-Security "max-age=31536000"
    Header always set X-Content-Type-Options "nosniff"
    Header always set Referrer-Policy "strict-origin-when-cross-origin"
    Header always set X-Frame-Options "SAMEORIGIN"
    Header always set Permissions-Policy "camera=(), microphone=(), geolocation=(), payment=(), usb=()"

    RewriteEngine On
    RewriteRule (^|/)\.(?!well-known/) - [F]
    RewriteRule \.map$ - [F,NC]
    RewriteCond %{HTTP:Sec-Fetch-Mode} =navigate
    RewriteRule \.(jpe?g|png|gif|webp|avif|svg|ico|mp4|m4v|webm)$ - [F,NC]
    RewriteCond %{REQUEST_FILENAME} !-f
    RewriteRule ^ index.html [L]
</Directory>
```

## Check it after deploying

```bash
SITE=https://CHANGE_ME.example
curl -sI $SITE/ | grep -iE "strict-transport|x-frame|x-content-type|permissions-policy|referrer-policy"   # all five
curl -s $SITE/ | grep -o 'static/index-[^"]*\.js' | head -1 | xargs -I{} curl -s $SITE/{} | grep -c contentProtection  # 1+: the protected build is live
curl -s $SITE/assets/images/ | head -c 120                       # the app's HTML, not a file list
curl -s -o /dev/null -w "%{http_code}\n" $SITE/assets/images/logo-two.png                               # 200
curl -s -o /dev/null -w "%{http_code}\n" -H "Sec-Fetch-Mode: navigate" $SITE/assets/images/logo-two.png # 403
curl -s -o /dev/null -w "%{http_code}\n" $SITE/static/index.js.map                                      # 403 or 404
curl -s -o /dev/null -w "%{http_code}\n" $SITE/api/student/videos/1                                     # 401
curl -s -o /dev/null -w "%{http_code}\n" "$SITE/api/media/videos/1/stream?token=copied-token-0000000"   # 401
```

In a browser, sign in as a student and play a lecture video. Right-click and F12 do nothing, and the player has no
download button. Then open developer tools from the browser menu, copy the video request's URL from the Network panel,
and paste it into a new tab. The tab shows the "can only be played on the MIATA website" error. In a private window
the same URL shows an expired / sign-in error.
