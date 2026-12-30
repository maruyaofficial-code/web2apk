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

No npm dependencies — Node.js built-ins only. Icons are resized in the browser with a
canvas, so no Python/Pillow is needed.

## Requirements

- **Node.js** ≥ 18
- **JDK** 17+ (`javac`, `jar`, `keytool` on PATH)
- **Android SDK** at `/opt/android-sdk` (override with `ANDROID_HOME` / `ANDROID_SDK_ROOT`):
  - `platforms;android-34`
  - `build-tools;35.0.0`
- **zip**

Toolchain check: `curl localhost:8080/api/health`

## Deploy (Docker)

APK compilation needs a real Linux toolchain (JDK, Android SDK build tools, zip), so it
**cannot run on serverless platforms like Vercel/Netlify Functions** — their runtimes have
none of these binaries. The UI detects this and shows a warning banner from `/api/health`.

Deploy the included `Dockerfile` to any container host (Render, Fly.io, Railway, Koyeb,
Google Cloud Run, a VPS, …):

```bash
docker build -t web2apk .
docker run -p 8080:8080 web2apk
```

- **Render**: New → Web Service → connect this repo → Runtime: Docker (auto-detected).
- **Fly.io**: `fly launch --now` (uses the Dockerfile).
- **Railway / Koyeb / Cloud Run**: deploy from repo, Docker build is auto-detected.
- **VPS**: `docker build` + `docker run -d -p 8080:8080 --restart unless-stopped web2apk`.

The image is ~700 MB (JDK + Android platform/build-tools). Needs roughly 512 MB RAM at
build time.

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
- **App icon** — PNG/JPG/WebP, center-cropped and resized to all launcher densities in the
  browser; a bundled default icon is used when omitted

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
  "icon": {
    "mdpi": "data:image/png;base64,...",
    "hdpi": "data:image/png;base64,...",
    "xhdpi": "data:image/png;base64,...",
    "xxhdpi": "data:image/png;base64,...",
    "xxxhdpi": "data:image/png;base64,..."
  }
}
```

`icon` is optional. It may be the density map above, or a single PNG data URL which is
written to every density.

Returns the APK binary (`application/vnd.android.package-archive`) with metadata in the
`X-Apk-Meta` header (URL-encoded JSON). Errors return `{ "error": "..." }`.

## Notes & limits

- APKs are **debug-signed** with a locally generated keystore (`keystore/debug.keystore`),
  which makes them installable via sideloading but not publishable to the Play Store.
- Min Android 7.0 (API 24), target Android 14 (API 34).
- No native runtime permissions (camera, microphone, geolocation) are wired up; sites
  needing those will be limited.
- HTML input max 4 MB, icon max 3 MB; builds are queued sequentially.
- Only http/https URLs are accepted (other schemes are rejected).

## Layout

```
server.js              HTTP server + validation + build queue
lib/build.js           APK build pipeline and Android templates
public/                UI (index.html, style.css, app.js)
assets/default-icons/  Default launcher icon PNGs (all densities)
Dockerfile             Self-contained deployable image (Node + JDK + Android SDK)
keystore/              Auto-generated debug keystore (created on first build, gitignored)
```
