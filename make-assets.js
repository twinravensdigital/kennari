// Puts the logo files where @capacitor/assets expects them. Run: npm run icons
const fs = require('fs');
fs.mkdirSync('assets', { recursive: true });
for (const f of ['icon-only.png', 'icon-foreground.png', 'icon-background.png', 'splash.png']) {
  fs.copyFileSync(f, 'assets/' + f);
}
console.log('Copied logo files to assets/');
