'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');

const {
  buildApk,
  checkToolchain,
  isValidPackage,
  derivePackage,
} = require('./lib/build');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 8 * 1024 * 1024;
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_ICON_BYTES = 3 * 1024 * 1024;
const ICON_DENSITIES = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
};

// Builds run sequentially to keep memory/CPU predictable.
let buildChain = Promise.resolve();
function enqueue(task) {
  const result = buildChain.then(task, task);
  buildChain = result.catch(() => {});
  return result;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(Object.assign(new Error('Request body too large'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function cleanText(s, maxLen) {
  return String(s || '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function normalizeUrl(raw) {
  let s = String(raw || '').trim();
  if (!s) return { error: 'URL is required' };
  if (s.length > 4096) return { error: 'URL is too long' };
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) {
    s = 'https://' + s;
  }
  let u;
  try {
    u = new URL(s);
  } catch (_) {
    return { error: 'Invalid URL' };
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    return { error: 'Only http:// and https:// URLs are supported' };
  }
  if (!u.hostname || !u.hostname.includes('.') && u.hostname !== 'localhost') {
    return { error: 'URL must contain a valid host name' };
  }
  return { url: u.toString(), host: u.hostname };
}

function parsePngDataUrl(value, label) {
  if (typeof value !== 'string') return { error: `${label} must be a PNG data URL` };
  const m = /^data:image\/png;base64,([A-Za-z0-9+/=\s]+)$/.exec(value);
  if (!m) return { error: `${label} must be a PNG data URL` };
  const buf = Buffer.from(m[1], 'base64');
  if (buf.length < 8 || buf[0] !== 0x89 || buf[1] !== 0x50 || buf[2] !== 0x4e || buf[3] !== 0x47) {
    return { error: `${label} is not a valid PNG image` };
  }
  if (buf.length > MAX_ICON_BYTES) return { error: `${label} is too large (max 3 MB)` };
  return { buffer: buf };
}

// Accepts either a single PNG data URL (used for every density) or an object
// keyed by density: { mdpi, hdpi, xhdpi, xxhdpi, xxxhdpi } of PNG data URLs.
// The web UI pre-resizes icons on a canvas, so no server-side image library is needed.
function parseIcons(icon) {
  if (icon == null) return { iconBuffers: null };
  if (typeof icon === 'string') {
    const r = parsePngDataUrl(icon, 'Icon');
    if (r.error) return r;
    const iconBuffers = {};
    for (const d of ICON_DENSITIES) iconBuffers[d] = r.buffer;
    return { iconBuffers };
  }
  if (typeof icon !== 'object' || Array.isArray(icon)) return { error: 'Invalid icon payload' };
  const iconBuffers = {};
  for (const d of ICON_DENSITIES) {
    if (!icon[d]) return { error: `Icon is missing the "${d}" variant` };
    const r = parsePngDataUrl(icon[d], `Icon (${d})`);
    if (r.error) return r;
    iconBuffers[d] = r.buffer;
  }
  return { iconBuffers };
}

function deriveAppName(input, mode, host) {
  let name = cleanText(input, 50);
  if (name) return name;
  if (mode === 'url' && host) {
    const base = host.replace(/^www\./, '').split('.')[0];
    name = base ? base.charAt(0).toUpperCase() + base.slice(1) + ' Web' : 'My Web App';
    return cleanText(name, 50);
  }
  return 'My Web App';
}

async function handleBuild(req, res) {
  let payload;
  try {
    const raw = await readBody(req, MAX_BODY);
    payload = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.status ? e.message : 'Invalid JSON body' });
  }
  if (!payload || typeof payload !== 'object') {
    return sendJson(res, 400, { error: 'Invalid request' });
  }

  const mode = payload.mode;
  if (mode !== 'url' && mode !== 'html') {
    return sendJson(res, 400, { error: 'mode must be "url" or "html"' });
  }

  let url = null;
  let host = null;
  let html = null;

  if (mode === 'url') {
    const r = normalizeUrl(payload.url);
    if (r.error) return sendJson(res, 400, { error: r.error });
    url = r.url;
    host = r.host;
  } else {
    if (typeof payload.html !== 'string' || payload.html.trim() === '') {
      return sendJson(res, 400, { error: 'HTML content is required' });
    }
    html = payload.html;
    if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
      return sendJson(res, 400, { error: 'HTML is too large (max 4 MB)' });
    }
  }

  const appName = deriveAppName(payload.appName, mode, host);

  let packageName;
  const rawPkg = typeof payload.packageName === 'string' ? payload.packageName.trim() : '';
  if (rawPkg) {
    if (!isValidPackage(rawPkg)) {
      return sendJson(res, 400, {
        error: 'Invalid package name (use lowercase like com.example.myapp, at least two segments, no Java keywords)',
      });
    }
    packageName = rawPkg;
  } else {
    packageName = derivePackage(appName, host);
  }

  const orientation = ['auto', 'portrait', 'landscape'].includes(payload.orientation)
    ? payload.orientation
    : 'auto';
  const fullscreen = payload.fullscreen === true;

  let iconBuffers = null;
  if (payload.icon != null) {
    const parsed = parseIcons(payload.icon);
    if (parsed.error) return sendJson(res, 400, { error: parsed.error });
    iconBuffers = parsed.iconBuffers;
  }

  try {
    const built = await enqueue(() => buildApk({
      mode,
      url,
      html,
      appName,
      packageName,
      orientation,
      fullscreen,
      iconBuffers,
    }));

    const meta = encodeURIComponent(JSON.stringify(built.meta));
    const asciiName = built.filename.replace(/[^a-zA-Z0-9._-]/g, '_');
    res.writeHead(200, {
      'Content-Type': 'application/vnd.android.package-archive',
      'Content-Length': built.buffer.length,
      'Content-Disposition': `attachment; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(built.filename)}`,
      'X-Apk-Meta': meta,
      'Cache-Control': 'no-store',
    });
    res.end(built.buffer);
  } catch (err) {
    console.error('[build error]', err && err.message ? err.message : err);
    const isValidation = err && err.userError;
    const tc = checkToolchain();
    const error = isValidation
      ? err.message
      : tc.ok
        ? 'APK build failed. Check the URL/HTML or server logs.'
        : `Build server is missing the Android toolchain (${tc.missing.join(', ')}). Serverless hosts like Vercel cannot compile APKs — run locally with "npm start" or deploy the included Dockerfile.`;
    sendJson(res, isValidation ? 400 : 500, {
      error,
      detail: process.env.NODE_ENV === 'development' ? String(err && err.stack || err) : undefined,
    });
  }
}

function serveStatic(req, res, pathname) {
  let rel = pathname === '/' ? '/index.html' : pathname;
  let decoded;
  try {
    decoded = decodeURIComponent(rel);
  } catch (_) {
    res.writeHead(400); res.end('Bad request'); return;
  }
  const filePath = path.normalize(path.join(PUBLIC_DIR, decoded));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }
  fs.stat(filePath, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Content-Length': st.size,
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    const pathname = u.pathname;

    if (req.method === 'GET' && pathname === '/api/health') {
      return sendJson(res, 200, { ok: true, toolchain: checkToolchain() });
    }
    if (req.method === 'POST' && pathname === '/api/build') {
      return await handleBuild(req, res);
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      return serveStatic(req, res, pathname);
    }
    sendJson(res, 405, { error: 'Method not allowed' });
  } catch (err) {
    console.error('[server error]', err);
    if (!res.headersSent) sendJson(res, 500, { error: 'Internal server error' });
    else res.end();
  }
});

server.listen(PORT, HOST, () => {
  const tc = checkToolchain();
  console.log(`Web2APK running at http://localhost:${PORT}`);
  if (!tc.ok) {
    console.warn('WARNING: missing toolchain components:', tc.missing.join(', '));
  }
});
