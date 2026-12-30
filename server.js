'use strict';

const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const net = require('net');

const {
  buildApk,
  checkToolchain,
  isValidPackage,
  derivePackage,
} = require('./lib/build');

const PORT = Number(process.env.PORT) || 8080;
const HOST = process.env.HOST || '0.0.0.0';
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_BODY = 12 * 1024 * 1024;
const MAX_HTML_BYTES = 4 * 1024 * 1024;
const MAX_ICON_BYTES = 3 * 1024 * 1024;
const MAX_CUSTOM_CSS_BYTES = 256 * 1024;
const MAX_CUSTOM_JS_BYTES = 512 * 1024;
const MAX_ASSETS = 100;
const MAX_ASSET_FILE_BYTES = 4 * 1024 * 1024;
const MAX_ASSET_TOTAL_BYTES = 6 * 1024 * 1024;
const ICON_DENSITIES = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];

const DESKTOP_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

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
let pendingBuilds = 0;
function enqueue(task, onQueued) {
  const ahead = pendingBuilds;
  pendingBuilds++;
  if (ahead > 0 && typeof onQueued === 'function') {
    try { onQueued(ahead); } catch (_) {}
  }
  const wrapped = () => Promise.resolve().then(task).finally(() => { pendingBuilds--; });
  const result = buildChain.then(wrapped, wrapped);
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

function parseHexColor(value, label, fallback) {
  if (value == null || String(value).trim() === '') return { color: fallback };
  let s = String(value).trim();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    s = '#' + s[1] + s[1] + s[2] + s[2] + s[3] + s[3];
  }
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) {
    return { error: `${label} must be a hex color like #4F46E5` };
  }
  return { color: s.toUpperCase() };
}

// Extra files bundled alongside assets/index.html (HTML mode).
function parseAssets(list) {
  if (list == null) return { assets: [] };
  if (!Array.isArray(list)) return { error: 'assets must be an array' };
  if (list.length > MAX_ASSETS) return { error: `Too many extra files (max ${MAX_ASSETS})` };

  const assets = [];
  const seen = new Set();
  let total = 0;

  for (const item of list) {
    if (!item || typeof item !== 'object') return { error: 'Invalid asset entry' };
    const rawPath = String(item.path || '').replace(/\\/g, '/').replace(/^\/+/, '');
    if (!rawPath) return { error: 'Each asset needs a path' };
    if (rawPath.length > 200) return { error: 'Asset path is too long' };
    if (/[\u0000-\u001f\u007f]/.test(rawPath)) return { error: 'Asset path contains invalid characters' };
    const parts = rawPath.split('/');
    if (parts.some((seg) => seg === '' || seg === '.' || seg === '..')) {
      return { error: `Invalid asset path: ${rawPath}` };
    }
    const lower = rawPath.toLowerCase();
    if (lower === 'index.html') {
      return { error: 'Asset path "index.html" is reserved for the main HTML document' };
    }
    const fileName = parts[parts.length - 1];
    if (fileName.toLowerCase().startsWith('_web2apk_')) {
      return { error: `Asset "${rawPath}" uses the reserved _web2apk_ prefix` };
    }
    if (seen.has(lower)) return { error: `Duplicate asset path: ${rawPath}` };

    const dataUrl = typeof item.dataUrl === 'string' ? item.dataUrl : '';
    const head = /^data:([a-zA-Z0-9.+/-]*)((?:;[^,]*)?),/.exec(dataUrl);
    if (!head) return { error: `Asset "${rawPath}" must be a data URL` };
    const meta = head[2] || '';
    const body = dataUrl.slice(head[0].length);
    let buf;
    if (/;base64/i.test(meta)) {
      const b64 = body.replace(/\s+/g, '');
      if (!/^[A-Za-z0-9+/]*={0,2}$/.test(b64)) {
        return { error: `Asset "${rawPath}" has invalid base64 data` };
      }
      buf = Buffer.from(b64, 'base64');
    } else {
      try {
        buf = Buffer.from(decodeURIComponent(body), 'utf8');
      } catch (_) {
        return { error: `Asset "${rawPath}" has invalid data URL encoding` };
      }
    }
    if (buf.length > MAX_ASSET_FILE_BYTES) {
      return { error: `Asset "${rawPath}" is too large (max 4 MB per file)` };
    }
    total += buf.length;
    if (total > MAX_ASSET_TOTAL_BYTES) {
      return { error: `Extra files are too large in total (max 6 MB)` };
    }
    seen.add(lower);
    assets.push({ path: rawPath, buffer: buf });
  }
  return { assets };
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

// ---------- SSRF-safe fetch for /api/inspect ----------

function isPrivateIp(ip) {
  if (net.isIPv4(ip)) {
    const p = ip.split('.').map(Number);
    if (p[0] === 0 || p[0] === 10 || p[0] === 127) return true;
    if (p[0] === 169 && p[1] === 254) return true;
    if (p[0] === 172 && p[1] >= 16 && p[1] <= 31) return true;
    if (p[0] === 192 && p[1] === 168) return true;
    if (p[0] === 192 && p[1] === 0 && (p[2] === 0 || p[2] === 2)) return true;
    if (p[0] === 198 && (p[1] === 18 || p[1] === 19)) return true;
    if (p[0] === 100 && p[1] >= 64 && p[1] <= 127) return true;
    if (p[0] >= 224) return true;
    return false;
  }
  if (net.isIPv6(ip)) {
    const low = ip.toLowerCase();
    if (low === '::' || low === '::1') return true;
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(low);
    if (mapped) return isPrivateIp(mapped[1]);
    const mappedHex = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(low);
    if (mappedHex) {
      const a = parseInt(mappedHex[1], 16);
      const b = parseInt(mappedHex[2], 16);
      const v4 = `${a >> 8}.${a & 255}.${b >> 8}.${b & 255}`;
      return isPrivateIp(v4);
    }
    if (/^f[cd]/.test(low)) return true;
    if (/^fe[89ab]/.test(low)) return true;
    if (/^ff/.test(low)) return true;
    return false;
  }
  return true;
}

function pinnedGet(u, addr, maxBytes, timeoutMs) {
  return new Promise((resolve, reject) => {
    const lib = u.protocol === 'https:' ? https : http;
    let settled = false;
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      if (err) reject(err); else resolve(val);
    };
    const req = lib.request({
      protocol: u.protocol,
      hostname: u.hostname,
      port: u.port || (u.protocol === 'https:' ? 443 : 80),
      path: u.pathname + u.search,
      method: 'GET',
      headers: {
        'User-Agent': DESKTOP_USER_AGENT,
        'Accept': 'text/html,application/xhtml+xml,image/avif,image/webp,image/png,image/jpeg,*/*;q=0.5',
        'Accept-Encoding': 'identity',
      },
      lookup: (hostname, options, cb) => {
        if (options && typeof options === 'object' && options.all) {
          cb(null, [{ address: addr.address, family: addr.family }]);
        } else {
          cb(null, addr.address, addr.family);
        }
      },
      timeout: timeoutMs,
      agent: false,
    }, (res) => {
      const status = res.statusCode || 0;
      if (status >= 300 && status < 400 && res.headers.location) {
        res.resume();
        finish(null, { redirect: res.headers.location, status });
        return;
      }
      if (status !== 200) {
        res.resume();
        finish(Object.assign(new Error(`Site returned HTTP ${status}`), { status: 400 }));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          try { res.destroy(); } catch (_) {}
          try { req.destroy(); } catch (_) {}
          finish(null, { body: Buffer.concat(chunks), headers: res.headers, truncated: true, status });
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        if (!settled) finish(null, { body: Buffer.concat(chunks), headers: res.headers, truncated: false, status });
      });
      res.on('error', (e) => finish(e));
    });
    req.on('timeout', () => {
      req.destroy(Object.assign(new Error('Request timed out'), { status: 504 }));
    });
    req.on('error', (e) => finish(e));
    req.end();
  });
}

async function safeGet(startUrl, { maxBytes, timeoutMs }) {
  const allowPrivate = process.env.WEB2APK_ALLOW_PRIVATE === '1';
  let current = startUrl;
  for (let hop = 0; hop <= 4; hop++) {
    let u;
    try {
      u = new URL(current);
    } catch (_) {
      throw Object.assign(new Error('Invalid URL'), { status: 400 });
    }
    if (u.protocol !== 'http:' && u.protocol !== 'https:') {
      throw Object.assign(new Error('Only http:// and https:// URLs are supported'), { status: 400 });
    }
    let addrs;
    try {
      addrs = await dns.promises.lookup(u.hostname, { all: true, verbatim: true });
    } catch (_) {
      throw Object.assign(new Error(`Could not resolve host: ${u.hostname}`), { status: 400 });
    }
    const usable = (addrs || []).filter((a) => allowPrivate || !isPrivateIp(a.address));
    if (!usable.length) {
      throw Object.assign(new Error('Refusing to fetch a private or internal address'), { status: 400 });
    }
    const r = await pinnedGet(u, usable[0], maxBytes, timeoutMs);
    if (r.redirect) {
      if (hop === 4) throw Object.assign(new Error('Too many redirects'), { status: 400 });
      try {
        current = new URL(r.redirect, current).toString();
      } catch (_) {
        throw Object.assign(new Error('Invalid redirect'), { status: 400 });
      }
      continue;
    }
    return { body: r.body, headers: r.headers, url: current, truncated: r.truncated };
  }
  throw Object.assign(new Error('Too many redirects'), { status: 400 });
}

function decodeHtmlEntities(s) {
  return String(s)
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch (_) { return ''; }
    })
    .replace(/&#(\d+);/g, (_, d) => {
      try { return String.fromCodePoint(parseInt(d, 10)); } catch (_) { return ''; }
    })
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&');
}

function parseTagAttrs(tag) {
  const attrs = {};
  const re = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+))/g;
  let m;
  while ((m = re.exec(tag))) {
    attrs[m[1].toLowerCase()] = m[3] != null ? m[3] : m[4] != null ? m[4] : m[5];
  }
  return attrs;
}

function parseHtmlInfo(html) {
  const info = { title: '', description: '', icons: [] };
  const titleMatch = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(html);
  if (titleMatch) info.title = titleMatch[1];

  let ogTitle = '';
  const metaRe = /<meta\b[^>]*>/gi;
  let mm;
  while ((mm = metaRe.exec(html))) {
    const a = parseTagAttrs(mm[0]);
    const key = String(a.property || a.name || '').toLowerCase();
    const val = a.content || '';
    if (!val) continue;
    if (key === 'og:title' || key === 'twitter:title') { if (!ogTitle) ogTitle = val; }
    else if (key === 'description' || key === 'og:description' || key === 'twitter:description') {
      if (!info.description) info.description = val;
    }
  }
  if (!info.title && ogTitle) info.title = ogTitle;

  const candidates = [];
  const linkRe = /<link\b[^>]*>/gi;
  let lm;
  while ((lm = linkRe.exec(html))) {
    const a = parseTagAttrs(lm[0]);
    const rel = String(a.rel || '').toLowerCase();
    const href = a.href || '';
    if (!href) continue;
    let score = -1;
    if (rel.split(/\s+/).includes('apple-touch-icon') || rel.split(/\s+/).includes('apple-touch-icon-precomposed')) {
      score = 2000;
    } else if (rel.split(/\s+/).includes('icon')) {
      score = 1000;
    }
    if (score < 0) continue;
    const sizes = /(\d+)x(\d+)/i.exec(a.sizes || '');
    if (sizes) score += Math.min(512, parseInt(sizes[1], 10));
    candidates.push({ href, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const seen = new Set();
  for (const c of candidates) {
    if (seen.has(c.href)) continue;
    seen.add(c.href);
    info.icons.push(c.href);
  }
  return info;
}

const MAX_FETCHED_ICON_BYTES = Math.floor(2.5 * 1024 * 1024);

async function fetchIconDataUrl(iconUrl) {
  try {
    const r = await safeGet(iconUrl, { maxBytes: MAX_FETCHED_ICON_BYTES, timeoutMs: 6000 });
    if (r.truncated || !r.body || r.body.length < 12) return null;
    const b = r.body;
    let mime = null;
    if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) mime = 'image/png';
    else if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) mime = 'image/jpeg';
    else if (b.slice(0, 4).toString('ascii') === 'RIFF' && b.slice(8, 12).toString('ascii') === 'WEBP') mime = 'image/webp';
    if (!mime) return null;
    return `data:${mime};base64,${b.toString('base64')}`;
  } catch (_) {
    return null;
  }
}

async function handleInspect(req, res) {
  let payload;
  try {
    const raw = await readBody(req, 64 * 1024);
    payload = JSON.parse(raw.toString('utf8'));
  } catch (e) {
    return sendJson(res, e.status || 400, { error: e.status ? e.message : 'Invalid JSON body' });
  }
  if (!payload || typeof payload !== 'object') {
    return sendJson(res, 400, { error: 'Invalid request' });
  }
  const norm = normalizeUrl(payload.url);
  if (norm.error) return sendJson(res, 400, { error: norm.error });

  try {
    const page = await safeGet(norm.url, { maxBytes: 1024 * 1024, timeoutMs: 8000 });
    const html = page.body.toString('utf8');
    const info = parseHtmlInfo(html);

    const title = cleanText(decodeHtmlEntities(info.title || ''), 80);
    const description = cleanText(decodeHtmlEntities(info.description || ''), 300);

    let icon = null;
    for (const href of info.icons.slice(0, 3)) {
      let abs;
      try { abs = new URL(href, page.url).toString(); } catch (_) { continue; }
      if (!/^https?:/i.test(abs)) continue;
      icon = await fetchIconDataUrl(abs);
      if (icon) break;
    }

    let fallbackTitle = '';
    try {
      fallbackTitle = new URL(page.url).hostname.replace(/^www\./, '');
    } catch (_) {}

    return sendJson(res, 200, {
      ok: true,
      url: page.url,
      title: title || fallbackTitle,
      description,
      icon,
    });
  } catch (err) {
    return sendJson(res, err.status || 502, { error: err.message || 'Could not fetch that page' });
  }
}

// ---------- build ----------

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

  const stream = payload.stream === true;
  const fail = (status, error) => {
    if (stream) {
      const line = JSON.stringify({ type: 'error', error }) + '\n';
      if (!res.headersSent) {
        res.writeHead(status, {
          'Content-Type': 'application/x-ndjson; charset=utf-8',
          'Cache-Control': 'no-store',
        });
      }
      if (!res.writableEnded) res.end(line);
      return;
    }
    sendJson(res, status, { error });
  };

  let url = null;
  let host = null;
  let html = null;

  if (mode === 'url') {
    const r = normalizeUrl(payload.url);
    if (r.error) return fail(400, r.error);
    url = r.url;
    host = r.host;
  } else {
    if (typeof payload.html !== 'string' || payload.html.trim() === '') {
      return fail(400, 'HTML content is required');
    }
    html = payload.html;
    if (Buffer.byteLength(html, 'utf8') > MAX_HTML_BYTES) {
      return fail(400, 'HTML is too large (max 4 MB)');
    }
  }

  const appName = deriveAppName(payload.appName, mode, host);

  let packageName;
  const rawPkg = typeof payload.packageName === 'string' ? payload.packageName.trim() : '';
  if (rawPkg) {
    if (!isValidPackage(rawPkg)) {
      return fail(400, 'Invalid package name (use lowercase like com.example.myapp, at least two segments, no Java keywords)');
    }
    packageName = rawPkg;
  } else {
    packageName = derivePackage(appName, host);
  }

  const orientation = ['auto', 'portrait', 'landscape'].includes(payload.orientation)
    ? payload.orientation
    : 'auto';
  const fullscreen = payload.fullscreen === true;

  // ---- Advanced options ----
  let versionName = '1.0';
  if (payload.versionName != null && String(payload.versionName).trim() !== '') {
    const v = String(payload.versionName).trim();
    if (!/^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/.test(v)) {
      return fail(400, 'Invalid version name (e.g. 1.0.0 — max 40 chars: letters, digits, . _ + -)');
    }
    versionName = v;
  }
  let versionCode = 1;
  if (payload.versionCode != null && String(payload.versionCode).trim() !== '') {
    const n = Number(payload.versionCode);
    if (!Number.isInteger(n) || n < 1 || n > 2100000000) {
      return fail(400, 'Version code must be a whole number between 1 and 2100000000');
    }
    versionCode = n;
  }

  const uaMode = ['default', 'desktop', 'custom'].includes(payload.userAgent) ? payload.userAgent : 'default';
  let customUserAgent = '';
  if (uaMode === 'custom') {
    customUserAgent = cleanText(payload.customUserAgent, 500);
    if (!customUserAgent) return fail(400, 'Enter a custom user agent string');
  }

  const javascript = payload.javascript !== false;
  const keepInApp = payload.keepInApp !== false;
  const allowMediaPermissions = payload.allowMediaPermissions === true;
  const keepScreenOn = payload.keepScreenOn === true;
  const splash = payload.splash === true;

  const sb = parseHexColor(payload.statusBarColor, 'Status bar color', '#4F46E5');
  if (sb.error) return fail(400, sb.error);
  const sp = parseHexColor(payload.splashColor, 'Splash background color', '#FFFFFF');
  if (sp.error) return fail(400, sp.error);

  let customCss = '';
  if (payload.customCss != null) {
    if (typeof payload.customCss !== 'string') return fail(400, 'Custom CSS must be text');
    if (Buffer.byteLength(payload.customCss, 'utf8') > MAX_CUSTOM_CSS_BYTES) {
      return fail(400, 'Custom CSS is too large (max 256 KB)');
    }
    customCss = payload.customCss;
  }
  let customJs = '';
  if (payload.customJs != null) {
    if (typeof payload.customJs !== 'string') return fail(400, 'Custom JS must be text');
    if (Buffer.byteLength(payload.customJs, 'utf8') > MAX_CUSTOM_JS_BYTES) {
      return fail(400, 'Custom JS is too large (max 512 KB)');
    }
    customJs = payload.customJs;
  }

  let assets = [];
  if (payload.assets != null) {
    if (mode !== 'html') return fail(400, 'Extra files are only supported in HTML mode');
    const parsedAssets = parseAssets(payload.assets);
    if (parsedAssets.error) return fail(400, parsedAssets.error);
    assets = parsedAssets.assets;
  }

  let iconBuffers = null;
  if (payload.icon != null) {
    const parsed = parseIcons(payload.icon);
    if (parsed.error) return fail(400, parsed.error);
    iconBuffers = parsed.iconBuffers;
  }

  const opts = {
    mode,
    url,
    html,
    appName,
    packageName,
    orientation,
    fullscreen,
    iconBuffers,
    versionName,
    versionCode,
    userAgent: uaMode,
    customUserAgent,
    javascript,
    keepInApp,
    allowMediaPermissions,
    keepScreenOn,
    splash,
    splashColor: sp.color,
    statusBarColor: sb.color,
    customJs,
    customCss,
    assets,
  };

  const writeLine = (obj) => {
    if (res.writableEnded) return;
    try {
      res.write(JSON.stringify(obj) + '\n');
    } catch (_) {}
  };

  if (stream) {
    res.writeHead(200, {
      'Content-Type': 'application/x-ndjson; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
    });
  }

  try {
    const built = await enqueue(
      () => buildApk(opts, (stepName) => {
        if (stream) writeLine({ type: 'progress', step: stepName });
      }),
      (ahead) => {
        if (stream) writeLine({ type: 'queued', ahead });
      }
    );

    if (stream) {
      writeLine({
        type: 'done',
        meta: built.meta,
        filename: built.filename,
        apk: built.buffer.toString('base64'),
      });
      res.end();
      return;
    }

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
    if (stream) {
      writeLine({ type: 'error', error });
      if (!res.writableEnded) res.end();
      return;
    }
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
    if (req.method === 'POST' && pathname === '/api/inspect') {
      return await handleInspect(req, res);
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
