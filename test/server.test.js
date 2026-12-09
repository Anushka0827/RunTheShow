import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createApp } from '../src/server/app.js';
import { createRateLimiter } from '../src/server/rateLimit.js';

let server;
let base;
const body = { eventType: 'birthday', date: '2027-01-20', guests: 40, budget: 60000, currency: 'INR' };
const post = (payload, headers = { 'content-type': 'application/json' }) => fetch(`${base}/api/plan`, { method: 'POST', headers, body: typeof payload === 'string' ? payload : JSON.stringify(payload) });

before(async () => {
  server = createApp({ today: () => '2026-12-09', limiter: createRateLimiter({ limit: 8, windowMs: 60_000 }) });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

test('health and event types', async () => {
  assert.deepEqual(await (await fetch(`${base}/api/health`)).json(), { ok: true, ai: false });
  const { eventTypes } = await (await fetch(`${base}/api/event-types`)).json();
  assert.ok(eventTypes.length >= 8 && eventTypes.every((t) => t.key && t.label));
});

test('POST /api/plan returns a full plan', async () => {
  const res = await post({ ...body, notes: '100 chairs, veg lunch' });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.verdict.status, 'approved');
  assert.ok(data.schedule.blocks.length && data.checklist.length && data.budget.lines.length && data.trace.length);
  assert.ok(data.resources.length >= 2);
});

test('validation errors come back as 422 with field messages', async () => {
  const res = await post({ ...body, guests: -1, date: '2020-01-01', notes: 'x'.repeat(501) });
  assert.equal(res.status, 422);
  const data = await res.json();
  assert.ok(data.fields.guests && data.fields.date && data.fields.notes);
});

test('rejects wrong content type, bad JSON, oversize bodies and wrong methods', async () => {
  assert.equal((await post(JSON.stringify(body), { 'content-type': 'text/plain' })).status, 415);
  assert.equal((await post('{not json')).status, 400);
  assert.equal((await post(JSON.stringify({ pad: 'x'.repeat(5000) }), { 'content-type': 'application/json' }).catch(() => ({ status: 413 }))).status, 413);
  assert.equal((await fetch(`${base}/api/plan`)).status, 405);
  assert.equal((await fetch(`${base}/api/nope`, { method: 'DELETE' })).status, 405);
});

test('security headers are present on pages and API', async () => {
  for (const path of ['/', '/api/health']) {
    const res = await fetch(base + path);
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
  }
});

test('static files are served and path traversal is refused', async () => {
  const page = await fetch(base + '/');
  assert.equal(page.status, 200);
  assert.match(await page.text(), /Run of Show/);
  assert.equal((await fetch(`${base}/styles.css`)).headers.get('content-type'), 'text/css; charset=utf-8');
  assert.equal((await fetch(`${base}/..%2f..%2fserver.js`)).status, 403);
  assert.equal((await fetch(`${base}/missing.js`)).status, 404);
  assert.equal((await fetch(`${base}/%E0%A4%A`)).status, 400);
});

test('supports 500 multi-byte UTF-8 notes and Vercel api wrapper endpoints', async () => {
  const utf8Ok = await post({ ...body, notes: 'अ'.repeat(500) });
  assert.equal(utf8Ok.status, 200);
  const emojiOk = await post({ ...body, notes: '🎉'.repeat(250) });
  assert.equal(emojiOk.status, 200);
  const tooLong = await post({ ...body, notes: 'अ'.repeat(501) });
  assert.equal(tooLong.status, 422);

  const [{ default: healthFn }, { default: typesFn }, { default: planFn }] = await Promise.all([
    import('../api/health.js'),
    import('../api/event-types.js'),
    import('../api/plan.js'),
  ]);
  const callFn = (fn, req) => new Promise((resolve) => {
    const res = { writeHead(status) { this.status = status; }, end(data) { resolve({ status: this.status, data }); } };
    fn(req, res);
  });
  const hRes = await callFn(healthFn, { url: '/api/health', method: 'GET', headers: {}, socket: { remoteAddress: '1.1.1.2' } });
  assert.equal(hRes.status, 200);
  const tRes = await callFn(typesFn, { url: '/api/event-types', method: 'GET', headers: {}, socket: { remoteAddress: '1.1.1.2' } });
  assert.equal(tRes.status, 200);
  const pRes = await callFn(planFn, { url: '/api/plan', method: 'POST', headers: { 'content-type': 'application/json' }, body, socket: { remoteAddress: '1.1.1.2' } });
  assert.equal(pRes.status, 200);
});

test('static assets support ETag and 304 Not Modified', async () => {
  const first = await fetch(`${base}/styles.css`);
  assert.equal(first.status, 200);
  const etag = first.headers.get('etag');
  assert.ok(etag && etag.startsWith('"'));
  const cached = await fetch(`${base}/styles.css`, { headers: { 'if-none-match': etag } });
  assert.equal(cached.status, 304);
  assert.equal(await cached.text(), '');
});

test('rate limiter returns 429 with Retry-After', async () => {
  let last;
  for (let i = 0; i < 12; i += 1) last = await post(body);
  assert.equal(last.status, 429);
  assert.ok(Number(last.headers.get('retry-after')) >= 1);
});

test('rate limiter window resets', () => {
  let t = 0;
  const l = createRateLimiter({ limit: 2, windowMs: 1000, now: () => t });
  assert.equal(l.check('a').allowed, true);
  assert.equal(l.check('a').allowed, true);
  assert.equal(l.check('a').allowed, false);
  assert.equal(l.check('b').allowed, true);
  t = 1001;
  assert.equal(l.check('a').allowed, true);
});

test('works with a host-parsed req.body (Vercel style)', async () => {
  const { createHandler } = await import('../src/server/app.js');
  const handler = createHandler({ today: () => '2026-12-09', limiter: createRateLimiter({ limit: 100 }) });
  const run = (reqBody) => new Promise((resolve) => {
    const req = { url: '/api/plan', method: 'POST', headers: { 'content-type': 'application/json' }, body: reqBody, socket: { remoteAddress: '1.1.1.1' } };
    const res = { writeHead(status) { this.status = status; }, end(data) { resolve({ status: this.status, data }); } };
    handler(req, res);
  });
  const ok = await run(body);
  assert.equal(ok.status, 200);
  assert.equal(JSON.parse(ok.data).verdict.status, 'approved');
  assert.equal((await run(JSON.stringify(body))).status, 200);
  assert.equal((await run({ pad: 'x'.repeat(5000) })).status, 413);
});
