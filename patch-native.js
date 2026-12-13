// Run once after `npx cap add android` (npm run patch). Makes the launch screen white and forces light mode,
// which removes the dark/black flash when the app opens, and sets up the reminder icon and permissions. Safe to run again.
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

// Small white status-bar icon for test-plan reminders (Android shows full-color icons as a white blob)
write(path.join(res, 'drawable', 'ic_stat_kennari.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:fillColor="#00000000" android:strokeColor="#FFFFFFFF" android:strokeWidth="2"
        android:strokeLineCap="round" android:strokeLineJoin="round"
        android:pathData="M12,6C10,4.5 7,4 4,4V18C7,18 10,18.5 12,20C14,18.5 17,18 20,18V4C17,4 14,4.5 12,6ZM12,6V20" />
</vector>
`);

// Manifest: camera for "Take photo"; drop the exact-alarm permission the reminders plugin adds
// (reminders do not need to be to-the-minute, and Google Play asks you to justify exact alarms).
const mf = path.join('android', 'app', 'src', 'main', 'AndroidManifest.xml');
if (fs.existsSync(mf)) {
  let m = fs.readFileSync(mf, 'utf8');
  if (!m.includes('xmlns:tools=')) {
    m = m.replace('<manifest xmlns:android="http://schemas.android.com/apk/res/android"', '<manifest xmlns:android="http://schemas.android.com/apk/res/android"\n    xmlns:tools="http://schemas.android.com/tools"');
  }
  if (!m.includes('android.permission.CAMERA')) {
    m = m.replace('<application', '<uses-permission android:name="android.permission.CAMERA" />\n    <application');
    console.log('added CAMERA permission');
  }
  if (!m.includes('SCHEDULE_EXACT_ALARM')) {
    m = m.replace('<application', '<uses-permission android:name="android.permission.SCHEDULE_EXACT_ALARM" tools:node="remove" />\n    <application');
    console.log('removed exact-alarm permission');
  }
  fs.writeFileSync(mf, m);
}
console.log('Done. Now run: npm run icons && npm run sync');
