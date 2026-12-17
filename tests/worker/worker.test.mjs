import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../../worker/src/index.js';

const ORIGIN = 'https://hnasar.github.io';
const PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
]);

function makeKv() {
  const store = new Map();
  return {
    store,
    async put(key, value, options = {}) {
      store.set(key, { value, metadata: options.metadata || null });
    },
    async getWithMetadata(key) {
      const entry = store.get(key);
      return entry ? { value: entry.value, metadata: entry.metadata } : { value: null, metadata: null };
    },
    async delete(key) {
      store.delete(key);
    },
  };
}

function makeEnv(overrides = {}) {
  const env = {
    GITHUB_TOKEN: 'test-token',
    ALLOWED_ORIGINS: ORIGIN,
    GITHUB_REPO: 'Hnasar/nowdothis',
    FEEDBACK_LABEL: 'in-app',
    FEEDBACK_IMAGES: makeKv(),
    ALARMS: {
      idFromName(name) { return name; },
      get() {
        return {
          async fetch(url) {
            const pathname = new URL(url).pathname;
            if (pathname === '/rate') return Response.json({ ok: true });
            return Response.json({ ok: true });
          },
        };
      },
    },
    ...overrides,
  };
  return env;
}

function mockGithub({ issueStatus = 201 } = {}) {
  const original = globalThis.fetch;
  const calls = [];
  let issueBody = null;
  globalThis.fetch = async (input, init = {}) => {
    const url = typeof input === 'string' ? input : input.url;
    const method = init.method || 'GET';
    calls.push({ url, method });
    if (url.startsWith('https://api.github.com/')) {
      if (url.endsWith('/labels/in-app') && method === 'GET') return new Response('{}', { status: 200 });
      if (url.endsWith('/issues') && method === 'POST') {
        issueBody = JSON.parse(init.body);
        if (issueStatus >= 400) return new Response('error', { status: issueStatus });
        return Response.json({
          number: 42,
          title: issueBody.title,
          state: 'open',
          html_url: 'https://github.com/Hnasar/nowdothis/issues/42',
        }, { status: 201 });
      }
    }
    return new Response('unexpected fetch', { status: 500 });
  };
  return {
    calls,
    get issueBody() { return issueBody; },
    restore() { globalThis.fetch = original; },
  };
}

function feedbackForm({ withImage = true } = {}) {
  const form = new FormData();
  form.set('category', 'bug');
  form.set('title', 'Test feedback');
  form.set('body', 'Something went wrong.');
  form.set('submitterId', 'testsubmitter123');
  if (withImage) {
    form.append('image', new Blob([PNG], { type: 'image/png' }), 'screenshot.png');
  }
  return form;
}

test('blocks unknown origins and answers CORS preflight', async () => {
  const env = makeEnv();
  const forbidden = await worker.fetch(new Request('https://worker.test/feedback', {
    method: 'POST',
    body: feedbackForm({ withImage: false }),
  }), env);
  assert.equal(forbidden.status, 403);

  const preflight = await worker.fetch(new Request('https://worker.test/schedule', {
    method: 'OPTIONS',
    headers: { Origin: ORIGIN },
  }), env);
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), ORIGIN);
});

test('feedback stores screenshots in KV and embeds Worker image URLs', async () => {
  const env = makeEnv();
  const mock = mockGithub();
  try {
    const response = await worker.fetch(new Request('https://worker.test/feedback', {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: feedbackForm(),
    }), env);
    assert.equal(response.status, 200);
    const json = await response.json();
    assert.equal(json.ok, true);
    assert.equal(json.issue.number, 42);
    assert.equal(env.FEEDBACK_IMAGES.store.size, 1);

    const [key] = [...env.FEEDBACK_IMAGES.store.keys()];
    assert.match(key, /^[0-9a-f-]{36}\.png$/);
    assert.ok(mock.issueBody.body.includes(`https://worker.test/feedback/image/${key}`));
    assert.ok(!mock.issueBody.body.includes('raw.githubusercontent.com'));
    assert.ok(!mock.issueBody.body.includes('feedback-images/'));

    const image = await worker.fetch(new Request(`https://worker.test/feedback/image/${key}`), env);
    assert.equal(image.status, 200);
    assert.equal(image.headers.get('content-type'), 'image/png');
    assert.match(image.headers.get('cache-control'), /immutable/);
    assert.deepEqual([...new Uint8Array(await image.arrayBuffer())], [...PNG]);

    const head = await worker.fetch(new Request(`https://worker.test/feedback/image/${key}`, { method: 'HEAD' }), env);
    assert.equal(head.status, 200);
    assert.equal(head.headers.get('content-length'), String(PNG.length));
    assert.equal((await head.arrayBuffer()).byteLength, 0);
  } finally {
    mock.restore();
  }
});

test('failed issue creation deletes uploaded KV images', async () => {
  const env = makeEnv();
  const mock = mockGithub({ issueStatus: 500 });
  try {
    const response = await worker.fetch(new Request('https://worker.test/feedback', {
      method: 'POST',
      headers: { Origin: ORIGIN },
      body: feedbackForm(),
    }), env);
    assert.equal(response.status, 502);
    assert.equal(env.FEEDBACK_IMAGES.store.size, 0);
  } finally {
    mock.restore();
  }
});

test('image route rejects malformed keys and missing images', async () => {
  const env = makeEnv();
  const bad = await worker.fetch(new Request('https://worker.test/feedback/image/not-a-key'), env);
  assert.equal(bad.status, 404);
  const missingKey = '00000000-0000-0000-0000-000000000000.png';
  const missing = await worker.fetch(new Request(`https://worker.test/feedback/image/${missingKey}`), env);
  assert.equal(missing.status, 404);
});

test('cancel accepts a valid request', async () => {
  const env = makeEnv();
  const response = await worker.fetch(new Request('https://worker.test/cancel', {
    method: 'POST',
    headers: { Origin: ORIGIN, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'abcdefgh', rev: 1 }),
  }), env);
  assert.equal(response.status, 200);
});
