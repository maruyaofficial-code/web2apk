'use strict';

(() => {
  const $ = (id) => document.getElementById(id);

  const els = {
    tabs: Array.from(document.querySelectorAll('.tab')),
    panelUrl: $('panel-url'),
    panelHtml: $('panel-html'),
    url: $('url'),
    html: $('html'),
    charCount: $('char-count'),
    htmlFile: $('html-file'),
    loadHtmlBtn: $('load-html-btn'),
    htmlDrop: $('html-drop'),
    appName: $('appName'),
    packageName: $('packageName'),
    orientation: $('orientation'),
    fullscreen: $('fullscreen'),
    iconBtn: $('icon-btn'),
    iconClear: $('icon-clear'),
    iconFile: $('icon-file'),
    iconPreview: $('icon-preview'),
    form: $('form'),
    buildBtn: $('build-btn'),
    btnText: $('btn-text'),
    btnArrow: $('btn-arrow'),
    btnSpinner: $('btn-spinner'),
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
    building: false,
    objectUrl: null,
  };

  const DEFAULT_ICON_SVG = els.iconPreview.innerHTML;
  const MAX_ICON_BYTES = 3 * 1024 * 1024;
  const ICON_DENSITIES = { mdpi: 48, hdpi: 72, xhdpi: 96, xxhdpi: 144, xxxhdpi: 192 };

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

  function loadHtmlFile(file) {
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
        const t = titleFromFilename(file.name);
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
    const file = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
    loadHtmlFile(file);
  });

  // ---------- icon ----------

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
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      try {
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
        clearError();
      } catch (_) {
        showError('Could not process that image. Try a square PNG or JPG.');
      } finally {
        URL.revokeObjectURL(url);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      showError('Could not read that image. Try a PNG or JPG file.');
    };
    img.src = url;
  });

  els.iconClear.addEventListener('click', () => {
    state.iconDensities = null;
    els.iconPreview.innerHTML = DEFAULT_ICON_SVG;
    els.iconClear.classList.add('hidden');
  });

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
      ['Package', meta.packageName || '—', true],
      ['Size', formatBytes(meta.size || blob.size), false],
      ['Android', '7.0+ (API ' + (meta.minSdk || 24) + ')', false],
      ['SHA-256', (meta.sha256 || '').slice(0, 12) + (meta.sha256 ? '…' : ''), true],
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

  // ---------- submit ----------

  els.form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.building) return;

    clearError();
    els.result.classList.add('hidden');

    const mode = state.mode;
    const payload = {
      mode,
      appName: els.appName.value.trim(),
      packageName: els.packageName.value.trim(),
      orientation: els.orientation.value,
      fullscreen: els.fullscreen.checked,
    };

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
    }

    if (state.iconDensities) payload.icon = state.iconDensities;

    setLoading(true);
    try {
      const res = await fetch('/api/build', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        let msg = 'Build failed (HTTP ' + res.status + ')';
        try {
          const data = await res.json();
          if (data && data.error) msg = data.error;
        } catch (_) {}
        throw new Error(msg);
      }

      const blob = await res.blob();
      let meta = {};
      const rawMeta = res.headers.get('X-Apk-Meta');
      if (rawMeta) {
        try { meta = JSON.parse(decodeURIComponent(rawMeta)); } catch (_) {}
      }
      const filename =
        filenameFromDisposition(res.headers.get('Content-Disposition')) ||
        (slugify(meta.appName || payload.appName || 'app') + '.apk');

      renderResult(meta, filename, blob);

      // Trigger the download automatically as well
      const a = document.createElement('a');
      a.href = state.objectUrl;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (err) {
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
  setMode('url');
  checkServerToolchain();
})();
