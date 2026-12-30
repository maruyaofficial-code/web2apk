'use strict';

/**
 * APK builder for Web2APK.
 *
 * Pipeline (no Gradle required):
 *   generate project files -> aapt2 compile/link -> javac -> d8 -> zip dex
 *   -> zipalign -> apksigner (debug key) -> installable APK
 */

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFile, spawnSync } = require('child_process');

const ROOT = path.join(__dirname, '..');
const SDK = process.env.ANDROID_SDK_ROOT || process.env.ANDROID_HOME || '/opt/android-sdk';
const BUILD_TOOLS = path.join(SDK, 'build-tools', '35.0.0');
const ANDROID_JAR = path.join(SDK, 'platforms', 'android-34', 'android.jar');
const KEYSTORE = path.join(ROOT, 'keystore', 'debug.keystore');
const DEFAULT_ICONS_DIR = path.join(ROOT, 'assets', 'default-icons');
const ICON_DENSITIES = ['mdpi', 'hdpi', 'xhdpi', 'xxhdpi', 'xxxhdpi'];

const AAPT2 = path.join(BUILD_TOOLS, 'aapt2');
const D8 = path.join(BUILD_TOOLS, 'd8');
const ZIPALIGN = path.join(BUILD_TOOLS, 'zipalign');
const APKSIGNER = path.join(BUILD_TOOLS, 'apksigner');

const KEYSTORE_PASS = 'android';
const KEY_ALIAS = 'androiddebugkey';
const CMD_TIMEOUT = 120000;

function run(cmd, args, opts = {}) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, { timeout: CMD_TIMEOUT, maxBuffer: 32 * 1024 * 1024, ...opts }, (err, stdout, stderr) => {
      if (err) {
        const msg = (stderr || stdout || err.message || '').toString().trim().slice(-2000);
        const e = new Error(`${path.basename(cmd)} failed: ${msg}`);
        e.cmd = cmd;
        e.stderr = stderr;
        reject(e);
        return;
      }
      resolve({ stdout: stdout.toString(), stderr: stderr.toString() });
    });
  });
}

function checkToolchain() {
  const missing = [];
  for (const [label, p] of [
    ['aapt2', AAPT2],
    ['d8', D8],
    ['zipalign', ZIPALIGN],
    ['apksigner', APKSIGNER],
    ['android.jar (platform 34)', ANDROID_JAR],
    ['default icons', path.join(DEFAULT_ICONS_DIR, 'mipmap-xxxhdpi', 'ic_launcher.png')],
  ]) {
    if (!fs.existsSync(p)) missing.push(label);
  }
  for (const [label, cmd, args] of [
    ['javac', 'javac', ['-version']],
    ['keytool', 'keytool', ['-help']],
    ['jar', 'jar', ['--version']],
    ['zip', 'zip', ['-v']],
  ]) {
    const r = spawnSync(cmd, args, { stdio: 'ignore' });
    if (r.error || r.status !== 0) missing.push(label);
  }
  return { ok: missing.length === 0, missing };
}

// ---------- escaping helpers ----------

function androidString(raw) {
  let s = String(raw)
    .replace(/\\/g, '\\\\')
    .replace(/'/g, "\\'")
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '\\n');
  if (/^[@?]/.test(s)) s = '\\' + s;
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function javaString(raw) {
  return String(raw)
    .replace(/\\/g, '\\\\')
    .replace(/"/g, '\\"')
    .replace(/\r/g, '')
    .replace(/\n/g, '\\n');
}

function slugify(name) {
  const s = String(name || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    .replace(/\s+/g, '-');
  return s || 'app';
}

const JAVA_KEYWORDS = new Set(
  'abstract assert boolean break byte case catch char class const continue default do double else enum extends final finally float for goto if implements import instanceof int interface long native new package private protected public return short static strictfp super switch synchronized this throw throws transient try void volatile while true false null'.split(' ')
);

function isValidPackage(pkg) {
  if (typeof pkg !== 'string' || pkg.length < 3 || pkg.length > 100) return false;
  if (!/^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)+$/.test(pkg)) return false;
  return pkg.split('.').every((seg) => !JAVA_KEYWORDS.has(seg));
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
  const pkg = `com.web2apk.${base}`;
  return isValidPackage(pkg) ? pkg : 'com.web2apk.app';
}

// ---------- templates ----------

function manifestXml({ pkg, orientation, fullscreen }) {
  const orientationAttr =
    orientation === 'portrait' || orientation === 'landscape'
      ? `\n            android:screenOrientation="${orientation}"`
      : '';
  return `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android"
    package="${pkg}"
    android:versionCode="1"
    android:versionName="1.0">

    <uses-sdk android:minSdkVersion="24" android:targetSdkVersion="34" />

    <uses-permission android:name="android.permission.INTERNET" />
    <uses-permission android:name="android.permission.ACCESS_NETWORK_STATE" />
    <uses-permission android:name="android.permission.WRITE_EXTERNAL_STORAGE" android:maxSdkVersion="28" />

    <application
        android:allowBackup="true"
        android:hardwareAccelerated="true"
        android:icon="@mipmap/ic_launcher"
        android:label="@string/app_name"
        android:supportsRtl="true"
        android:theme="@style/AppTheme"
        android:usesCleartextTraffic="true">
        <activity
            android:name=".MainActivity"
            android:configChanges="orientation|screenSize|screenLayout|keyboardHidden|smallestScreenSize|uiMode"
            android:exported="true"${orientationAttr}
            android:windowSoftInputMode="adjustResize">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`;
}

function stringsXml(appName) {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${androidString(appName)}</string>
</resources>
`;
}

function stylesXml() {
  return `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="android:Theme.Material.Light.NoActionBar">
        <item name="android:windowBackground">#FFFFFFFF</item>
        <item name="android:statusBarColor">#FF4F46E5</item>
        <item name="android:navigationBarColor">#FFFFFFFF</item>
        <item name="android:windowLightStatusBar">false</item>
        <item name="android:colorAccent">#FF4F46E5</item>
    </style>
</resources>
`;
}

function mainActivityJava({ pkg, startUrl, loadFromAssets, fullscreen }) {
  const fullscreenCode = fullscreen
    ? 'getWindow().setFlags(WindowManager.LayoutParams.FLAG_FULLSCREEN, WindowManager.LayoutParams.FLAG_FULLSCREEN);'
    : '// normal window';
  const loadCode = loadFromAssets
    ? 'webView.loadUrl("file:///android_asset/index.html");'
    : `webView.loadUrl(START_URL);`;
  return `package ${pkg};

import android.app.Activity;
import android.app.DownloadManager;
import android.content.Intent;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Bundle;
import android.os.Environment;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.webkit.CookieManager;
import android.webkit.DownloadListener;
import android.webkit.URLUtil;
import android.webkit.ValueCallback;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;
import android.widget.ProgressBar;
import android.widget.Toast;

public class MainActivity extends Activity {
    private static final String START_URL = "${javaString(startUrl)}";
    private static final int FILE_CHOOSER_REQUEST = 1001;

    private WebView webView;
    private ProgressBar progressBar;
    private ValueCallback<Uri[]> filePathCallback;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        ${fullscreenCode}

        FrameLayout root = new FrameLayout(this);
        root.setBackgroundColor(0xFFFFFFFF);

        webView = new WebView(this);
        root.addView(webView, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        progressBar = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        progressBar.setMax(100);
        progressBar.setVisibility(View.GONE);
        int barHeight = Math.max(2, (int) (3 * getResources().getDisplayMetrics().density));
        root.addView(progressBar, new FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, barHeight));

        setContentView(root);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(true);
        s.setAllowContentAccess(true);
        s.setAllowFileAccessFromFileURLs(true);
        s.setAllowUniversalAccessFromFileURLs(true);
        s.setMixedContentMode(WebSettings.MIXED_CONTENT_ALWAYS_ALLOW);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setJavaScriptCanOpenWindowsAutomatically(true);
        s.setSupportMultipleWindows(false);
        s.setLoadWithOverviewMode(true);
        s.setUseWideViewPort(true);
        s.setCacheMode(WebSettings.LOAD_DEFAULT);

        CookieManager.getInstance().setAcceptCookie(true);
        CookieManager.getInstance().setAcceptThirdPartyCookies(webView, true);

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
                Uri uri = request.getUrl();
                if (uri == null) return false;
                String scheme = uri.getScheme();
                if (scheme == null) return false;
                scheme = scheme.toLowerCase();
                if (scheme.equals("http") || scheme.equals("https") || scheme.equals("file")
                        || scheme.equals("about") || scheme.equals("data") || scheme.equals("blob")
                        || scheme.equals("javascript")) {
                    return false;
                }
                try {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                } catch (Exception ignored) {}
                return true;
            }

            @Override
            public void onPageStarted(WebView view, String url, Bitmap favicon) {
                progressBar.setVisibility(View.VISIBLE);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                progressBar.setVisibility(View.GONE);
            }
        });

        webView.setWebChromeClient(new WebChromeClient() {
            @Override
            public void onProgressChanged(WebView view, int newProgress) {
                progressBar.setProgress(newProgress);
                progressBar.setVisibility(newProgress >= 100 ? View.GONE : View.VISIBLE);
            }

            @Override
            public boolean onShowFileChooser(WebView view, ValueCallback<Uri[]> callback, FileChooserParams params) {
                if (filePathCallback != null) {
                    filePathCallback.onReceiveValue(null);
                }
                filePathCallback = callback;
                try {
                    startActivityForResult(params.createIntent(), FILE_CHOOSER_REQUEST);
                    return true;
                } catch (Exception e) {
                    filePathCallback = null;
                    return false;
                }
            }
        });

        webView.setDownloadListener(new DownloadListener() {
            @Override
            public void onDownloadStart(String url, String userAgent, String contentDisposition, String mimetype, long contentLength) {
                try {
                    DownloadManager.Request request = new DownloadManager.Request(Uri.parse(url));
                    request.setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED);
                    String fileName = URLUtil.guessFileName(url, contentDisposition, mimetype);
                    request.setDestinationInExternalPublicDir(Environment.DIRECTORY_DOWNLOADS, fileName);
                    request.addRequestHeader("User-Agent", userAgent);
                    DownloadManager dm = (DownloadManager) getSystemService(DOWNLOAD_SERVICE);
                    dm.enqueue(request);
                    Toast.makeText(MainActivity.this, "Downloading " + fileName, Toast.LENGTH_SHORT).show();
                } catch (Exception e) {
                    try {
                        startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url)));
                    } catch (Exception ignored) {}
                }
            }
        });

        ${loadCode}
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        if (requestCode == FILE_CHOOSER_REQUEST) {
            if (filePathCallback != null) {
                Uri[] results = null;
                if (resultCode == RESULT_OK && data != null) {
                    if (data.getClipData() != null) {
                        int count = data.getClipData().getItemCount();
                        results = new Uri[count];
                        for (int i = 0; i < count; i++) {
                            results[i] = data.getClipData().getItemAt(i).getUri();
                        }
                    } else if (data.getData() != null) {
                        results = new Uri[]{ data.getData() };
                    }
                }
                filePathCallback.onReceiveValue(results);
                filePathCallback = null;
            }
            return;
        }
        super.onActivityResult(requestCode, resultCode, data);
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            webView.goBack();
        } else {
            super.onBackPressed();
        }
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
`;
}

// ---------- keystore ----------

async function ensureKeystore() {
  if (fs.existsSync(KEYSTORE)) return;
  await fsp.mkdir(path.dirname(KEYSTORE), { recursive: true });
  await run('keytool', [
    '-genkeypair', '-v',
    '-keystore', KEYSTORE,
    '-storepass', KEYSTORE_PASS,
    '-keypass', KEYSTORE_PASS,
    '-alias', KEY_ALIAS,
    '-keyalg', 'RSA',
    '-keysize', '2048',
    '-validity', '10000',
    '-dname', 'CN=Web2APK, OU=Web2APK, O=Web2APK, L=Local, C=US',
  ]);
  // Restrict permissions (private key)
  try { await fsp.chmod(KEYSTORE, 0o600); } catch (_) {}
}

// ---------- build ----------

async function buildApk(opts) {
  const {
    mode, url, html, appName, packageName, orientation, fullscreen, iconBuffers,
  } = opts;

  const pkgPath = packageName.split('.').join('/');
  const workDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'web2apk-'));
  const srcDir = path.join(workDir, 'src');
  const resDir = path.join(workDir, 'res');
  const assetsDir = path.join(workDir, 'assets');
  const genDir = path.join(workDir, 'gen');
  const classesDir = path.join(workDir, 'classes');
  const dexDir = path.join(workDir, 'dex');
  const compiledDir = path.join(workDir, 'compiled');

  try {
    await Promise.all([
      fsp.mkdir(path.join(srcDir, pkgPath), { recursive: true }),
      fsp.mkdir(path.join(resDir, 'values'), { recursive: true }),
      fsp.mkdir(assetsDir, { recursive: true }),
      fsp.mkdir(genDir, { recursive: true }),
      fsp.mkdir(classesDir, { recursive: true }),
      fsp.mkdir(dexDir, { recursive: true }),
      fsp.mkdir(compiledDir, { recursive: true }),
    ]);

    // 1. Project files
    const manifest = manifestXml({ pkg: packageName, orientation, fullscreen });
    const javaFile = path.join(srcDir, pkgPath, 'MainActivity.java');
    const isHtml = mode === 'html';

    await fsp.writeFile(path.join(workDir, 'AndroidManifest.xml'), manifest);
    await fsp.writeFile(path.join(resDir, 'values', 'strings.xml'), stringsXml(appName));
    await fsp.writeFile(path.join(resDir, 'values', 'styles.xml'), stylesXml());
    await fsp.writeFile(javaFile, mainActivityJava({
      pkg: packageName,
      startUrl: isHtml ? 'about:blank' : url,
      loadFromAssets: isHtml,
      fullscreen: !!fullscreen,
    }));
    if (isHtml) {
      await fsp.writeFile(path.join(assetsDir, 'index.html'), html, 'utf8');
    }

    // 2. Launcher icons (client-resized PNGs, or bundled default set)
    for (const density of ICON_DENSITIES) {
      const dir = path.join(resDir, `mipmap-${density}`);
      await fsp.mkdir(dir, { recursive: true });
      const out = path.join(dir, 'ic_launcher.png');
      if (iconBuffers && iconBuffers[density]) {
        await fsp.writeFile(out, iconBuffers[density]);
      } else {
        await fsp.copyFile(path.join(DEFAULT_ICONS_DIR, `mipmap-${density}`, 'ic_launcher.png'), out);
      }
    }

    // 3. Compile & link resources
    const compiledZip = path.join(compiledDir, 'res.zip');
    await run(AAPT2, ['compile', '--dir', resDir, '-o', compiledZip]);

    const baseApk = path.join(workDir, 'base.apk');
    const linkArgs = [
      'link',
      '-o', baseApk,
      '-I', ANDROID_JAR,
      '--manifest', path.join(workDir, 'AndroidManifest.xml'),
      '--java', genDir,
      '--auto-add-overlay',
      '-R', compiledZip,
    ];
    if (isHtml) linkArgs.push('-A', assetsDir);
    await run(AAPT2, linkArgs);

    // 4. Compile Java
    const genJavaFile = path.join(genDir, pkgPath, 'R.java');
    await run('javac', [
      '--release', '8',
      '-nowarn',
      '-encoding', 'UTF-8',
      '-classpath', ANDROID_JAR,
      '-d', classesDir,
      genJavaFile,
      javaFile,
    ]);

    // 5. Dex
    const classesJar = path.join(workDir, 'classes.jar');
    await run('jar', ['cf', classesJar, '-C', classesDir, '.']);
    await run(D8, ['--release', '--min-api', '24', '--lib', ANDROID_JAR, '--output', dexDir, classesJar]);

    // 6. Add classes.dex to APK (stored at zip root)
    await run('zip', ['-q', '-j', baseApk, path.join(dexDir, 'classes.dex')], { cwd: workDir });

    // 7. Align
    const alignedApk = path.join(workDir, 'aligned.apk');
    await run(ZIPALIGN, ['-f', '-p', '4', baseApk, alignedApk]);

    // 8. Sign (debug key) & verify
    await ensureKeystore();
    const finalApk = path.join(workDir, 'final.apk');
    await run(APKSIGNER, [
      'sign',
      '--ks', KEYSTORE,
      '--ks-pass', `pass:${KEYSTORE_PASS}`,
      '--key-pass', `pass:${KEYSTORE_PASS}`,
      '--ks-key-alias', KEY_ALIAS,
      '--out', finalApk,
      alignedApk,
    ]);
    await run(APKSIGNER, ['verify', '--verbose', finalApk]);

    const buffer = await fsp.readFile(finalApk);
    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const filename = `${slugify(appName)}.apk`;

    return {
      buffer,
      filename,
      meta: {
        appName,
        packageName,
        versionName: '1.0',
        versionCode: 1,
        minSdk: 24,
        targetSdk: 34,
        size: buffer.length,
        sha256,
        mode,
        signed: 'debug key (installable; not for Play Store)',
      },
    };
  } finally {
    if (!process.env.KEEP_WORKDIR) {
      fsp.rm(workDir, { recursive: true, force: true }).catch(() => {});
    } else {
      console.error('[build] kept workdir:', workDir);
    }
  }
}

module.exports = {
  buildApk,
  checkToolchain,
  isValidPackage,
  derivePackage,
  slugify,
  SDK,
  BUILD_TOOLS,
};
