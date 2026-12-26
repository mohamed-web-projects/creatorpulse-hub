'use strict';

/**
 * CreatorPulse Hub — single-process Node server (zero dependencies).
 *
 * Responsibilities
 *  - Serve the static-ish pages (index / upload / faq / privacy / terms)
 *  - Real TikTok Login Kit OAuth 2.0 flow (PKCE + state + signed session cookie)
 *  - Real TikTok Content Posting API (Direct Post) flow:
 *      creator info -> video init -> chunked file upload -> status polling
 *  - Expose /api/tiktok/status, /api/tiktok/creator-info, /api/tiktok/publish*,
 *    /api/tiktok/disconnect, /api/config
 *  - /healthz for hosting platforms
 *
 * If TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET are missing, OAuth start returns
 * a clear error to the upload page. Nothing pretends to be a real connection.
 *
 * The client secret and the user's tokens never leave this process: the browser
 * only ever sees the creator's public info, a publish_id, and (when it uploads
 * directly to TikTok) the one-time upload_url that TikTok itself issued.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

/* ------------------------------------------------------------------ *
 * Locate the runtime assets.
 * Vercel can place includeFiles either at process.cwd() (the bundle root)
 * or next to the module, so probe every plausible location instead of
 * assuming a single one. This is what makes /upload.html etc. work both
 * locally and in production.
 * ------------------------------------------------------------------ */

function hasAssets(dir) {
  return fs.existsSync(path.join(dir, 'views', 'index.html')) &&
    fs.existsSync(path.join(dir, 'public', 'styles.css'));
}

function resolveRoot() {
  const fallback = process.env.VERCEL ? process.cwd() : path.resolve(__dirname, '..');
  const candidates = [
    process.env.VERCEL ? process.cwd() : null,
    path.resolve(__dirname, '..'),
    __dirname,
    process.cwd(),
  ].filter(Boolean);

  for (const dir of candidates) {
    if (hasAssets(dir)) return dir;
  }
  console.warn('[warn] views/public not found. Looked in:', candidates.join(' | '));
  return fallback;
}

const ROOT = resolveRoot();
const PUBLIC_DIR = path.join(ROOT, 'public');
const VIEWS_DIR = path.join(ROOT, 'views');

const PORT = Number(process.env.PORT || 8899);
const SITE_NAME = 'CreatorPulse Hub';

const SESSION_SECRET = (process.env.SESSION_SECRET || '').trim() ||
  'dev-only-secret-' + crypto.randomBytes(16).toString('hex');
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days
const STATE_TTL_MS = 10 * 60 * 1000;
const COOKIE_NAME = 'hs';

if (!process.env.SESSION_SECRET) {
  console.warn('[warn] SESSION_SECRET is not set — sessions will not survive across serverless instances. Set it in production.');
}

const CFG = {
  clientKey: (process.env.TIKTOK_CLIENT_KEY || '').trim(),
  clientSecret: (process.env.TIKTOK_CLIENT_SECRET || '').trim(),
  redirectUri: (process.env.TIKTOK_REDIRECT_URI || '').trim(),
  sessionSecret: SESSION_SECRET,
  // Only the scopes this site actually uses: profile basics, username/profile
  // link, and Direct Post. video.upload (drafts), video.manage (edit/delete)
  // and user.info.stats are deliberately not requested — an unused scope is a
  // review liability, and the audit reviews what the app asks for.
  scopes: (process.env.TIKTOK_SCOPES ||
    'user.info.basic,user.info.profile,video.publish')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
  // server | browser | auto — see uploadTransport(). Server relay is the
  // default: it works anywhere Node owns the socket (Render, Docker, a VPS)
  // and never depends on TikTok's upload host allowing browser CORS.
  uploadMode: (process.env.PUBLISH_UPLOAD_MODE || 'server').trim().toLowerCase(),
};

// TIKTOK_API_BASE exists for local end-to-end testing against a stub server.
// It is never set on the deployment; production always talks to TikTok.
const API_BASE = (process.env.TIKTOK_API_BASE || 'https://open.tiktokapis.com')
  .trim()
  .replace(/\/+$/, '');

const TIKTOK = {
  authorize: 'https://www.tiktok.com/v2/auth/authorize/',
  token: `${API_BASE}/v2/oauth/token/`,
  userInfo: `${API_BASE}/v2/user/info/`,
  creatorInfo: `${API_BASE}/v2/post/publish/creator_info/query/`,
  videoInit: `${API_BASE}/v2/post/publish/video/init/`,
  statusFetch: `${API_BASE}/v2/post/publish/status/fetch/`,
};

const isConfigured = () => Boolean(CFG.clientKey && CFG.clientSecret);

/* ------------------------------------------------------------------ *
 * Stateless sealed cookies
 * No files and no in-memory session store => works on any serverless
 * instance, and a restart never logs anyone out.
 * ------------------------------------------------------------------ */

function keyFor(purpose) {
  return crypto.createHash('sha256').update(`${purpose}:${SESSION_SECRET}`).digest();
}

function seal(value, purpose = 'session') {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', keyFor(purpose), iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return base64url(Buffer.concat([iv, cipher.getAuthTag(), body]));
}

function unseal(token, purpose = 'session') {
  if (!token) return null;
  try {
    const raw = Buffer.from(token, 'base64url');
    if (raw.length < 29) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', keyFor(purpose), raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString('utf8'));
  } catch (_) {
    return null;
  }
}

function getSession(req) {
  const s = unseal(parseCookies(req)[COOKIE_NAME]);
  if (!s || (s.expiresAt && s.expiresAt < Date.now())) return null;
  return s;
}

function saveSession(res, session) {
  setCookie(res, COOKIE_NAME, seal(session), SESSION_TTL_MS);
  return session;
}

function createSession() {
  return { createdAt: Date.now(), expiresAt: Date.now() + SESSION_TTL_MS };
}

function dropSession(res) {
  setCookie(res, COOKIE_NAME, '', 0);
}

function parseCookies(req) {
  const out = {};
  const raw = req.headers.cookie;
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function isHttps(req) {
  const proto = (req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  return proto === 'https' || Boolean(req.socket && req.socket.encrypted);
}

function setCookie(res, name, value, maxAgeMs) {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.floor(maxAgeMs / 1000)}`,
  ];
  if (isHttps(res.req)) parts.push('Secure');
  appendHeader(res, 'Set-Cookie', parts.join('; '));
}

function appendHeader(res, name, value) {
  const prev = res.getHeader(name);
  if (!prev) res.setHeader(name, value);
  else res.setHeader(name, Array.isArray(prev) ? [...prev, value] : [prev, value]);
}

/* ------------------------------------------------------------------ *
 * OAuth state + PKCE
 * The verifier travels inside the signed state value, so the redirect
 * and the callback can land on different serverless instances.
 * ------------------------------------------------------------------ */

function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function newState() {
  const verifier = base64url(crypto.randomBytes(48));
  const state = seal({ v: verifier, t: Date.now() }, 'state');
  return { state, verifier };
}

function readState(state) {
  const data = unseal(state, 'state');
  if (!data || !data.v || !data.t) return null;
  if (Date.now() - data.t > STATE_TTL_MS) return null;
  return { verifier: data.v };
}

function challengeFor(verifier) {
  return base64url(crypto.createHash('sha256').update(verifier).digest());
}

/* ------------------------------------------------------------------ *
 * HTTP plumbing
 * ------------------------------------------------------------------ */

function send(res, status, body, headers = {}) {
  const buf = Buffer.isBuffer(body) ? body : Buffer.from(body);
  res.writeHead(status, {
    'Content-Length': buf.length,
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(buf);
}

function sendJSON(res, status, data) {
  send(res, status, JSON.stringify(data), {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
}

/**
 * One error shape for every API route, so the browser can map TikTok's own
 * error code to a sentence the creator understands.
 */
function sendApiError(res, err) {
  const code = (err && err.code) || 'server_error';
  const status = (err && err.status) || 500;
  if (status >= 500) console.error('[api]', code, err && err.message);
  return sendJSON(res, status, { ok: false, code, message: (err && err.message) || 'خطأ غير متوقع.' });
}

function redirect(res, location, status = 302) {
  res.writeHead(status, { Location: location, 'Cache-Control': 'no-store' });
  res.end();
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
};

function serveFile(res, baseDir, relPath) {
  const safe = path.normalize(relPath).replace(/^(\.\.[/\\])+/, '');
  const full = path.join(baseDir, safe);
  if (!full.startsWith(baseDir)) return send(res, 403, 'Forbidden');
  fs.readFile(full, (err, buf) => {
    if (err) return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    const ext = path.extname(full).toLowerCase();
    send(res, 200, buf, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=3600',
    });
  });
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', () => resolve(null));
  });
}

/* ------------------------------------------------------------------ *
 * TikTok API calls
 * ------------------------------------------------------------------ */

async function exchangeCode(code, verifier) {
  const body = new URLSearchParams({
    client_key: CFG.clientKey,
    client_secret: CFG.clientSecret,
    code,
    grant_type: 'authorization_code',
    redirect_uri: CFG.redirectUri,
    code_verifier: verifier,
  });

  const res = await fetch(TIKTOK.token, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'Cache-Control': 'no-cache',
    },
    body: body.toString(),
  });

  const text = await res.text();
  let data;
  try {
    data = JSON.parse(text);
  } catch (_) {
    throw new Error(`token endpoint returned non-JSON (${res.status}): ${text.slice(0, 200)}`);
  }
  if (!res.ok || data.error) {
    throw new Error(data.error_description || data.error || `token request failed (${res.status})`);
  }
  return data; // access_token, expires_in, refresh_token, refresh_expires_in, open_id, scope
}

async function refreshToken(refreshTokenValue) {
  const body = new URLSearchParams({
    client_key: CFG.clientKey,
    client_secret: CFG.clientSecret,
    grant_type: 'refresh_token',
    refresh_token: refreshTokenValue,
  });
  const res = await fetch(TIKTOK.token, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: body.toString(),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error(data.error_description || 'refresh failed');
  return data;
}

async function fetchUser(accessToken) {
  const fields = 'open_id,union_id,avatar_url,display_name,username,profile_deep_link';
  const res = await fetch(`${TIKTOK.userInfo}?fields=${encodeURIComponent(fields)}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || (data.error && data.error.code && data.error.code !== 'ok')) {
    throw new Error(data.error?.message || `user info failed (${res.status})`);
  }
  return data.data?.user || {};
}

/* ------------------------------------------------------------------ *
 * Content Posting API (Direct Post)
 * Flow: creator_info -> video/init -> chunked PUT to upload_url ->
 *       status/fetch until PUBLISH_COMPLETE or FAILED.
 *
 * Upload transport
 *  - "server": the browser sends each chunk to this server and the server
 *    relays it to TikTok's one-time upload_url.
 *  - "browser": the browser PUTs each chunk straight to upload_url.
 *  Vercel caps a function request body at 4.5 MB while TikTok requires chunks
 *  of at least 5 MB, so a server-side relay cannot work there; Vercel defaults
 *  to "browser". Anywhere Node owns the socket (Render, Docker, a VPS) the
 *  server relay is used and no video byte touches TikTok from the browser.
 * ------------------------------------------------------------------ */

const MIN_CHUNK_BYTES = 5 * 1024 * 1024;
const PREFERRED_CHUNK_BYTES = 10 * 1024 * 1024;
const MAX_CHUNK_BYTES = 64 * 1024 * 1024; // TikTok's per-chunk ceiling
const MAX_VIDEO_BYTES = 4 * 1024 * 1024 * 1024; // TikTok's file size ceiling
const TICKET_TTL_MS = 55 * 60 * 1000; // upload_url is valid for 1 hour
const PRIVACY_LEVELS = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];

class ApiError extends Error {
  constructor(code, message, status = 400) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

function uploadTransport() {
  if (CFG.uploadMode === 'browser') return 'browser';
  // Vercel caps a function body at 4.5 MB, below TikTok's 5 MB minimum chunk,
  // so a multi-chunk relay cannot work there. Anywhere else the relay is used.
  if (process.env.VERCEL && !process.env.PUBLISH_UPLOAD_MODE) return 'browser';
  return 'server';
}

// One line at boot so a deploy log says which upload path is live.
if (process.env.VERCEL && uploadTransport() === 'server') {
  console.warn('[tiktok] Vercel with PUBLISH_UPLOAD_MODE=server: only videos under ~4.4 MB can be relayed here. Use Render for real posts.');
}

function readRawBody(req, limit) {
  return new Promise((resolve) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        req.destroy();
        resolve(null);
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(null));
  });
}

async function jsonBody(req, limit = 32 * 1024) {
  const raw = await readBody(req, limit);
  if (raw === null) throw new ApiError('body_too_large', 'الطلب أكبر من المسموح.', 413);
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') throw new Error('not an object');
    return parsed;
  } catch (_) {
    throw new ApiError('invalid_json', 'صيغة الطلب غير صحيحة.', 400);
  }
}

/**
 * Refresh the stored user token. TikTok rotates the refresh token, so the new
 * pair is written back into the sealed session cookie.
 */
async function refreshSessionUser(res, session) {
  if (!session || !session.user || !session.user.refreshToken) return false;
  const refreshed = await refreshToken(session.user.refreshToken);
  session.user.accessToken = refreshed.access_token;
  session.user.refreshToken = refreshed.refresh_token || session.user.refreshToken;
  session.user.tokenExpiresAt = Date.now() + (refreshed.expires_in || 86400) * 1000;
  saveSession(res, session);
  return true;
}

async function requireSession(req, res) {
  const session = getSession(req);
  if (!session || !session.user || !session.user.accessToken) {
    throw new ApiError('not_connected', 'الحساب مش مربوط. سجّل الدخول بتيك توك الأول.', 401);
  }
  if (session.user.tokenExpiresAt && session.user.tokenExpiresAt - Date.now() < 60 * 1000) {
    try {
      await refreshSessionUser(res, session);
    } catch (err) {
      console.warn('[tiktok] early refresh failed:', err.message);
    }
  }
  return session;
}

/**
 * One authenticated call to the TikTok API. Retries once after a token
 * refresh when TikTok says the access token is invalid, and turns any
 * non-ok error code into an ApiError that carries TikTok's own code.
 */
async function tiktokCall(req, res, url, { method = 'POST', body, retryOnAuth = true } = {}) {
  const session = await requireSession(req, res);

  const call = (token) => fetch(url, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json; charset=UTF-8',
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

  let resp = await call(session.user.accessToken);
  let data = await resp.json().catch(() => null);
  let code = data && data.error ? data.error.code : null;

  if (retryOnAuth && (resp.status === 401 || code === 'access_token_invalid') && session.user.refreshToken) {
    try {
      if (await refreshSessionUser(res, session)) {
        resp = await call(session.user.accessToken);
        data = await resp.json().catch(() => null);
        code = data && data.error ? data.error.code : null;
      }
    } catch (err) {
      console.warn('[tiktok] refresh failed:', err.message);
    }
  }

  if (!data) {
    throw new ApiError('bad_response', `رد غير مفهوم من تيك توك (${resp.status}).`, 502);
  }
  if (code && code !== 'ok') {
    throw new ApiError(code, data.error.message || 'tiktok error', resp.status === 200 ? 400 : resp.status);
  }
  if (!resp.ok) {
    throw new ApiError('http_' + resp.status, `تيك توك رجع ${resp.status}.`, 502);
  }
  return data.data || {};
}

async function queryCreatorInfo(req, res) {
  const data = await tiktokCall(req, res, TIKTOK.creatorInfo, { method: 'POST' });
  const options = Array.isArray(data.privacy_level_options)
    ? data.privacy_level_options.filter((v) => PRIVACY_LEVELS.includes(v))
    : [];
  return {
    username: data.creator_username || null,
    nickname: data.creator_nickname || null,
    avatarUrl: data.creator_avatar_url || null,
    privacyLevelOptions: options,
    commentDisabled: Boolean(data.comment_disabled),
    duetDisabled: Boolean(data.duet_disabled),
    stitchDisabled: Boolean(data.stitch_disabled),
    maxVideoPostDurationSec: Number(data.max_video_post_duration_sec) || 0,
  };
}

/**
 * TikTok's chunk rules: 5 MB minimum, 64 MB maximum, the file goes in
 * `total_chunk_count` pieces of `chunk_size`, and a trailing piece smaller
 * than 5 MB is folded into the previous chunk. A file under 5 MB is one chunk.
 */
function planChunks(size) {
  if (size <= MIN_CHUNK_BYTES) return { chunkSize: size, totalChunkCount: 1 };
  let count = Math.ceil(size / PREFERRED_CHUNK_BYTES);
  if (size - (count - 1) * PREFERRED_CHUNK_BYTES < MIN_CHUNK_BYTES) count -= 1;
  count = Math.max(1, count);
  // floor, never ceil: TikTok expects total_chunk_count === floor(video_size /
  // chunk_size) and gives the last chunk the remainder (Transfer Media Files,
  // the 50,000,123-byte example is 5 chunks of 10,000,000). With ceil the
  // declared count comes out one higher than TikTok's and video/init fails with
  // "The total chunk count is invalid" - the 45.8 MB bug.
  let chunkSize = Math.floor(size / count);
  while (chunkSize < MIN_CHUNK_BYTES && count > 1) {
    count -= 1;
    chunkSize = Math.floor(size / count);
  }
  while (chunkSize > MAX_CHUNK_BYTES) {
    count += 1;
    chunkSize = Math.floor(size / count);
  }
  if (count === 1) chunkSize = size;
  return { chunkSize, totalChunkCount: count };
}

/**
 * Byte range of one chunk. The final chunk carries the remainder, so it can be
 * longer than chunkSize by up to totalChunkCount-1 bytes; capping it at
 * first+chunkSize-1 would silently drop those bytes.
 */
function chunkRange(index, chunkSize, total, count) {
  const first = index * chunkSize;
  const last = index === count - 1 ? total - 1 : first + chunkSize - 1;
  return { first, last };
}

/**
 * Validate the browser's choices against TikTok's rules and the live creator
 * info, then build the video/init body. The client is not trusted: the privacy
 * level must come from privacy_level_options, a disabled interaction stays
 * disabled, and branded content can never be private.
 */
function buildPostPlan(payload, creator) {
  const title = typeof payload.title === 'string' ? payload.title : '';
  if (title.length > 2200) {
    throw new ApiError('title_too_long', 'الوصف أطول من 2200 حرف.', 400);
  }

  const privacyLevel = String(payload.privacyLevel || '');
  if (!PRIVACY_LEVELS.includes(privacyLevel)) {
    throw new ApiError('privacy_required', 'اختار مستوى الخصوصية الأول.', 400);
  }
  if (creator.privacyLevelOptions.length && !creator.privacyLevelOptions.includes(privacyLevel)) {
    throw new ApiError('privacy_level_option_mismatch', 'مستوى الخصوصية ده مش متاح لحسابك دلوقتي.', 400);
  }

  const brandOrganic = Boolean(payload.brandOrganic);
  const brandContent = Boolean(payload.brandContent);
  if (brandContent && privacyLevel === 'SELF_ONLY') {
    throw new ApiError('branded_requires_public', 'المحتوى المدفوع ما ينفعش يكون خاص.', 400);
  }

  const videoSize = Number(payload.videoSize);
  if (!Number.isInteger(videoSize) || videoSize <= 0) {
    throw new ApiError('invalid_video', 'حجم الفيديو غير معروف.', 400);
  }
  if (videoSize > MAX_VIDEO_BYTES) {
    throw new ApiError('video_too_large', 'الفيديو أكبر من 4 جيجا.', 400);
  }

  const durationSec = Number(payload.durationSec);
  if (creator.maxVideoPostDurationSec > 0 && Number.isFinite(durationSec) && durationSec > creator.maxVideoPostDurationSec) {
    throw new ApiError('video_too_long',
      `أقصى مدة تقدر تنشرها ${creator.maxVideoPostDurationSec} ثانية.`, 400);
  }

  const coverMs = Math.max(0, Math.floor(Number(payload.coverTimestampMs) || 0));

  const postInfo = {
    title,
    privacy_level: privacyLevel,
    disable_comment: creator.commentDisabled || Boolean(payload.disableComment),
    disable_duet: creator.duetDisabled || Boolean(payload.disableDuet),
    disable_stitch: creator.stitchDisabled || Boolean(payload.disableStitch),
    brand_content_toggle: brandContent,
    brand_organic_toggle: brandOrganic,
    video_cover_timestamp_ms: coverMs,
  };

  const { chunkSize, totalChunkCount } = planChunks(videoSize);

  return {
    postInfo,
    sourceInfo: { source: 'FILE_UPLOAD', video_size: videoSize, chunk_size: chunkSize, total_chunk_count: totalChunkCount },
    chunkSize,
    totalChunkCount,
  };
}

function issueUploadTicket(data) {
  return seal({ ...data, t: Date.now() }, 'upload');
}

function readUploadTicket(value) {
  const ticket = unseal(value, 'upload');
  if (!ticket || !ticket.u || !ticket.p) return null;
  if (Date.now() - ticket.t > TICKET_TTL_MS) return null;
  return ticket;
}

/* ------------------------------------------------------------------ *
 * Route handlers
 * ------------------------------------------------------------------ */

const PAGES = {
  '/': 'index.html',
  '/index.html': 'index.html',
  '/upload': 'upload.html',
  '/upload.html': 'upload.html',
  '/faq': 'faq.html',
  '/faq.html': 'faq.html',
  '/privacy': 'privacy.html',
  '/privacy.html': 'privacy.html',
  '/terms': 'terms.html',
  '/terms.html': 'terms.html',
};

function publicSiteUrl(req) {
  if (process.env.SITE_URL) return process.env.SITE_URL.replace(/\/$/, '');
  const proto = (req.headers['x-forwarded-proto'] || (isHttps(req) ? 'https' : 'http')).split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

function effectiveRedirectUri(req) {
  return CFG.redirectUri || `${publicSiteUrl(req)}/auth/tiktok/callback`;
}

function publicStatus(req, sessionOverride) {
  const session = sessionOverride !== undefined ? sessionOverride : getSession(req);
  const user = session?.user || null;
  return {
    site: SITE_NAME,
    configured: isConfigured(),
    siteUrl: publicSiteUrl(req),
    redirectUri: effectiveRedirectUri(req),
    scopes: CFG.scopes,
    connected: Boolean(user),
    user: user
      ? {
        username: user.username || null,
        displayName: user.displayName || null,
        avatarUrl: user.avatarUrl || null,
        openId: user.openId || null,
        profileLink: user.profileLink || null,
        scopes: user.scopes || [],
        connectedAt: user.connectedAt || null,
      }
      : null,
  };
}

async function handle(req, res) {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const pathname = url.pathname;
  res.req = req;

  /* --- health --- */
  if (pathname === '/healthz') {
    return sendJSON(res, 200, { ok: true, uptime: process.uptime(), configured: isConfigured() });
  }

  /* --- API --- */
  // Diagnostic helper for deploy debugging. Off unless ENABLE_DEBUG_ROUTES=1,
  // because it prints absolute server paths to anyone who asks.
  if (pathname === '/api/debug') {
    if (process.env.ENABLE_DEBUG_ROUTES !== '1') {
      return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
    return sendJSON(res, 200, {
      root: ROOT,
      cwd: process.cwd(),
      dirname: __dirname,
      viewsDir: VIEWS_DIR,
      publicDir: PUBLIC_DIR,
      viewsFound: fs.existsSync(path.join(VIEWS_DIR, 'index.html')),
      publicFound: fs.existsSync(path.join(PUBLIC_DIR, 'styles.css')),
      vercel: Boolean(process.env.VERCEL),
    });
  }

  if (pathname === '/api/config') {
    return sendJSON(res, 200, {
      site: SITE_NAME,
      configured: isConfigured(),
      siteUrl: publicSiteUrl(req),
      redirectUri: effectiveRedirectUri(req),
      scopes: CFG.scopes,
    });
  }

  if (pathname === '/api/tiktok/status') {
    const status = publicStatus(req);
    // Try a silent refresh when the access token is about to expire.
    const session = getSession(req);
    if (session?.user?.refreshToken && session.user.tokenExpiresAt && session.user.tokenExpiresAt - Date.now() < 5 * 60 * 1000) {
      try {
        await refreshSessionUser(res, session);
      } catch (err) {
        console.warn('[tiktok] refresh failed:', err.message);
      }
    }
    return sendJSON(res, 200, status);
  }

  if (pathname === '/api/tiktok/disconnect' && req.method === 'POST') {
    const session = getSession(req);
    if (session) {
      session.user = null;
      saveSession(res, session);
    } else {
      dropSession(res);
    }
    return sendJSON(res, 200, publicStatus(req, null));
  }

  /* --- Content Posting API --- */

  // The post page asks for this every time it renders: nickname, the privacy
  // levels this creator may use, which interactions they turned off, and the
  // longest video they can post.
  if (pathname === '/api/tiktok/creator-info') {
    try {
      const creator = await queryCreatorInfo(req, res);
      return sendJSON(res, 200, { ok: true, creator, transport: uploadTransport() });
    } catch (err) {
      return sendApiError(res, err);
    }
  }

  // Initialize a Direct Post. Returns the publish_id, plus either a one-time
  // upload ticket (server relay) or TikTok's upload_url (browser upload).
  if (pathname === '/api/tiktok/publish' && req.method === 'POST') {
    try {
      const payload = await jsonBody(req);

      // Fresh creator info on every publish attempt: TikTok's rules require the
      // page to reflect current permissions, and it is the only way to know
      // whether this creator can post right now.
      const creator = await queryCreatorInfo(req, res);
      const plan = buildPostPlan(payload, creator);

      const init = await tiktokCall(req, res, TIKTOK.videoInit, {
        method: 'POST',
        body: { post_info: plan.postInfo, source_info: plan.sourceInfo },
      });

      const publishId = init.publish_id;
      const uploadUrl = init.upload_url;
      if (!publishId) throw new ApiError('init_failed', 'تيك توك مارجعش publish_id.', 502);

      const transport = uploadTransport();
      if (!uploadUrl) throw new ApiError('init_failed', 'تيك توك مارجعش رابط رفع.', 502);

      const body = {
        ok: true,
        publishId,
        transport,
        // Also returned in server mode: it is a one-time URL for this publish,
        // and it is the only fallback if a relayed chunk is rejected.
        uploadUrl,
        chunkSize: plan.chunkSize,
        totalChunkCount: plan.totalChunkCount,
        videoSize: plan.sourceInfo.video_size,
      };

      if (transport === 'browser') {
        body.uploadUrl = uploadUrl;
      } else {
        body.ticket = issueUploadTicket({
          p: publishId,
          u: uploadUrl,
          s: plan.sourceInfo.video_size,
          c: plan.chunkSize,
          n: plan.totalChunkCount,
        });
      }
      return sendJSON(res, 200, body);
    } catch (err) {
      return sendApiError(res, err);
    }
  }

  // Server relay for one chunk: the browser posts the bytes here, this process
  // PUTs exactly that byte range to TikTok's upload_url. Used when the host can
  // accept a chunk-sized body (Render, Docker, a VPS — not Vercel).
  if (pathname === '/api/tiktok/publish/upload' && req.method === 'POST') {
    try {
      const ticket = readUploadTicket(req.headers['x-upload-ticket']);
      if (!ticket) {
        throw new ApiError('ticket_invalid', 'جلسة الرفع انتهت. ابدأ النشر من جديد.', 400);
      }
      const index = Number(req.headers['x-chunk-index']);
      if (!Number.isInteger(index) || index < 0 || index >= ticket.n) {
        throw new ApiError('chunk_index_invalid', 'رقم الجزء غير صحيح.', 400);
      }

      const { first, last } = chunkRange(index, ticket.c, ticket.s, ticket.n);
      const expected = last - first + 1;
      const buf = await readRawBody(req, expected + 1024 * 1024);
      if (!buf) throw new ApiError('chunk_too_large', 'الجزء أكبر من المسموح.', 413);
      if (buf.length !== expected) {
        throw new ApiError('chunk_size_mismatch', `الجزء ${index + 1} ناقص (${buf.length}/${expected} بايت).`, 400);
      }

      const upstream = await fetch(ticket.u, {
        method: 'PUT',
        headers: {
          'Content-Type': 'video/mp4',
          'Content-Length': String(buf.length),
          'Content-Range': `bytes ${first}-${last}/${ticket.s}`,
        },
        body: buf,
      });

      const ok = upstream.status === 206 || upstream.status === 201;
      if (!ok) {
        const text = await upstream.text().catch(() => '');
        console.warn('[tiktok] chunk rejected', index, upstream.status, text.slice(0, 200));
        throw new ApiError('chunk_rejected',
          `تيك توك رفض الجزء ${index + 1} (${upstream.status}).`, 502);
      }

      return sendJSON(res, 200, {
        ok: true,
        index,
        status: upstream.status,
        received: upstream.headers.get('content-range') || null,
        last: index === ticket.n - 1,
      });
    } catch (err) {
      return sendApiError(res, err);
    }
  }

  // Poll one post. The browser calls this until it sees PUBLISH_COMPLETE or
  // FAILED; TikTok needs minutes to process a video.
  if (pathname === '/api/tiktok/publish/status' && req.method === 'POST') {
    try {
      const payload = await jsonBody(req, 4096);
      const publishId = String(payload.publishId || '');
      if (!/^[A-Za-z0-9._~-]{1,64}$/.test(publishId)) {
        throw new ApiError('invalid_publish_id', 'publish_id غير صحيح.', 400);
      }
      const data = await tiktokCall(req, res, TIKTOK.statusFetch, {
        method: 'POST',
        body: { publish_id: publishId },
      });
      const postIds = data.publicaly_available_post_id || data.publicly_available_post_id || [];
      return sendJSON(res, 200, {
        ok: true,
        status: data.status || null,
        failReason: data.fail_reason || null,
        postIds: Array.isArray(postIds) ? postIds : [],
        uploadedBytes: typeof data.uploaded_bytes === 'number' ? data.uploaded_bytes : null,
      });
    } catch (err) {
      return sendApiError(res, err);
    }
  }

  /* --- OAuth start --- */
  if (pathname === '/auth/tiktok') {
    if (!isConfigured()) {
      return redirect(res, '/upload.html?error=not_configured');
    }
    const { state, verifier } = newState();
    const params = new URLSearchParams({
      client_key: CFG.clientKey,
      scope: CFG.scopes.join(','),
      response_type: 'code',
      redirect_uri: effectiveRedirectUri(req),
      state,
      code_challenge: challengeFor(verifier),
      code_challenge_method: 'S256',
    });
    return redirect(res, `${TIKTOK.authorize}?${params.toString()}`);
  }

  /* --- OAuth callback --- */
  if (pathname === '/auth/tiktok/callback') {
    const error = url.searchParams.get('error');
    if (error) {
      return redirect(res, `/upload.html?error=${encodeURIComponent(url.searchParams.get('error_description') || error)}`);
    }
    const code = url.searchParams.get('code');
    const state = url.searchParams.get('state');
    const pending = state && readState(state);
    if (!code || !pending) {
      return redirect(res, '/upload.html?error=' + encodeURIComponent('state_mismatch'));
    }

    try {
      const tokens = await exchangeCode(code, pending.verifier);
      let profile = {};
      try {
        profile = await fetchUser(tokens.access_token);
      } catch (err) {
        console.warn('[tiktok] user info failed:', err.message);
      }

      const session = getSession(req) || createSession();
      session.user = {
        username: profile.username || profile.display_name || 'tiktok_user',
        displayName: profile.display_name || profile.username || null,
        avatarUrl: profile.avatar_url || null,
        openId: tokens.open_id || profile.open_id || null,
        profileLink: profile.profile_deep_link || null,
        scopes: String(tokens.scope || '').split(',').filter(Boolean),
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token || null,
        tokenExpiresAt: Date.now() + (tokens.expires_in || 86400) * 1000,
        connectedAt: Date.now(),
      };
      saveSession(res, session);
      return redirect(res, '/upload.html?connected=1');
    } catch (err) {
      console.error('[tiktok] callback failed:', err.message);
      return redirect(res, '/upload.html?error=' + encodeURIComponent(err.message.slice(0, 180)));
    }
  }

  /* --- pages --- */
  if (req.method === 'GET' && PAGES[pathname]) {
    return serveFile(res, VIEWS_DIR, PAGES[pathname]);
  }

  /* --- assets --- */
  if (req.method === 'GET') {
    const ext = path.extname(pathname).toLowerCase();
    if (MIME[ext]) return serveFile(res, PUBLIC_DIR, pathname.replace(/^\//, ''));
  }

  return send(res, 404, 'Not found', { 'Content-Type': 'text/plain; charset=utf-8' });
}

async function handler(req, res) {
  return handle(req, res).catch((err) => {
    console.error('[error]', err);
    if (!res.headersSent) {
      send(res, 500, 'Internal error', { 'Content-Type': 'text/plain; charset=utf-8' });
    }
  });
}

module.exports = handler;
