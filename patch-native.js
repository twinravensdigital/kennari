// Run once after `npx cap add android` (npm run patch). Makes the launch screen white and forces light mode,
// which removes the dark/black flash when the app opens. Safe to run again.
const fs = require('fs');
const path = require('path');
const res = path.join('android', 'app', 'src', 'main', 'res');
if (!fs.existsSync(res)) { console.error('android/ not found. Run: npx cap add android'); process.exit(1); }

const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); console.log('wrote ' + p); };

write(path.join(res, 'values', 'colors_kennari.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="kennariWhite">#ECEEF2</color>
</resources>
`);

write(path.join(res, 'drawable', 'kennari_blank.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#00FFFFFF" />
    <size android:width="48dp" android:height="48dp" />
</shape>
`);

const styles = (extra) => `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme" parent="Theme.AppCompat.Light.DarkActionBar">
        <item name="colorPrimary">@color/kennariWhite</item>
        <item name="colorPrimaryDark">@color/kennariWhite</item>
        <item name="android:forceDarkAllowed">false</item>
        <item name="android:windowBackground">@color/kennariWhite</item>
    </style>

    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.Light.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:forceDarkAllowed">false</item>
        <item name="android:windowBackground">@color/kennariWhite</item>
        <item name="android:background">@color/kennariWhite</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:forceDarkAllowed">false</item>
        <item name="android:windowBackground">@color/kennariWhite</item>
        <item name="windowSplashScreenBackground">@color/kennariWhite</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/kennari_blank</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>${extra || ''}
    </style>
</resources>
`;
write(path.join(res, 'values', 'styles.xml'), styles());
write(path.join(res, 'values-v31', 'styles.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:forceDarkAllowed">false</item>
        <item name="android:windowSplashScreenBackground">@color/kennariWhite</item>
        <item name="windowSplashScreenBackground">@color/kennariWhite</item>
        <item name="android:windowSplashScreenAnimatedIcon">@drawable/kennari_blank</item>
        <item name="windowSplashScreenAnimatedIcon">@drawable/kennari_blank</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
    </style>
</resources>
`);

// make sure the camera permission is declared so "Take photo" opens the camera
const mf = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(mf)) {
  let m = fs.readFileSync(mf, 'utf8');
  if (!m.includes('android.permission.CAMERA')) {
    m = m.replace('<application', '<uses-permission android:name="android.permission.CAMERA" />\n    <application');
    fs.writeFileSync(mf, m); console.log('added CAMERA permission');
  }
}
console.log('Done. Now run: npm run icons && npm run sync');
