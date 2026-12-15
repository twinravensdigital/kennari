// Builds the folder the Android app loads (www/). The GitHub workflows run this for you: node build-www.js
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
esbuild.buildSync({ entryPoints: [path.join(root, 'native.src.js')], bundle: true, minify: true, format: 'iife', target: 'es2019', outfile: path.join(out, 'native.js') });
// The store app loads native.js first so the plugins exist before the app starts.
const idx = path.join(out, 'index.html');
let html = fs.readFileSync(idx, 'utf8');
const tag = '<script src="config.js"></script>';
if (!html.includes(tag)) throw new Error('index.html no longer has the config.js script tag');
html = html.replace(tag, '<script src="native.js"></script>\n' + tag);
fs.writeFileSync(idx, html);
console.log('www/ built: ' + fs.readdirSync(out).length + ' files');
