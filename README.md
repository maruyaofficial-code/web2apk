# Web2APK

A web app that turns a **URL** or **pasted HTML** into an installable Android **APK**.
Paste a URL or HTML, optionally set the app name, package, icon, orientation and fullscreen
mode, click **Generate APK**, and download an installable `.apk`.

## Run

```bash
cd /data/web2apk
npm start          # http://localhost:8080
# or: PORT=9000 HOST=127.0.0.1 node server.js
```

No npm dependencies — Node.js built-ins only.

## Requirements

- **Node.js** ≥ 18
- **JDK** 17+ (`javac`, `jar`, `keytool` on PATH)
- **Android SDK** at `/opt/android-sdk` (override with `ANDROID_HOME` / `ANDROID_SDK_ROOT`):
  - `platforms;android-34`
  - `build-tools;35.0.0`
- **Python 3 + Pillow** (icon resizing / default icon)
- **zip**

Toolchain check: `curl localhost:8080/api/health`

## How it works

Every build generates a tiny native Android project and compiles it without Gradle:

```
generate project (Manifest, MainActivity.java, res, assets, icons)
  → aapt2 compile + link          (resources + manifest → base APK)
  → javac                         (MainActivity + R.java, Java 8 bytecode)
  → d8                            (classes.dex)
  → zip                           (inject classes.dex into APK)
  → zipalign
  → apksigner sign + verify       (debug keystore, auto-generated once)
```

The generated app is a single full-screen `WebView` activity with:

- JavaScript, DOM storage, cookies (incl. third-party), mixed content
- File upload (`<input type="file">`) and downloads (via `DownloadManager`)
- External schemes (`tel:`, `mailto:`, intents) opened in other apps
- Back button navigation, loading progress bar
- Local `file:///android_asset/index.html` loading with universal file access for HTML apps

### Modes

| Mode | Behavior |
| --- | --- |
| **URL** | Loads the given `http(s)://` URL in the WebView |
| **HTML** | Bundles the pasted HTML as `assets/index.html` and loads it offline |

### Options

- **App name** — launcher label (`@string/app_name`)
- **Package name** — optional; auto-derived as `com.web2apk.<name>` when empty
- **Orientation** — auto / portrait / landscape
- **Fullscreen** — hides the status bar
- **App icon** — PNG/JPG/WebP (center-cropped and resized to all mipmap densities); a default icon is generated when omitted

## API

`POST /api/build` — JSON body:

```json
{
  "mode": "url",
  "url": "https://example.com",
  "appName": "Example",
  "packageName": "com.example.app",
  "orientation": "auto",
  "fullscreen": false,
  "icon": "data:image/png;base64,..."
}
```

Returns the APK binary (`application/vnd.android.package-archive`) with metadata in the
`X-Apk-Meta` header (URL-encoded JSON). Errors return `{ "error": "..." }`.

## Notes & limits

- APKs are **debug-signed** with a locally generated keystore (`keystore/debug.keystore`),
  which makes them installable via sideloading but not publishable to the Play Store.
- Min Android 7.0 (API 24), target Android 14 (API 34).
- No native runtime permissions (camera, microphone, geolocation) are wired up; sites
  needing those will be limited.
- HTML input max 4 MB, icon max 3 MB/40 MP; builds are queued sequentially.
- Only http/https URLs are accepted (other schemes are rejected).

## Layout

```
server.js              HTTP server + validation + build queue
lib/build.js           APK build pipeline and Android templates
scripts/make_icon.py   Icon generation/resizing (Pillow)
public/                UI (index.html, style.css, app.js)
keystore/              Auto-generated debug keystore (created on first build)
```
