// Copies the web files into www/ so Capacitor can bundle them. Run: npm run web
const fs = require('fs');
const files = ['index.html', 'config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png', 'nunito.woff2'];
fs.rmSync('www', { recursive: true, force: true });
fs.mkdirSync('www', { recursive: true });
for (const f of files) fs.copyFileSync(f, 'www/' + f);
// PDF maker for "Print a quiz" (loaded only when a parent prints)
const pdf = fs.existsSync('jspdf.umd.min.js') ? 'jspdf.umd.min.js' : 'node_modules/jspdf/dist/jspdf.umd.min.js';
if (fs.existsSync(pdf)) fs.copyFileSync(pdf, 'www/jspdf.umd.min.js');
else console.warn('jspdf not found. Run npm install first, or Print a quiz will not work.');
console.log('Copied ' + (files.length + 1) + ' files to www/');
