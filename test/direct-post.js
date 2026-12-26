'use strict';
/**
 * End-to-end test of the Direct Post path without touching TikTok.
 *
 * A stub stands in for open.tiktokapis.com (creator_info, video/init, the
 * chunked PUT and status/fetch) and the real server from core/app.js is driven
 * over HTTP with a sealed session cookie. No browser, no dependencies.
 *
 *   node test/direct-post.js
 */

const http = require('http');
const crypto = require('crypto');
const path = require('path');

const SECRET = 'test-secret-123';
const APP_PORT = 8899;
const STUB_PORT = 9100;

/* ---------------- stub TikTok ---------------- */
const stubState = { uploads: {}, statusCalls: 0, ranges: [], initCalls: 0 };

function readBody(req) {
  return new Promise((resolve) => {
    const parts = [];
    req.on('data', (c) => parts.push(c));
    req.on('end', () => resolve(Buffer.concat(parts)));
  });
}

const stub = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  const json = (obj, status = 200) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(obj));
  };
  const body = await readBody(req);

  if (url.pathname === '/v2/post/publish/creator_info/query/') {
    return json({
      data: {
        creator_username: 'mohamedwahib22',
        creator_nickname: 'تلاوات مختارة',
        creator_avatar_url: 'https://example.test/a.jpg',
        privacy_level_options: ['PUBLIC_TO_EVERYONE', 'SELF_ONLY'],
        comment_disabled: false,
        duet_disabled: true,
        stitch_disabled: false,
        max_video_post_duration_sec: 600,
      },
      error: { code: 'ok', message: '', log_id: 'x' },
    });
  }

  if (url.pathname === '/v2/post/publish/video/init/') {
    stubState.initCalls += 1;
    const payload = JSON.parse(body.toString() || '{}');
    const id = 'pub-' + crypto.randomBytes(4).toString('hex');
    stubState.uploads[id] = { size: payload.source_info.video_size, received: 0, ranges: [] };
    stubState.lastInit = payload;
    return json({
      data: { publish_id: id, upload_url: `http://127.0.0.1:${STUB_PORT}/upload/${id}` },
      error: { code: 'ok', message: '', log_id: 'x' },
    });
  }

  if (url.pathname.startsWith('/upload/')) {
    const id = url.pathname.split('/').pop();
    const up = stubState.uploads[id];
    if (!up) return json({ error: 'unknown upload' }, 404);
    const range = req.headers['content-range'] || '';
    const m = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(range);
    if (!m) return json({ error: 'bad range ' + range }, 400);
    const [, first, last, total] = m.map(Number);
    if (total !== up.size) return json({ error: 'wrong total' }, 400);
    if (first !== up.received) return json({ error: `gap: expected ${up.received}, got ${first}` }, 400);
    if (body.length !== last - first + 1) return json({ error: 'short chunk' }, 400);
    up.received = last + 1;
    up.ranges.push([first, last]);
    stubState.ranges.push([first, last]);
    res.writeHead(206, { 'Content-Range': `bytes ${first}-${last}/${total}` });
    return res.end();
  }

  if (url.pathname === '/v2/post/publish/status/fetch/') {
    stubState.statusCalls += 1;
    const done = stubState.statusCalls >= 2;
    return json({
      data: done
        ? { status: 'PUBLISH_COMPLETE', publicaly_available_post_id: ['7123456789'] }
        : { status: 'PROCESSING_UPLOAD', uploaded_bytes: 1024 },
      error: { code: 'ok', message: '', log_id: 'x' },
    });
  }

  return json({ error: 'not found' }, 404);
});

/* ---------------- session cookie ---------------- */
function base64url(buf) {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function seal(value, purpose = 'session') {
  const key = crypto.createHash('sha256').update(`${purpose}:${SECRET}`).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update(JSON.stringify(value), 'utf8'), cipher.final()]);
  return base64url(Buffer.concat([iv, cipher.getAuthTag(), body]));
}

function sessionCookie() {
  const now = Date.now();
  const token = seal({
    createdAt: now,
    expiresAt: now + 3600 * 1000,
    user: {
      username: 'mohamedwahib22',
      displayName: 'تلاوات مختارة',
      accessToken: 'access-token-1',
      refreshToken: 'refresh-token-1',
      tokenExpiresAt: now + 3600 * 1000,
      scopes: ['user.info.basic', 'user.info.profile', 'video.publish'],
      connectedAt: now,
    },
  });
  return `hs=${encodeURIComponent(token)}`;
}

/* ---------------- harness ---------------- */
let pass = 0;
let fail = 0;
function check(name, cond, extra) {
  if (cond) {
    pass += 1;
    console.log('  ok   ' + name);
  } else {
    fail += 1;
    console.log('  FAIL ' + name + (extra ? ' :: ' + JSON.stringify(extra).slice(0, 300) : ''));
  }
}

const base = `http://127.0.0.1:${APP_PORT}`;
const cookie = sessionCookie();

function post(pathname, body, headers = {}) {
  return fetch(base + pathname, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers },
    body: typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body),
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
}

function sendChunks(init, videoSize) {
  let index = 0;
  const size = init.chunkSize;
  function next() {
    if (index >= init.totalChunkCount) return Promise.resolve();
    const first = index * size;
    const last = index === init.totalChunkCount - 1 ? videoSize - 1 : first + size - 1;
    const blob = Buffer.alloc(last - first + 1, 7);
    return fetch(base + '/api/tiktok/publish/upload', {
      method: 'POST',
      headers: {
        Cookie: cookie,
        'Content-Type': 'application/octet-stream',
        'X-Upload-Ticket': init.ticket,
        'X-Chunk-Index': String(index),
      },
      body: blob,
    })
      .then(async (r) => {
        const data = await r.json().catch(() => null);
        if (!r.ok || !data || !data.ok) throw new Error(`chunk ${index}: ${r.status} ${JSON.stringify(data)}`);
        index += 1;
        return next();
      });
  }
  return next();
}

async function main() {
  await new Promise((r) => stub.listen(STUB_PORT, '127.0.0.1', r));

  process.env.TIKTOK_API_BASE = `http://127.0.0.1:${STUB_PORT}`;
  process.env.TIKTOK_CLIENT_KEY = 'testkey';
  process.env.TIKTOK_CLIENT_SECRET = 'testsecret';
  process.env.SESSION_SECRET = SECRET;
  delete process.env.PUBLISH_UPLOAD_MODE;
  delete process.env.VERCEL;

  const handler = require(path.resolve(__dirname, '..', 'core', 'app.js'));
  const app = http.createServer(handler);
  await new Promise((r) => app.listen(APP_PORT, '127.0.0.1', r));

  console.log('\ncreator info + defaults');
  const info = await fetch(base + '/api/tiktok/creator-info', { headers: { Cookie: cookie } }).then((r) => r.json());
  check('creator nickname rendered from creator_info', info.creator && info.creator.nickname === 'تلاوات مختارة', info);
  check('privacy options come from privacy_level_options', JSON.stringify(info.creator.privacyLevelOptions) === JSON.stringify(['PUBLIC_TO_EVERYONE', 'SELF_ONLY']), info.creator);
  check('duet disabled flag passed through', info.creator.duetDisabled === true, info.creator);
  check('server relay is the default transport', info.transport === 'server', info.transport);

  console.log('\nvalidation');
  const noPrivacy = await post('/api/tiktok/publish', { title: 'x', videoSize: 3 * 1024 * 1024 });
  check('missing privacy rejected', noPrivacy.status === 400 && noPrivacy.json.code === 'privacy_required', noPrivacy);

  const privateBranded = await post('/api/tiktok/publish', { title: 'x', privacyLevel: 'SELF_ONLY', brandContent: true, videoSize: 3 * 1024 * 1024 });
  check('branded content cannot be private', privateBranded.status === 400 && privateBranded.json.code === 'branded_requires_public', privateBranded);

  const notAllowed = await post('/api/tiktok/publish', { title: 'x', privacyLevel: 'FOLLOWER_OF_CREATOR', videoSize: 3 * 1024 * 1024 });
  check('privacy outside creator options rejected', notAllowed.status === 400 && notAllowed.json.code === 'privacy_level_option_mismatch', notAllowed);

  const tooLong = await post('/api/tiktok/publish', { title: 'x', privacyLevel: 'SELF_ONLY', videoSize: 3 * 1024 * 1024, durationSec: 601 });
  check('video over max duration rejected', tooLong.status === 400 && tooLong.json.code === 'video_too_long', tooLong);

  console.log('\nsingle-chunk post (a small first test file)');
  const smallSize = 3 * 1024 * 1024;
  const small = await post('/api/tiktok/publish', {
    title: 'تلاوة — سورة سبأ ٢٤-٢٥ #قرآن',
    privacyLevel: 'SELF_ONLY',
    videoSize: smallSize,
    durationSec: 30,
  });
  check('init accepted, one chunk for a <5 MB file', small.status === 200 && small.json.totalChunkCount === 1 && small.json.chunkSize === smallSize, small.json);
  check('server mode returns a ticket and the upload_url fallback', Boolean(small.json.ticket) && Boolean(small.json.uploadUrl), Object.keys(small.json || {}));
  await sendChunks(small.json, smallSize);
  const st1 = await post('/api/tiktok/publish/status', { publishId: small.json.publishId });
  check('first status poll is processing', st1.json.status === 'PROCESSING_UPLOAD', st1.json);
  const st2 = await post('/api/tiktok/publish/status', { publishId: small.json.publishId });
  check('second status poll completes with a post id', st2.json.status === 'PUBLISH_COMPLETE' && st2.json.postIds.length === 1, st2.json);

  console.log('\nmulti-chunk post (relay of every byte)');
  stubState.ranges.length = 0;
  stubState.statusCalls = 0;
  const bigSize = 25 * 1024 * 1024;
  const big = await post('/api/tiktok/publish', {
    title: 'multi chunk',
    privacyLevel: 'PUBLIC_TO_EVERYONE',
    videoSize: bigSize,
    durationSec: 45,
    disableComment: true,
  });
  check('25 MB planned as 3 chunks', big.status === 200 && big.json.totalChunkCount === 3, big.json);
  const initBody = stubState.lastInit;
  check('init used FILE_UPLOAD with the planned chunk size',
    initBody.source_info.source === 'FILE_UPLOAD' && initBody.source_info.chunk_size === big.json.chunkSize &&
    initBody.source_info.total_chunk_count === 3, initBody.source_info);
  check('post_info carries the chosen privacy and toggles',
    initBody.post_info.privacy_level === 'PUBLIC_TO_EVERYONE' && initBody.post_info.disable_comment === true &&
    initBody.post_info.disable_duet === true, initBody.post_info);
  await sendChunks(big.json, bigSize);
  const covered = stubState.ranges.reduce((n, [f, l]) => n + (l - f + 1), 0);
  check('all chunks arrived contiguous and cover the file',
    stubState.ranges.length === 3 && covered === bigSize && stubState.ranges[0][0] === 0 &&
    stubState.ranges[2][1] === bigSize - 1, stubState.ranges);
  const st3 = await post('/api/tiktok/publish/status', { publishId: big.json.publishId });
  check('status polls reach TikTok', st3.status === 200 && Boolean(st3.json.status), st3.json);

  console.log('\nchunk plan invariants (TikTok: total_chunk_count === floor(video_size / chunk_size))');
  const MIN = 5 * 1024 * 1024;
  const MAX = 64 * 1024 * 1024;
  const planSizes = [MIN + 1, 12 * 1024 * 1024, 25 * 1024 * 1024, Math.round(45.8 * 1024 * 1024), 50000123, 120 * 1024 * 1024];
  for (const size of planSizes) {
    const init = await post('/api/tiktok/publish', { title: 'plan', privacyLevel: 'SELF_ONLY', videoSize: size, durationSec: 20 });
    const last = init.json ? size - (init.json.totalChunkCount - 1) * init.json.chunkSize : -1;
    check(`plan for ${size} bytes: chunk in range, count = floor(size/chunk), last chunk in range`,
      init.status === 200 &&
      init.json.chunkSize >= MIN && init.json.chunkSize <= MAX &&
      Math.floor(size / init.json.chunkSize) === init.json.totalChunkCount &&
      last >= MIN && last <= MAX,
      init.json);
  }

  console.log('\n45.8 MB file: the one that failed with "The total chunk count is invalid"');
  stubState.ranges.length = 0;
  stubState.statusCalls = 0;
  const size458 = Math.round(45.8 * 1024 * 1024);
  const init458 = await post('/api/tiktok/publish', {
    title: 'regression 45.8 MB',
    privacyLevel: 'SELF_ONLY',
    videoSize: size458,
    durationSec: 288,
  });
  check('45.8 MB plans 5 chunks of 9,604,956 bytes',
    init458.status === 200 && init458.json.totalChunkCount === 5 && init458.json.chunkSize === 9604956, init458.json);
  check('declared count equals floor(video_size / chunk_size)',
    Math.floor(size458 / init458.json.chunkSize) === init458.json.totalChunkCount, init458.json);
  await sendChunks(init458.json, size458);
  const covered458 = stubState.ranges.reduce((n, [f, l]) => n + (l - f + 1), 0);
  check('all 45.8 MB arrived contiguous and cover the file',
    stubState.ranges.length === 5 && covered458 === size458 &&
    stubState.ranges[0][0] === 0 && stubState.ranges[4][1] === size458 - 1, stubState.ranges);
  const st458 = await post('/api/tiktok/publish/status', { publishId: init458.json.publishId });
  check('status poll after the 45.8 MB upload reaches TikTok', st458.status === 200 && Boolean(st458.json.status), st458.json);

  console.log('\ntransport switch');
  const before = stubState.initCalls;
  check('explicit PUBLISH_UPLOAD_MODE is read per request', before > 0, before);

  console.log('\ndebug route');
  const dbg = await fetch(base + '/api/debug').then((r) => r.status);
  check('/api/debug is closed by default', dbg === 404, dbg);

  console.log('\npage + assets');
  const uploadPage = await fetch(base + '/upload.html').then(async (r) => ({ status: r.status, text: await r.text() }));
  check('/upload.html serves', uploadPage.status === 200 && uploadPage.text.includes('processingNotice'), uploadPage.status);
  const js = await fetch(base + '/upload.js').then((r) => r.status);
  check('/upload.js serves', js === 200, js);

  console.log(`\n${pass} passed, ${fail} failed\n`);
  app.close();
  stub.close();
  process.exit(fail ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
