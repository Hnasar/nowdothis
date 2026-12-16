const te = new TextEncoder();

function fromB64url(str) {
  const s = String(str).replace(/-/g, '+').replace(/_/g, '/');
  const padded = s + '='.repeat((4 - (s.length % 4)) % 4);
  const bin = atob(padded);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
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
  const key = await crypto.subtle.importKey('raw', prk, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const input = concat(info, new Uint8Array([1]));
  const block = new Uint8Array(await crypto.subtle.sign('HMAC', key, input));
  return block.slice(0, length);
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
    headers: {
      Authorization: authorization,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      TTL: '3600',
      Urgency: 'high',
    },
    body,
  });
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
      await this.state.storage.put('alarm', data);
      await this.state.storage.setAlarm(data.fireAt);
      return Response.json({ ok: true });
    }
    if (url.pathname === '/cancel' && request.method === 'POST') {
      await this.state.storage.deleteAll();
      await this.state.storage.deleteAlarm();
      return Response.json({ ok: true });
    }
    if (url.pathname === '/rate' && request.method === 'POST') {
      const opts = await request.json();
      const windowMs = Math.max(1000, Number(opts.windowMs) || 60000);
      const limit = Math.max(1, Number(opts.limit) || 30);
      const now = Date.now();
      const bucket = Math.floor(now / windowMs);
      const key = `rate:${bucket}`;
      const count = (await this.state.storage.get(key)) || 0;
      if (count >= limit) {
        return Response.json({ ok: false }, { status: 429, headers: { 'Retry-After': String(Math.ceil(windowMs / 1000)) } });
      }
      await this.state.storage.put(key, count + 1);
      const entries = await this.state.storage.list({ prefix: 'rate:' });
      for (const [k] of entries) {
        if (k !== key) await this.state.storage.delete(k);
      }
      return Response.json({ ok: true });
    }
    return new Response('not found', { status: 404 });
  }

  async alarm() {
    const data = await this.state.storage.get('alarm');
    if (!data || !data.subscription) return;
    await this.state.storage.deleteAll();
    if (data.fireAt > Date.now() + 2000) {
      await this.state.storage.put('alarm', data);
      await this.state.storage.setAlarm(data.fireAt);
      return;
    }
    try {
      const status = await sendPush(this.env, data.subscription, {
        title: data.title || 'now do this',
        body: data.body || "Time's up",
        fireAt: data.fireAt,
        tag: data.tag || `nowdothis-${data.fireAt}`,
      });
      if (status === 404 || status === 410) return;
    } catch {}
  }
}

export { encryptPayload };

const ALLOWED_ORIGINS = new Set([
  'https://hnasar.github.io',
  'http://localhost:8177',
  'http://127.0.0.1:8177',
]);

function corsHeaders(origin) {
  if (!origin || !ALLOWED_ORIGINS.has(origin)) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    Vary: 'Origin',
  };
}

function allowedPushEndpoint(endpoint) {
  try {
    const url = new URL(endpoint);
    if (url.protocol !== 'https:') return false;
    if (url.port && url.port !== '443') return false;
    const host = url.hostname.toLowerCase();
    return host === 'fcm.googleapis.com' ||
      host === 'updates.push.services.mozilla.com' ||
      host === 'web.push.apple.com' ||
      host === 'notify.windows.com' ||
      host.endsWith('.notify.windows.com');
  } catch {
    return false;
  }
}

function validSubscription(sub) {
  return sub &&
    typeof sub.endpoint === 'string' &&
    sub.endpoint.length < 1000 &&
    allowedPushEndpoint(sub.endpoint) &&
    sub.keys &&
    typeof sub.keys.p256dh === 'string' && sub.keys.p256dh.length > 40 && sub.keys.p256dh.length < 200 &&
    typeof sub.keys.auth === 'string' && sub.keys.auth.length > 8 && sub.keys.auth.length < 100;
}

function validId(id) {
  return typeof id === 'string' && /^[A-Za-z0-9_-]{8,80}$/.test(id);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const origin = request.headers.get('Origin');
    const cors = corsHeaders(origin);

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: cors });
    }
    if (url.pathname === '/health') {
      return Response.json({ ok: true }, { headers: cors });
    }
    if (request.method !== 'POST') {
      return new Response('method not allowed', { status: 405, headers: cors });
    }
    if (!origin || !ALLOWED_ORIGINS.has(origin)) {
      return new Response('forbidden', { status: 403, headers: cors });
    }

    const MAX_BODY = 16384;
    if (Number(request.headers.get('content-length') || 0) > MAX_BODY) {
      return new Response('payload too large', { status: 413, headers: cors });
    }
    const raw = await request.text();
    if (raw.length > MAX_BODY) {
      return new Response('payload too large', { status: 413, headers: cors });
    }
    let body;
    try {
      body = JSON.parse(raw);
    } catch {
      return new Response('bad json', { status: 400, headers: cors });
    }
    if (!body || typeof body !== 'object' || !validId(body.id)) {
      return new Response('bad id', { status: 400, headers: cors });
    }

    const stub = env.ALARMS.get(env.ALARMS.idFromName(body.id));

    if (url.pathname === '/cancel') {
      await stub.fetch('https://alarm/cancel', { method: 'POST' });
      return Response.json({ ok: true }, { headers: cors });
    }

    if (url.pathname === '/schedule') {
      const fireAt = Number(body.fireAt);
      const now = Date.now();
      if (!Number.isFinite(fireAt) || fireAt <= now + 100 || fireAt > now + 24 * 3600 * 1000) {
        return new Response('bad fireAt', { status: 400, headers: cors });
      }
      if (!validSubscription(body.subscription)) {
        return new Response('bad subscription', { status: 400, headers: cors });
      }
      if (typeof body.title !== 'string' || typeof body.body !== 'string' ||
          body.title.length > 120 || body.body.length > 240 ||
          (body.tag !== undefined && (typeof body.tag !== 'string' || body.tag.length > 80))) {
        return new Response('bad notification', { status: 400, headers: cors });
      }

      async function allow(rateId, limit) {
        const rate = env.ALARMS.get(env.ALARMS.idFromName(rateId));
        const res = await rate.fetch('https://alarm/rate', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ limit, windowMs: 60000 }),
        });
        return res.ok;
      }
      const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
      if (!(await allow(`rate-ip-${ip}`, 30)) || !(await allow(`rate-device-${body.id}`, 20))) {
        return new Response('too many requests', {
          status: 429,
          headers: { ...cors, 'Retry-After': '60' },
        });
      }

      const payload = {
        subscription: body.subscription,
        fireAt,
        title: body.title.slice(0, 120),
        body: body.body.slice(0, 240),
        tag: body.tag ? body.tag.slice(0, 80) : `nowdothis-${fireAt}`,
      };
      await stub.fetch('https://alarm/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      return Response.json({ ok: true }, { headers: cors });
    }

    return new Response('not found', { status: 404, headers: cors });
  },
};
