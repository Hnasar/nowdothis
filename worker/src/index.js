const te = new TextEncoder();

function fromB64url(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padded = s + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

function decodeB64urlStrict(str) {
  if (typeof str !== 'string' || !/^[A-Za-z0-9_-]+$/.test(str)) return null;
  try {
    const s = str.replace(/-/g, '+').replace(/_/g, '/');
    const padded = s + '='.repeat((4 - (s.length % 4)) % 4);
    const bin = atob(padded);
    return Uint8Array.from(bin, (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

function toB64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function concat(...parts) {
  const len = parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(len);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

async function hkdfExtract(salt, ikm) {
  const key = await crypto.subtle.importKey('raw', salt, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, ikm));
}

async function hkdfExpand(prk, info, length) {
  if (length > 32 * 255) throw new Error('hkdf length too large');
  const key = await crypto.subtle.importKey('raw', prk, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const blocks = [];
  let previous = new Uint8Array(0);
  let generated = 0;
  for (let counter = 1; generated < length; counter++) {
    const input = concat(previous, info, new Uint8Array([counter]));
    previous = new Uint8Array(await crypto.subtle.sign('HMAC', key, input));
    blocks.push(previous);
    generated += previous.length;
  }
  return concat(...blocks).slice(0, length);
}

async function hkdf(salt, ikm, info, length) {
  const prk = await hkdfExtract(salt, ikm);
  return hkdfExpand(prk, info, length);
}

async function encryptPayload(subscription, payload) {
  const uaPublic = fromB64url(subscription.keys.p256dh);
  const authSecret = fromB64url(subscription.keys.auth);
  const plaintext = te.encode(JSON.stringify(payload));
  const padded = concat(plaintext, new Uint8Array([2]));

  const ephemeral = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPublic = new Uint8Array(await crypto.subtle.exportKey('raw', ephemeral.publicKey));
  const uaKey = await crypto.subtle.importKey('raw', uaPublic, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  const shared = new Uint8Array(await crypto.subtle.deriveBits(
    { name: 'ECDH', public: uaKey },
    ephemeral.privateKey,
    256
  ));

  const keyInfo = concat(te.encode('WebPush: info\0'), uaPublic, asPublic);
  const ikm = await hkdf(authSecret, shared, keyInfo, 32);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const prk = await hkdfExtract(salt, ikm);
  const cek = await hkdfExpand(prk, te.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExpand(prk, te.encode('Content-Encoding: nonce\0'), 12);

  const cekKey = await crypto.subtle.importKey('raw', cek, 'AES-GCM', false, ['encrypt']);
  const ciphertext = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv: nonce, tagLength: 128 },
    cekKey,
    padded
  ));

  const header = new Uint8Array(16 + 4 + 1 + 65);
  header.set(salt, 0);
  new DataView(header.buffer).setUint32(16, 4096, false);
  header[20] = 65;
  header.set(asPublic, 21);
  return concat(header, ciphertext);
}

async function vapidAuthorization(env, endpoint) {
  const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
  const cleanJwk = { kty: jwk.kty, crv: jwk.crv, x: jwk.x, y: jwk.y, d: jwk.d };
  const key = await crypto.subtle.importKey(
    'jwk',
    cleanJwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const header = toB64url(te.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claims = toB64url(te.encode(JSON.stringify({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + 12 * 3600,
    sub: env.VAPID_SUBJECT || 'https://hnasar.github.io/nowdothis/',
  })));
  const unsigned = `${header}.${claims}`;
  const sig = await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, te.encode(unsigned));
  const jwt = `${unsigned}.${toB64url(new Uint8Array(sig))}`;
  return `vapid t=${jwt}, k=${env.VAPID_PUBLIC_KEY}`;
}

async function sendPush(env, subscription, payload) {
  const body = await encryptPayload(subscription, payload);
  const authorization = await vapidAuthorization(env, subscription.endpoint);
  const response = await fetch(subscription.endpoint, {
    method: 'POST',
    redirect: 'manual',
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '3600',
      Urgency: 'high',
    },
    body,
    signal: AbortSignal.timeout(10000),
  });
  try { await response.arrayBuffer(); } catch {}
  return response.status;
}

export class AlarmScheduler {
  constructor(state, env) {
    this.state = state;
    this.env = env;
  }

  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === '/schedule' && request.method === 'POST') {
      const data = await request.json();
      await this.state.blockConcurrencyWhile(async () => {
        const existingRev = (await this.state.storage.get('rev')) || 0;
        const rev = Number.isSafeInteger(data.rev) && data.rev >= 0 ? data.rev : 0;
        if (rev < existingRev) return;
        await this.state.storage.put('rev', rev);
        await this.state.storage.put('alarm', data);
        await this.state.storage.setAlarm(data.fireAt);
      });
      return Response.json({ ok: true });
    }
    if (url.pathname === '/cancel' && request.method === 'POST') {
      const body = await request.json().catch(() => ({}));
      await this.state.blockConcurrencyWhile(async () => {
        const existingRev = (await this.state.storage.get('rev')) || 0;
        const rev = Number.isSafeInteger(body.rev) && body.rev >= 0 ? body.rev : 0;
        if (rev < existingRev) return;
        await this.state.storage.put('rev', rev);
        await this.state.storage.delete('alarm');
        await this.state.storage.deleteAlarm();
      });
      return Response.json({ ok: true });
    }
    if (url.pathname === '/rate' && request.method === 'POST') {
      const opts = await request.json();
      const windowMs = Math.max(1000, Number(opts.windowMs) || 60000);
      const limit = Math.max(1, Number(opts.limit) || 30);
      return this.state.blockConcurrencyWhile(async () => {
        const now = Date.now();
        const bucket = Math.floor(now / windowMs);
        const stored = (await this.state.storage.get('rate')) || { bucket: -1, count: 0 };
        const count = stored.bucket === bucket ? stored.count : 0;
        if (count >= limit) {
          return Response.json({ ok: false }, { status: 429, headers: { 'Retry-After': String(Math.ceil((windowMs - (now % windowMs)) / 1000)) } });
        }
        await this.state.storage.put('rate', { bucket, count: count + 1 });
        return Response.json({ ok: true });
      });
    }
    return new Response('not found', { status: 404 });
  }

  async alarm() {
    const data = await this.state.storage.get('alarm');
    if (!data || !data.subscription) {
      await this.state.storage.delete('alarm');
      return;
    }
    if (data.fireAt > Date.now() + 2000) {
      await this.state.storage.setAlarm(data.fireAt);
      return;
    }
    let status = 0;
    try {
      status = await sendPush(this.env, data.subscription, {
        title: data.title || 'Nowdothis',
        body: data.body || '',
        fireAt: data.fireAt,
        tag: data.tag || `nowdothis-${data.fireAt}`,
      });
    } catch {
      status = 0;
    }
    const terminal = (status >= 200 && status < 300) || status === 404 || status === 410;
    const retryable = status === 0 || status === 429 || status >= 500;
    const attempts = (data.attempts || 0) + 1;
    if (!terminal && retryable && attempts < 4) {
      const retry = { ...data, attempts };
      await this.state.storage.put('alarm', retry);
      const delay = Math.min(30000, 5000 * 2 ** (attempts - 1));
      await this.state.storage.setAlarm(Date.now() + delay);
      return;
    }
    await this.state.storage.delete('alarm');
  }
}

export { encryptPayload };

const DEFAULT_ORIGIN = 'https://hnasar.github.io';

function allowedOrigins(env) {
  return new Set(String(env.ALLOWED_ORIGINS || DEFAULT_ORIGIN).split(',').map((s) => s.trim()).filter(Boolean));
}

function corsHeaders(origin, env) {
  if (!origin || !allowedOrigins(env).has(origin)) return { Vary: 'Origin' };
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function allowedPushEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:') return false;
    if (url.username || url.password || url.hash) return false;
    if (url.port && url.port !== '443') return false;
    const host = url.hostname.toLowerCase();
    if (host === 'fcm.googleapis.com') return url.pathname.startsWith('/fcm/send/');
    if (host === 'updates.push.services.mozilla.com') return url.pathname.startsWith('/wpush/');
    if (host === 'web.push.apple.com') return url.pathname.startsWith('/');
    if (host.endsWith('.notify.windows.com')) return url.pathname.startsWith('/w/');
    return false;
  } catch {
    return false;
  }
}

async function normalizeSubscription(sub) {
  if (!sub || typeof sub.endpoint !== 'string' || sub.endpoint.length >= 1000) return null;
  if (!allowedPushEndpoint(sub.endpoint)) return null;
  if (!sub.keys || typeof sub.keys.p256dh !== 'string' || typeof sub.keys.auth !== 'string') return null;
  const p256dh = decodeB64urlStrict(sub.keys.p256dh);
  const auth = decodeB64urlStrict(sub.keys.auth);
  if (!p256dh || p256dh.length !== 65 || p256dh[0] !== 0x04) return null;
  if (!auth || auth.length !== 16) return null;
  try {
    await crypto.subtle.importKey('raw', p256dh, { name: 'ECDH', namedCurve: 'P-256' }, false, []);
  } catch {
    return null;
  }
  return { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } };
}

function validId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
}

async function readLimitedText(request, maxBytes) {
  if (Number(request.headers.get('content-length') || 0) > maxBytes) return null;
  if (!request.body) return '';
  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > maxBytes) {
      try { await reader.cancel(); } catch {}
      return null;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return new TextDecoder().decode(out);
}

async function hashId(text) {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', te.encode(String(text))));
  return Array.from(bytes.slice(0, 16), (b) => b.toString(16).padStart(2, '0')).join('');
}

async function vapidOk(env) {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK || !env.VAPID_SUBJECT) return false;
  try {
    const jwk = JSON.parse(env.VAPID_PRIVATE_JWK);
    if (!jwk.x || !jwk.y || !jwk.d) return false;
    const pub = toB64url(concat(new Uint8Array([4]), fromB64url(jwk.x), fromB64url(jwk.y)));
    return pub === env.VAPID_PUBLIC_KEY;
  } catch {
    return false;
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const cors = corsHeaders(origin, env);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (url.pathname === '/health') {
      const ok = await vapidOk(env);
      return Response.json({ ok }, { status: ok ? 200 : 503, headers: { ...cors, 'Cache-Control': 'no-store' } });
    }
    if ((request.method === 'GET' || request.method === 'HEAD') && url.pathname.startsWith('/feedback/image/')) {
      return handleFeedbackImage(request, env, url);
    }
    if (!origin || !allowedOrigins(env).has(origin)) {
      return new Response('forbidden', { status: 403, headers: cors });
    }
    if (url.pathname === '/feedback/issues' && request.method === 'GET') {
      return handleFeedbackIssues(request, env, url, cors);
    }
    if (url.pathname === '/feedback' && request.method === 'POST') {
      return handleFeedback(request, env, cors);
    }
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405, headers: cors });
    }
    if (url.pathname !== '/schedule' && url.pathname !== '/cancel') {
      return new Response('not found', { status: 404, headers: cors });
    }

    try {
      const raw = await readLimitedText(request, 16384);
      if (raw === null) return new Response('payload too large', { status: 413, headers: cors });
      let body;
      try { body = JSON.parse(raw); } catch { return new Response('bad json', { status: 400, headers: cors }); }
      if (!body || typeof body !== 'object' || !validId(body.id)) {
        return new Response('bad id', { status: 400, headers: cors });
      }
      const rev = Number.isSafeInteger(body.rev) && body.rev >= 0 ? body.rev : 0;
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      const ipKey = `rate-ip:${await hashId(ip)}`;
      const deviceKey = `rate-device:${await hashId(body.id)}`;

      if (url.pathname === '/cancel') {
        const allowed = await allowRate(env, ipKey, 60);
        if (!allowed) return new Response('too many requests', { status: 429, headers: { ...cors, 'Retry-After': '60' } });
        const stub = env.ALARMS.get(env.ALARMS.idFromName(`alarm:${body.id}`));
        const res = await stub.fetch('https://alarm/cancel', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ rev }),
        });
        if (!res.ok) return new Response('cancel failed', { status: 502, headers: cors });
        return Response.json({ ok: true }, { headers: { ...cors, 'Cache-Control': 'no-store' } });
      }

      const fireAt = body.fireAt;
      const now = Date.now();
      if (typeof fireAt !== 'number' || !Number.isFinite(fireAt) || fireAt <= now + 100 || fireAt > now + 24 * 3600 * 1000) {
        return new Response('bad fireAt', { status: 400, headers: cors });
      }
      const subscription = await normalizeSubscription(body.subscription);
      if (!subscription) return new Response('bad subscription', { status: 400, headers: cors });
      if (typeof body.title !== 'string' || typeof body.body !== 'string' ||
          body.title.length > 120 || body.body.length > 240 ||
          (body.tag !== undefined && (typeof body.tag !== 'string' || body.tag.length > 80))) {
        return new Response('bad notification', { status: 400, headers: cors });
      }
      if (!(await vapidOk(env))) return new Response('push not configured', { status: 503, headers: cors });

      if (!(await allowRate(env, ipKey, 30)) || !(await allowRate(env, deviceKey, 20))) {
        return new Response('too many requests', { status: 429, headers: { ...cors, 'Retry-After': '60' } });
      }

      const payload = {
        subscription,
        fireAt,
        title: body.title,
        body: body.body,
        tag: body.tag ? body.tag : `nowdothis-${fireAt}`,
        rev,
      };
      const stub = env.ALARMS.get(env.ALARMS.idFromName(`alarm:${body.id}`));
      const res = await stub.fetch('https://alarm/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) return new Response('schedule failed', { status: 502, headers: cors });
      return Response.json({ ok: true }, { headers: { ...cors, 'Cache-Control': 'no-store' } });
    } catch {
      return new Response('internal error', { status: 500, headers: cors });
    }
  },
};

async function allowRate(env, key, limit, windowMs = 60000) {
  const stub = env.ALARMS.get(env.ALARMS.idFromName(key));
  const res = await stub.fetch('https://alarm/rate', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ limit, windowMs }),
  });
  return res.ok;
}

const MAX_FEEDBACK_IMAGE = 4 * 1024 * 1024;
const MAX_FEEDBACK_IMAGES = 2;
const MAX_FEEDBACK_BODY = 4000;

async function handleFeedback(request, env, cors) {
  try {
    if (!env.GITHUB_TOKEN) return new Response('feedback not configured', { status: 503, headers: cors });
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const ipKey = `rate-feedback-ip:${await hashId(ip)}`;
    if (!(await allowRate(env, ipKey, 20, 3600 * 1000))) {
      return new Response('too many requests', { status: 429, headers: { ...cors, 'Retry-After': '3600' } });
    }
    let form;
    try {
      form = await request.formData();
    } catch {
      return new Response('bad form', { status: 400, headers: cors });
    }
    const category = String(form.get('category') || '');
    const title = String(form.get('title') || '').trim();
    const body = String(form.get('body') || '').trim();
    const submitterId = String(form.get('submitterId') || '');
    if (category !== 'bug' && category !== 'feature') return new Response('bad category', { status: 400, headers: cors });
    if (!title || title.length > 120) return new Response('bad title', { status: 400, headers: cors });
    if (!body || body.length > MAX_FEEDBACK_BODY) return new Response('bad body', { status: 400, headers: cors });
    if (!validSubmitterId(submitterId)) return new Response('bad submitter', { status: 400, headers: cors });

    const subKey = `rate-feedback-sub:${await hashId(submitterId)}`;
    if (!(await allowRate(env, subKey, 5, 3600 * 1000))) {
      return new Response('too many requests', { status: 429, headers: { ...cors, 'Retry-After': '3600' } });
    }

    const files = form.getAll('image').filter((f) => typeof f === 'object' && f && typeof f.arrayBuffer === 'function');
    if (files.length > MAX_FEEDBACK_IMAGES) return new Response('too many images', { status: 400, headers: cors });
    const uploaded = [];
    try {
      for (const file of files) {
        if (!imageExtension(file.type) || file.size > MAX_FEEDBACK_IMAGE) {
          throw new Error('bad image');
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        if (bytes.length > MAX_FEEDBACK_IMAGE) throw new Error('bad image');
        uploaded.push(await uploadFeedbackImage(env, file, bytes, new URL(request.url).origin));
      }

      await ensureLabels(env, ['in-app', category]);
      const label = env.FEEDBACK_LABEL || 'in-app';
      const marker = `<!-- nowdothis-submitter: ${submitterId} -->`;
      const imageMarkdown = uploaded.length
        ? `\n\n### Screenshots\n${uploaded.map((img) => `![screenshot](${img.url})`).join('\n')}`
        : '';
      const issueBody = `${escapeMarkdownText(body)}\n\n---\n_Submitted from in-app feedback (${category})_\n${marker}${imageMarkdown}`;
      const create = await githubFetch(env, `/repos/${githubRepo(env)}/issues`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title,
          body: issueBody,
          labels: [label, category],
        }),
      });
      if (!create.ok) {
        throw new Error('issue create failed');
      }
      const issue = await create.json();
      return Response.json({
        ok: true,
        issue: {
          number: issue.number,
          title: issue.title,
          state: issue.state,
          html_url: issue.html_url,
        },
      }, { headers: { ...cors, 'Cache-Control': 'no-store' } });
    } catch {
      for (const img of uploaded) await deleteFeedbackImage(env, img.key);
      return new Response('could not create report', { status: 502, headers: cors });
    }
  } catch {
    return new Response('internal error', { status: 500, headers: cors });
  }
}

async function handleFeedbackIssues(request, env, url, cors) {
  try {
    if (!env.GITHUB_TOKEN) return new Response('feedback not configured', { status: 503, headers: cors });
    const submitterId = url.searchParams.get('submitterId') || '';
    if (!validSubmitterId(submitterId)) return new Response('bad submitter', { status: 400, headers: cors });
    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    const ipKey = `rate-feedback-query:${await hashId(ip)}`;
    if (!(await allowRate(env, ipKey, 60, 60000))) {
      return new Response('too many requests', { status: 429, headers: { ...cors, 'Retry-After': '60' } });
    }
    await ensureLabels(env, ['in-app']);
    const label = env.FEEDBACK_LABEL || 'in-app';
    const res = await githubFetch(
      env,
      `/repos/${githubRepo(env)}/issues?labels=${encodeURIComponent(label)}&state=all&per_page=100&sort=created&direction=desc`
    );
    if (!res.ok) return new Response('could not load reports', { status: 502, headers: cors });
    const issues = await res.json();
    const marker = `<!-- nowdothis-submitter: ${submitterId} -->`;
    const mine = (Array.isArray(issues) ? issues : [])
      .filter((issue) => !issue.pull_request && typeof issue.body === 'string' && issue.body.includes(marker))
      .map((issue) => ({
        number: issue.number,
        title: issue.title,
        state: issue.state,
        html_url: issue.html_url,
        created_at: issue.created_at,
      }));
    return Response.json({ ok: true, issues: mine }, { headers: { ...cors, 'Cache-Control': 'no-store' } });
  } catch {
    return new Response('internal error', { status: 500, headers: cors });
  }
}

const FEEDBACK_LABELS = {
  'in-app': '111111',
  bug: 'd73a4a',
  feature: 'a2eeef',
};

function githubHeaders(env) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'nowdothis-feedback',
  };
}

function githubRepo(env) {
  return env.GITHUB_REPO || 'Hnasar/nowdothis';
}

async function githubFetch(env, path, init = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...init,
    headers: { ...githubHeaders(env), ...(init.headers || {}) },
  });
  return res;
}

let labelsEnsured = false;
async function ensureLabels(env, names) {
  if (labelsEnsured) return;
  for (const name of names) {
    try {
      const get = await githubFetch(env, `/repos/${githubRepo(env)}/labels/${encodeURIComponent(name)}`);
      if (get.status === 404) {
        await githubFetch(env, `/repos/${githubRepo(env)}/labels`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, color: FEEDBACK_LABELS[name] || 'ededed' }),
        });
      } else {
        try { await get.arrayBuffer(); } catch {}
      }
    } catch {}
  }
  labelsEnsured = true;
}

function imageExtension(type) {
  if (type === 'image/png') return 'png';
  if (type === 'image/jpeg') return 'jpg';
  if (type === 'image/webp') return 'webp';
  return null;
}

function imageLooksValid(bytes, type) {
  if (type === 'image/png') return bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  if (type === 'image/jpeg') return bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'image/webp') {
    return bytes.length > 12 &&
      String.fromCharCode(...bytes.slice(0, 4)) === 'RIFF' &&
      String.fromCharCode(...bytes.slice(8, 12)) === 'WEBP';
  }
  return false;
}

function validSubmitterId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
}

function escapeMarkdownText(text) {
  return String(text).replace(/\r\n/g, '\n').trim();
}

const IMAGE_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
};

async function uploadFeedbackImage(env, file, bytes, origin) {
  if (!env.FEEDBACK_IMAGES) throw new Error('image storage not configured');
  const ext = imageExtension(file.type);
  if (!ext) throw new Error('bad image type');
  if (bytes.length > 4 * 1024 * 1024 || !imageLooksValid(bytes, file.type)) throw new Error('bad image');
  const key = `${crypto.randomUUID()}.${ext}`;
  await env.FEEDBACK_IMAGES.put(key, bytes.buffer, {
    metadata: { contentType: file.type },
  });
  return {
    url: `${origin}/feedback/image/${key}`,
    key,
  };
}

async function deleteFeedbackImage(env, key) {
  try {
    await env.FEEDBACK_IMAGES.delete(key);
  } catch {}
}

async function handleFeedbackImage(request, env, url) {
  const key = url.pathname.slice('/feedback/image/'.length);
  if (!/^[0-9a-f-]{36}\.(png|jpg|webp)$/.test(key)) {
    return new Response('not found', { status: 404 });
  }
  if (!env.FEEDBACK_IMAGES) {
    return new Response('image storage not configured', { status: 503 });
  }
  const result = await env.FEEDBACK_IMAGES.getWithMetadata(key, { type: 'arrayBuffer' });
  if (!result || !result.value) {
    return new Response('not found', { status: 404 });
  }
  const ext = key.slice(key.lastIndexOf('.') + 1);
  const contentType = (result.metadata && result.metadata.contentType) || IMAGE_TYPES[ext] || 'application/octet-stream';
  const headers = {
    'Content-Type': contentType,
    'Content-Length': String(result.value.byteLength),
    'Cache-Control': 'public, max-age=31536000, immutable',
    'X-Content-Type-Options': 'nosniff',
  };
  return new Response(request.method === 'HEAD' ? null : result.value, { headers });
}
