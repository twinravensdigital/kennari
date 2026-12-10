// Copies the web files into www/ so Capacitor can bundle them. Run: npm run web
const fs = require('fs');
const files = ['index.html', 'config.js', 'manifest.webmanifest', 'icon-192.png', 'icon-512.png', 'icon-maskable-512.png'];
fs.rmSync('www', { recursive: true, force: true });
fs.mkdirSync('www', { recursive: true });
for (const f of files) fs.copyFileSync(f, 'www/' + f);
console.log('Copied ' + files.length + ' files to www/');
