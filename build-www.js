// Builds the folder the Android and iPhone apps load (www/). The GitHub workflows run this for you: node build-www.js
const fs = require('fs');
const path = require('path');
const esbuild = require('esbuild');
const root = __dirname;
const out = path.join(root, 'www');
fs.rmSync(out, { recursive: true, force: true });
fs.mkdirSync(out, { recursive: true });
for (const f of ['index.html', 'config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'nunito.woff2']) {
  fs.copyFileSync(path.join(root, f), path.join(out, f));
}
// PDF maker for printing (the app loads it only when a parent prints). A copy sits next to index.html so printing also
// works wherever the app files are served straight from the repo; the installed package is the fallback.
const pdfLib = fs.existsSync(path.join(root, 'jspdf.umd.min.js')) ? path.join(root, 'jspdf.umd.min.js') : path.join(root, 'node_modules/jspdf/dist/jspdf.umd.min.js');
fs.copyFileSync(pdfLib, path.join(out, 'jspdf.umd.min.js'));
// Native plugins (read aloud, share, reminders, back button, haptics), bundled into one file
// The release workflows set REQUIRE_RC_KEY, so a store build without the RevenueCat key stops here instead of shipping without subscriptions.
// Android: REQUIRE_RC_KEY=1 (or android) needs RC_ANDROID_KEY (goog_...). iPhone: REQUIRE_RC_KEY=ios needs RC_IOS_KEY (appl_...).
const rcKey = process.env.RC_ANDROID_KEY || '';
const rcIosKey = process.env.RC_IOS_KEY || '';
const need = String(process.env.REQUIRE_RC_KEY || '').toLowerCase();
if ((need === '1' || need === 'android') && !/^goog_/.test(rcKey)) throw new Error('The RC_ANDROID_KEY secret is missing or wrong (it starts with goog_). Add it under Settings, Secrets and variables, Actions.');
if (need === 'ios' && !/^appl_/.test(rcIosKey)) throw new Error('The RC_IOS_KEY secret is missing or wrong (it starts with appl_). Add it under Settings, Secrets and variables, Actions.');
esbuild.buildSync({ entryPoints: [path.join(root, 'native.src.js')], bundle: true, minify: true, format: 'iife', target: 'es2019', outfile: path.join(out, 'native.js'),
  define: { __RC_ANDROID_KEY__: JSON.stringify(rcKey), __RC_IOS_KEY__: JSON.stringify(rcIosKey) } });
// The store app loads native.js first so the plugins exist before the app starts.
const idx = path.join(out, 'index.html');
let html = fs.readFileSync(idx, 'utf8');
const tag = '<script src="config.js"></script>';
if (!html.includes(tag)) throw new Error('index.html no longer has the config.js script tag');
html = html.replace(tag, '<script src="native.js"></script>\n' + tag);
// Marks the store app, which shows the in-app splash (the browser version relies on Chrome's own launch screen).
html = html.replace(/<html([^>]*)>/, (m, a) => /class=/.test(a) ? m.replace(/class="/, 'class="app-native ') : '<html' + a + ' class="app-native">');
fs.writeFileSync(idx, html);
console.log('www/ built: ' + fs.readdirSync(out).length + ' files');
