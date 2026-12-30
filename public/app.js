'use strict';

(() => {
  const $ = (id) => document.getElementById(id);

  const els = {
    tabs: Array.from(document.querySelectorAll('.tab')),
    panelUrl: $('panel-url'),
    panelHtml: $('panel-html'),
    url: $('url'),
    fetchInfoBtn: $('fetch-info-btn'),
    fetchInfoText: $('fetch-info-text'),
    html: $('html'),
    charCount: $('char-count'),
    htmlFile: $('html-file'),
    loadHtmlBtn: $('load-html-btn'),
    htmlDrop: $('html-drop'),
    assetsFilesBtn: $('assets-files-btn'),
    assetsFolderBtn: $('assets-folder-btn'),
    assetsFiles: $('assets-files'),
    assetsFolder: $('assets-folder'),
    assetList: $('asset-list'),
    assetSummary: $('asset-summary'),
    appName: $('appName'),
    packageName: $('packageName'),
    orientation: $('orientation'),
    fullscreen: $('fullscreen'),
    iconBtn: $('icon-btn'),
    iconClear: $('icon-clear'),
    iconFile: $('icon-file'),
    iconPreview: $('icon-preview'),
    versionName: $('versionName'),
    versionCode: $('versionCode'),
    userAgent: $('userAgent'),
    customUaField: $('custom-ua-field'),
    customUserAgent: $('customUserAgent'),
    statusBarColor: $('statusBarColor'),
    statusBarColorValue: $('statusBarColorValue'),
    splashColor: $('splashColor'),
    splashColorValue: $('splashColorValue'),
    javascript: $('javascript'),
    keepInApp: $('keepInApp'),
    keepScreenOn: $('keepScreenOn'),
    splash: $('splash'),
    allowMediaPermissions: $('allowMediaPermissions'),
    customCss: $('customCss'),
    customJs: $('customJs'),
    form: $('form'),
    buildBtn: $('build-btn'),
    btnText: $('btn-text'),
    btnArrow: $('btn-arrow'),
    btnSpinner: $('btn-spinner'),
    progress: $('progress'),
    progressTitle: $('progress-title'),
    progressState: $('progress-state'),
    progressSteps: $('progress-steps'),
    errorBox: $('error-box'),
    errorText: $('error-text'),
    serverWarning: $('server-warning'),
    serverWarningText: $('server-warning-text'),
    result: $('result'),
    resultFile: $('result-file'),
    metaGrid: $('meta-grid'),
    downloadBtn: $('download-btn'),
  };

  const state = {
    mode: 'url',
    iconDensities: null,
    assets: new Map(),
    building: false,
    fetchingInfo: false,
    objectUrl: null,
  };

  const DEFAULT_ICON_SVG = els.iconPreview.innerHTML;
  const MAX_ICON_BYTES = 3 * 1024 * 1024;
  const ICON_DENSITIES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };
  const MAX_ASSETS = 100;
  const MAX_ASSET_TOTAL = 6 * 1024 * 1024;

  const STEPS = [
    ['prepare', 'Prepare project'],
    ['resources', 'Compile resources'],
    ['java', 'Compile Java'],
    ['dex', 'Convert to DEX'],
    ['package', 'Package APK'],
    ['align', 'Align APK'],
    ['sign', 'Sign APK'],
    ['done', 'Ready'],
  ];

  // ---------- helpers ----------

  function slugify(name) {
    const s = String(name || '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, ' ')
      .trim()
      .replace(/\s+/g, '-');
    return s || 'app';
  }

  function hostFromUrl(raw) {
    let s = String(raw || '').trim();
    if (!s) return '';
    if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(s)) s = 'https://' + s;
    try {
      const u = new URL(s);
      if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
      return u.hostname || '';
    } catch (_) {
      return '';
    }
  }

  function derivePackage(appName, host) {
    let base = String(host || '')
      .toLowerCase()
      .replace(/^www\./, '')
      .split('.')[0]
      .replace(/[^a-z0-9]+/g, '');
    if (base) {
      base = base.slice(0, 28);
      if (/^[0-9]/.test(base)) base = 'app' + base;
    } else {
      base = String(appName || '')
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '');
      if (!base) base = 'app';
      base = base.slice(0, 28);
      if (/^[0-9]/.test(base)) base = 'app' + base;
    }
    return 'com.web2apk.' + base;
  }

  function formatBytes(n) {
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + ' KB';
    return (n / (1024 * 1024)).toFixed(2) + ' MB';
  }

  function titleFromFilename(fn) {
    return String(fn || '')
      .replace(/\.(html?|xhtml)$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/\b\w/g, (c) => c.toUpperCase())
      .slice(0, 50);
  }

  function showError(msg) {
    els.errorText.textContent = msg;
    els.errorBox.classList.remove('hidden');
  }

  function clearError() {
    els.errorBox.classList.add('hidden');
    els.errorText.textContent = '';
  }

  function setLoading(loading) {
    state.building = loading;
    els.buildBtn.disabled = loading;
    els.btnText.textContent = loading ? 'Building APK…' : 'Generate APK';
    els.btnArrow.classList.toggle('hidden', loading);
    els.btnSpinner.classList.toggle('hidden', !loading);
  }

  // ---------- field suggestions ----------

  function refreshPlaceholders() {
    const host = state.mode === 'url' ? hostFromUrl(els.url.value) : '';
    let suggestedName = '';
    if (state.mode === 'url' && host) {
      const base = host.replace(/^www\./, '').split('.')[0];
      suggestedName = base ? base.charAt(0).toUpperCase() + base.slice(1) + ' Web' : 'My Web App';
    }
    els.appName.placeholder = suggestedName || 'My Web App';
    els.packageName.placeholder = derivePackage(els.appName.value.trim() || suggestedName, host);
  }

  // ---------- tabs ----------

  function setMode(mode) {
    state.mode = mode;
    els.tabs.forEach((t) => {
      const active = t.dataset.mode === mode;
      t.classList.toggle('active', active);
      t.setAttribute('aria-selected', active ? 'true' : 'false');
    });
    els.panelUrl.classList.toggle('hidden', mode !== 'url');
    els.panelHtml.classList.toggle('hidden', mode !== 'html');
    refreshPlaceholders();
  }

  els.tabs.forEach((tab) => {
    tab.addEventListener('click', () => setMode(tab.dataset.mode));
  });

  // ---------- HTML panel ----------

  function updateCharCount() {
    const n = els.html.value.length;
    els.charCount.textContent = n.toLocaleString() + (n === 1 ? ' char' : ' chars');
  }

  function loadHtmlFile(file, suggestedTitle) {
    if (!file) return;
    const okType = /\.html?$/i.test(file.name) || file.type === 'text/html';
    if (!okType) {
      showError('Please choose an .html or .htm file.');
      return;
    }
    if (file.size > 4 * 1024 * 1024) {
      showError('HTML file is too large (max 4 MB).');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      els.html.value = String(reader.result || '');
      updateCharCount();
      clearError();
      if (!els.appName.value.trim()) {
        const t = suggestedTitle || titleFromFilename(file.name);
        if (t) {
          els.appName.value = t;
          refreshPlaceholders();
        }
      }
    };
    reader.onerror = () => showError('Could not read that file.');
    reader.readAsText(file);
  }

  els.loadHtmlBtn.addEventListener('click', () => els.htmlFile.click());
  els.htmlFile.addEventListener('change', () => {
    loadHtmlFile(els.htmlFile.files[0]);
    els.htmlFile.value = '';
  });

  els.html.addEventListener('input', updateCharCount);

  // Drag & drop .html onto the textarea area
  let dragDepth = 0;
  els.htmlDrop.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    els.htmlDrop.classList.add('dragover');
  });
  els.htmlDrop.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  els.htmlDrop.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) els.htmlDrop.classList.remove('dragover');
  });
  els.htmlDrop.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    els.htmlDrop.classList.remove('dragover');
    const dt = e.dataTransfer;
    if (!dt) return;
    const files = Array.from(dt.files || []);
    const main = files.find((f) => /\.html?$/i.test(f.name) || f.type === 'text/html');
    loadHtmlFile(main || files[0]);
    // Any other dropped files become extra assets.
    const extras = files.filter((f) => f !== main);
    if (extras.length) addAssetFiles(extras, false);
  });

  // ---------- extra assets (HTML mode) ----------

  function currentAssetBytes() {
    let total = 0;
    for (const f of state.assets.values()) total += f.size;
    return total;
  }

  function renderAssets() {
    els.assetList.innerHTML = '';
    if (!state.assets.size) {
      els.assetList.classList.add('hidden');
      els.assetSummary.classList.add('hidden');
      return;
    }
    const entries = Array.from(state.assets.entries()).sort((a, b) => a[0].localeCompare(b[0]));
    let total = 0;
    for (const [p, file] of entries) {
      total += file.size;
      const li = document.createElement('li');
      const pathEl = document.createElement('span');
      pathEl.className = 'asset-path';
      pathEl.textContent = p;
      pathEl.title = p;
      const sizeEl = document.createElement('span');
      sizeEl.className = 'asset-size';
      sizeEl.textContent = formatBytes(file.size);
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'asset-remove';
      rm.title = 'Remove ' + p;
      rm.setAttribute('aria-label', 'Remove ' + p);
      rm.textContent = '\u00d7';
      rm.addEventListener('click', () => {
        state.assets.delete(p);
        renderAssets();
      });
      li.append(pathEl, sizeEl, rm);
      els.assetList.appendChild(li);
    }
    els.assetList.classList.remove('hidden');
    els.assetSummary.classList.remove('hidden');
    els.assetSummary.textContent =
      entries.length + (entries.length === 1 ? ' file' : ' files') +
      ' \u00b7 ' + formatBytes(total) + ' bundled next to index.html';
  }

  function addAssetFiles(fileList, fromFolder) {
    const files = Array.from(fileList || []);
    let skipped = 0;
    let total = currentAssetBytes();
    for (const f of files) {
      let p = fromFolder && f.webkitRelativePath
        ? f.webkitRelativePath.split('/').slice(1).join('/')
        : f.name;
      p = String(p || f.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
      if (!p) continue;
      if (p.toLowerCase() === 'index.html') {
        if (fromFolder) {
          const folder = f.webkitRelativePath ? f.webkitRelativePath.split('/')[0] : '';
          loadHtmlFile(f, titleFromFilename(folder || f.name));
        }
        continue;
      }
      const existing = state.assets.get(p);
      if (!existing && state.assets.size >= MAX_ASSETS) { skipped++; continue; }
      const prev = existing ? existing.size : 0;
      if (total - prev + f.size > MAX_ASSET_TOTAL) { skipped++; continue; }
      total = total - prev + f.size;
      state.assets.set(p, f);
    }
    renderAssets();
    if (skipped) {
      showError('Skipped ' + skipped + ' file(s): limit is ' + MAX_ASSETS + ' files and ' + formatBytes(MAX_ASSET_TOTAL) + ' total.');
    } else {
      clearError();
    }
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error('Could not read ' + file.name));
      reader.readAsDataURL(file);
    });
  }

  async function collectAssets() {
    const out = [];
    for (const [p, file] of state.assets.entries()) {
      out.push({ path: p, dataUrl: await fileToDataUrl(file) });
    }
    return out;
  }

  els.assetsFilesBtn.addEventListener('click', () => els.assetsFiles.click());
  els.assetsFiles.addEventListener('change', () => {
    addAssetFiles(els.assetsFiles.files, false);
    els.assetsFiles.value = '';
  });
  els.assetsFolderBtn.addEventListener('click', () => els.assetsFolder.click());
  els.assetsFolder.addEventListener('change', () => {
    addAssetFiles(els.assetsFolder.files, true);
    els.assetsFolder.value = '';
  });

  // ---------- icon ----------

  function applyIconImage(img) {
    const side = Math.min(img.naturalWidth, img.naturalHeight);
    if (!side) throw new Error('empty image');
    const sx = (img.naturalWidth - side) / 2;
    const sy = (img.naturalHeight - side) / 2;
    const master = document.createElement('canvas');
    master.width = 512;
    master.height = 512;
    const mctx = master.getContext('2d');
    mctx.imageSmoothingEnabled = true;
    mctx.imageSmoothingQuality = 'high';
    mctx.drawImage(img, sx, sy, side, side, 0, 0, 512, 512);

    const densities = {};
    for (const [density, size] of Object.entries(ICON_DENSITIES)) {
      const c = document.createElement('canvas');
      c.width = size;
      c.height = size;
      const ctx = c.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(master, 0, 0, 512, 512, 0, 0, size, size);
      densities[density] = c.toDataURL('image/png');
    }
    state.iconDensities = densities;

    els.iconPreview.innerHTML = '';
    const preview = document.createElement('img');
    preview.alt = 'App icon preview';
    preview.src = densities.xxxhdpi;
    els.iconPreview.appendChild(preview);
    els.iconClear.classList.remove('hidden');
  }

  function processIconSrc(src, revoke) {
    const img = new Image();
    img.onload = () => {
      try {
        applyIconImage(img);
        clearError();
      } catch (_) {
        showError('Could not process that image. Try a square PNG or JPG.');
      } finally {
        if (revoke) URL.revokeObjectURL(src);
      }
    };
    img.onerror = () => {
      if (revoke) URL.revokeObjectURL(src);
      showError('Could not read that image. Try a PNG or JPG file.');
    };
    img.src = src;
  }

  els.iconBtn.addEventListener('click', () => els.iconFile.click());

  els.iconFile.addEventListener('change', () => {
    const file = els.iconFile.files[0];
    els.iconFile.value = '';
    if (!file) return;
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      showError('Icon must be a PNG, JPG or WebP image.');
      return;
    }
    if (file.size > MAX_ICON_BYTES) {
      showError('Icon must be smaller than 3 MB.');
      return;
    }
    // Icons are center-cropped and resized to each launcher density on a
    // canvas in the browser, so the server needs no image library (Pillow etc.).
    processIconSrc(URL.createObjectURL(file), true);
  });

  els.iconClear.addEventListener('click', () => {
    state.iconDensities = null;
    els.iconPreview.innerHTML = DEFAULT_ICON_SVG;
    els.iconClear.classList.add('hidden');
  });

  // ---------- fetch site info (title + icon) ----------

  els.fetchInfoBtn.addEventListener('click', async () => {
    if (state.fetchingInfo) return;
    const u = els.url.value.trim();
    if (!u) {
      showError('Enter a website URL first, then Fetch info can auto-fill the app name and icon.');
      els.url.focus();
      return;
    }
    state.fetchingInfo = true;
    els.fetchInfoBtn.disabled = true;
    els.fetchInfoText.textContent = 'Fetching\u2026';
    try {
      const res = await fetch('/api/inspect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ url: u }),
      });
      let data = {};
      try { data = await res.json(); } catch (_) {}
      if (!res.ok || !data.ok) throw new Error((data && data.error) || 'Could not fetch site info.');
      let filled = false;
      if (data.title && !els.appName.value.trim()) {
        els.appName.value = data.title.slice(0, 50);
        refreshPlaceholders();
        filled = true;
      }
      if (data.icon) {
        processIconSrc(data.icon, false);
        filled = true;
      }
      if (filled) clearError();
      els.fetchInfoText.textContent = filled ? 'Fetched' : 'Nothing found';
    } catch (err) {
      els.fetchInfoText.textContent = 'Fetch info';
      showError(err && err.message ? err.message : 'Could not fetch site info.');
    } finally {
      state.fetchingInfo = false;
      els.fetchInfoBtn.disabled = false;
      setTimeout(() => {
        if (!state.fetchingInfo) els.fetchInfoText.textContent = 'Fetch info';
      }, 1800);
    }
  });

  // ---------- advanced inputs ----------

  function syncUserAgentField() {
    els.customUaField.classList.toggle('hidden', els.userAgent.value !== 'custom');
  }
  els.userAgent.addEventListener('change', syncUserAgentField);

  function syncColorLabel(input, label) {
    label.textContent = input.value.toUpperCase();
  }
  els.statusBarColor.addEventListener('input', () => syncColorLabel(els.statusBarColor, els.statusBarColorValue));
  els.splashColor.addEventListener('input', () => syncColorLabel(els.splashColor, els.splashColorValue));

  // ---------- build progress ----------

  function resetProgress() {
    els.progressSteps.innerHTML = '';
    for (const [key, label] of STEPS) {
      const li = document.createElement('li');
      li.dataset.step = key;
      li.textContent = label;
      els.progressSteps.appendChild(li);
    }
    els.progressTitle.textContent = 'Building APK\u2026';
    els.progressState.textContent = '';
    els.progress.classList.remove('hidden');
  }

  function setProgressStep(step) {
    const idx = STEPS.findIndex(([k]) => k === step);
    if (idx < 0) return;
    Array.from(els.progressSteps.children).forEach((li, i) => {
      li.classList.remove('active');
      li.classList.toggle('done', i <= idx);
      if (i === idx && step !== 'done') li.classList.add('active');
    });
    if (step === 'done') els.progressTitle.textContent = 'APK ready';
  }

  function failProgress() {
    const items = Array.from(els.progressSteps.children);
    if (!items.length) return;
    const active = items.find((li) => li.classList.contains('active'));
    if (active) {
      active.classList.remove('active');
      active.classList.add('failed');
    } else {
      const next = items.find((li) => !li.classList.contains('done'));
      if (next) next.classList.add('failed');
    }
    els.progressTitle.textContent = 'Build failed';
    els.progressState.textContent = '';
  }

  // ---------- result ----------

  function filenameFromDisposition(cd) {
    if (!cd) return null;
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    if (star) {
      try { return decodeURIComponent(star[1]); } catch (_) {}
    }
    const plain = /filename="?([^";]+)"?/i.exec(cd);
    return plain ? plain[1] : null;
  }

  function renderResult(meta, filename, blob) {
    if (state.objectUrl) URL.revokeObjectURL(state.objectUrl);
    state.objectUrl = URL.createObjectURL(blob);

    els.resultFile.textContent = filename;
    els.downloadBtn.href = state.objectUrl;
    els.downloadBtn.download = filename;

    const rows = [
      ['Package', meta.packageName || '\u2014', true],
      ['Version', (meta.versionName || '1.0') + ' (' + (meta.versionCode != null ? meta.versionCode : 1) + ')', false],
      ['Size', formatBytes(meta.size || blob.size), false],
      ['Android', '7.0+ (API ' + (meta.minSdk || 24) + ')', false],
      ['SHA-256', (meta.sha256 || '').slice(0, 12) + (meta.sha256 ? '\u2026' : ''), true],
    ];
    els.metaGrid.innerHTML = '';
    for (const [label, value, mono] of rows) {
      const box = document.createElement('div');
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      if (mono) dd.classList.add('mono');
      if (label === 'SHA-256' && meta.sha256) dd.title = meta.sha256;
      if (label === 'Package') dd.title = value;
      box.append(dt, dd);
      els.metaGrid.appendChild(box);
    }

    els.result.classList.remove('hidden');
    els.result.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  // ---------- streamed build response ----------

  async function readBuildStream(res) {
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buf = '';
    let final = null;
    let streamError = null;

    const handleLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let msg;
      try { msg = JSON.parse(trimmed); } catch (_) { return; }
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'queued') {
        els.progressState.textContent =
          msg.ahead + (msg.ahead === 1 ? ' build ahead \u2014 queued' : ' builds ahead \u2014 queued');
      } else if (msg.type === 'progress') {
        els.progressState.textContent = '';
        setProgressStep(msg.step);
      } else if (msg.type === 'done') {
        final = msg;
      } else if (msg.type === 'error') {
        streamError = msg.error || 'Build failed';
      }
    };

    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
        let idx;
        while ((idx = buf.indexOf('\n')) >= 0) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
      }
      buf += decoder.decode();
      if (buf.trim()) handleLine(buf);
    } catch (_) {
      throw new Error('Connection to the build server was interrupted.');
    }

    if (streamError) throw new Error(streamError);
    if (!final || !final.apk) throw new Error('Build finished without an APK.');

    let bin;
    try { bin = atob(final.apk); } catch (_) { throw new Error('Received a corrupt APK payload.'); }
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const blob = new Blob([bytes], { type: 'application/vnd.android.package-archive' });
    const meta = final.meta || {};
    const filename = final.filename || (slugify(meta.appName || 'app') + '.apk');
    return { meta, filename, blob };
  }

  // ---------- submit ----------

  els.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.building) return;

    clearError();
    els.result.classList.add('hidden');
    els.progress.classList.add('hidden');

    const mode = state.mode;
    const payload = {
      mode,
      stream: true,
      appName: els.appName.value.trim(),
      packageName: els.packageName.value.trim(),
      orientation: els.orientation.value,
      fullscreen: els.fullscreen.checked,
      versionName: els.versionName.value.trim(),
      userAgent: els.userAgent.value,
      javascript: els.javascript.checked,
      keepInApp: els.keepInApp.checked,
      allowMediaPermissions: els.allowMediaPermissions.checked,
      keepScreenOn: els.keepScreenOn.checked,
      splash: els.splash.checked,
      splashColor: els.splashColor.value,
      statusBarColor: els.statusBarColor.value,
    };

    const vc = els.versionCode.value.trim();
    if (vc) {
      if (!/^\d+$/.test(vc)) {
        showError('Version code must be a whole number (for example 1).');
        els.versionCode.focus();
        return;
      }
      payload.versionCode = Number(vc);
    }
    if (payload.userAgent === 'custom') {
      const cua = els.customUserAgent.value.trim();
      if (!cua) {
        showError('Enter a custom user agent string, or choose another user agent option.');
        els.customUserAgent.focus();
        return;
      }
      payload.customUserAgent = cua;
    }
    if (els.customCss.value.trim()) payload.customCss = els.customCss.value;
    if (els.customJs.value.trim()) payload.customJs = els.customJs.value;

    if (mode === 'url') {
      const u = els.url.value.trim();
      if (!u) {
        showError('Enter a website URL first (for example https://example.com).');
        els.url.focus();
        return;
      }
      payload.url = u;
    } else {
      const h = els.html.value;
      if (!h.trim()) {
        showError('Paste some HTML code or load an .html file first.');
        els.html.focus();
        return;
      }
      payload.html = h;
      if (state.assets.size) {
        try {
          payload.assets = await collectAssets();
        } catch (_) {
          showError('Could not read one of the extra files.');
          return;
        }
      }
    }

    if (state.iconDensities) payload.icon = state.iconDensities;

    setLoading(true);
    resetProgress();
    try {
      const res = await fetch('/api/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      const ct = res.headers.get('content-type') || '';
      let meta = {};
      let filename = '';
      let blob = null;

      if (ct.includes('ndjson') && res.body && res.body.getReader) {
        ({ meta, filename, blob } = await readBuildStream(res));
      } else if (!res.ok) {
        let msg = 'Build failed (HTTP ' + res.status + ')';
        try {
          const data = await res.json();
          if (data && data.error) msg = data.error;
        } catch (_) {}
        throw new Error(msg);
      } else {
        // Fallback for servers without streaming support.
        blob = await res.blob();
        const rawMeta = res.headers.get('X-Apk-Meta');
        if (rawMeta) {
          try { meta = JSON.parse(decodeURIComponent(rawMeta)); } catch (_) {}
        }
        filename =
          filenameFromDisposition(res.headers.get('Content-Disposition')) ||
          (slugify(meta.appName || payload.appName || 'app') + '.apk');
      }

      renderResult(meta, filename, blob);

      // Trigger the download automatically as well
      const a = document.createElement('a');
      a.href = state.objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
      failProgress();
      showError(err && err.message ? err.message : 'Something went wrong while building the APK.');
    } finally {
      setLoading(false);
    }
  });

  // ---------- live hints ----------

  els.url.addEventListener('input', refreshPlaceholders);
  els.appName.addEventListener('input', refreshPlaceholders);
  els.url.addEventListener('blur', () => {
    const v = els.url.value.trim();
    if (v && !/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(v)) {
      els.url.value = 'https://' + v;
    }
    refreshPlaceholders();
  });

  // ---------- server toolchain check ----------

  async function checkServerToolchain() {
    try {
      const res = await fetch('/api/health', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const tc = data && data.toolchain;
      if (tc && !tc.ok) {
        const missing = Array.isArray(tc.missing) ? tc.missing : [];
        els.serverWarningText.textContent =
          'This build server is missing the Android toolchain' +
          (missing.length ? ' (' + missing.join(', ') + ')' : '') +
          '. Serverless hosts like Vercel cannot compile APKs — run locally with "npm start" or deploy the included Dockerfile.';
        els.serverWarning.classList.remove('hidden');
      }
    } catch (_) {}
  }

  // ---------- init ----------

  updateCharCount();
  refreshPlaceholders();
  syncUserAgentField();
  renderAssets();
  setMode('url');
  checkServerToolchain();
})();
