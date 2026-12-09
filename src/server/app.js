import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { publicEventTypes } from '../domain/config.js';
import { toISODate } from '../domain/time.js';
import { validatePlanRequest } from '../domain/validate.js';
import { runPlan } from '../agents/orchestrator.js';
import { createRateLimiter } from './rateLimit.js';

const MAX_BODY_BYTES = 4096;
const PUBLIC_DIR = resolve(fileURLToPath(new URL('../../public', import.meta.url)));

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

const SECURITY_HEADERS = {
  'content-security-policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { ...SECURITY_HEADERS, ...headers });
  res.end(body);
}

const sendJSON = (res, status, data, headers = {}) =>
  send(res, status, JSON.stringify(data), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers });

function readJsonBody(req) {
  // Serverless hosts (Vercel) consume the stream and expose the parsed result as req.body.
  if (req.body !== undefined) {
    const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : typeof req.body === 'string' ? req.body : JSON.stringify(req.body);
    if (Buffer.byteLength(raw) > MAX_BODY_BYTES) return Promise.reject(Object.assign(new Error('Request body too large'), { status: 413 }));
    try {
      return Promise.resolve(typeof req.body === 'object' && !Buffer.isBuffer(req.body) ? req.body : JSON.parse(raw || '{}'));
    } catch {
      return Promise.reject(Object.assign(new Error('Body must be valid JSON'), { status: 400 }));
    }
  }
  return new Promise((resolveBody, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolveBody(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch {
        reject(Object.assign(new Error('Body must be valid JSON'), { status: 400 }));
      }
    });
    req.on('error', reject);
  });
}

async function serveStatic(req, res, pathname) {
  const requested = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(requested);
  } catch {
    return send(res, 400, 'Bad request', { 'content-type': 'text/plain; charset=utf-8' });
  }
  const file = normalize(join(PUBLIC_DIR, decoded));
  // Path traversal guard: the resolved file must stay inside PUBLIC_DIR.
  if (file !== PUBLIC_DIR && !file.startsWith(PUBLIC_DIR + sep)) {
    return send(res, 403, 'Forbidden', { 'content-type': 'text/plain; charset=utf-8' });
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    const etag = `"${info.size}-${Math.trunc(info.mtimeMs)}"`;
    const type = MIME[extname(file)] ?? 'application/octet-stream';
    if (req.headers['if-none-match'] === etag) {
      return send(res, 304, '', { 'content-type': type, 'cache-control': 'no-cache', etag });
    }
    const body = req.method === 'HEAD' ? '' : await readFile(file);
    return send(res, 200, body, {
      'content-type': type,
      'cache-control': 'no-cache',
      etag,
    });
  } catch {
    return send(res, 404, 'Not found', { 'content-type': 'text/plain; charset=utf-8' });
  }
}

function clientKey(req, trustProxy) {
  if (trustProxy) {
    const forwarded = String(req.headers['x-forwarded-for'] ?? '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket.remoteAddress ?? 'unknown';
}

/**
 * @param {{advisor?:object, limiter?:object, trustProxy?:boolean, today?:()=>string}} deps
 */
export function createHandler({ advisor, limiter = createRateLimiter(), trustProxy = false, today = () => toISODate(new Date()) } = {}) {
  return async (req, res) => {
    const { pathname } = new URL(req.url ?? '/', 'http://localhost');
    try {
      if (pathname === '/api/health' && req.method === 'GET') {
        return sendJSON(res, 200, { ok: true, ai: Boolean(advisor?.enabled) });
      }
      if (pathname === '/api/event-types' && req.method === 'GET') {
        return sendJSON(res, 200, { eventTypes: publicEventTypes() });
      }
      if (pathname === '/api/plan') {
        if (req.method !== 'POST') return sendJSON(res, 405, { error: 'Use POST.' }, { allow: 'POST' });
        if (!String(req.headers['content-type'] ?? '').toLowerCase().startsWith('application/json')) {
          return sendJSON(res, 415, { error: 'Content-Type must be application/json.' });
        }
        const gate = limiter.check(clientKey(req, trustProxy));
        if (!gate.allowed) return sendJSON(res, 429, { error: 'Too many plans. Try again shortly.' }, { 'retry-after': String(gate.retryAfterSec) });

        const body = await readJsonBody(req);
        const checked = validatePlanRequest(body, today());
        if (!checked.ok) return sendJSON(res, 422, { error: 'Please fix the highlighted fields.', fields: checked.errors });
        const result = await runPlan(checked.value, { advisor });
        return sendJSON(res, 200, result);
      }
      if (req.method === 'GET' || req.method === 'HEAD') return await serveStatic(req, res, pathname);
      return sendJSON(res, 405, { error: 'Method not allowed.' });
    } catch (err) {
      const status = err?.status ?? 500;
      if (status === 500) console.error('Unhandled error:', err);
      return sendJSON(res, status, { error: status === 500 ? 'Something went wrong on our side.' : err.message });
    }
  };
}

export function createApp(deps = {}) {
  return createServer(createHandler(deps));
}
