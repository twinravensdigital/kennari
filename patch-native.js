// The GitHub workflows run this after `npx cap add android`, `npx cap sync android` and the icon step. Makes the launch screen white and
// forces light mode (no dark/black flash when the app opens), matches the status and navigation bars to the app with dark icons,
// sets up the reminder icon and permissions, the "New study pack" shortcut, the themed (monochrome) icon and Android's
// predictive back gesture. Safe to run again.
const fs = require('fs');
const path = require('path');
const root = __dirname;
const res = path.join(root, 'android', 'app', 'src', 'main', 'res');
if (!fs.existsSync(res)) { console.error('android/ not found. Run: npx cap add android'); process.exit(1); }

const write = (p, text) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); console.log('wrote ' + p); };

write(path.join(res, 'values', 'colors_kennari.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="kennariWhite">#ECEEF2</color>
    <color name="kennariBrand">#4F5BD5</color>
</resources>
`);

write(path.join(res, 'drawable', 'kennari_blank.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<shape xmlns:android="http://schemas.android.com/apk/res/android" android:shape="rectangle">
    <solid android:color="#00FFFFFF" />
    <size android:width="48dp" android:height="48dp" />
</shape>
`);

// No logo on the native splash, only the plain background. The in-app splash (index.html) is the one that shows the logo,
// so the logo appears once instead of flashing twice. Android 12+ already gets a blank icon from the styles below; this covers the
// older fallback splash, which shows the "splash" image that the icon step makes from the logo.
const SPLASH_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48+4TAAWWAs10xvoBAAAAAElFTkSuQmCC', 'base64'); // 1x1, #ECEEF2
for (const d of fs.readdirSync(res)) {
  if (!d.startsWith('drawable')) continue;
  const f = path.join(res, d, 'splash.png');
  if (fs.existsSync(f)) { fs.writeFileSync(f, SPLASH_PNG); console.log('blanked ' + f); }
}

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
        <item name="android:statusBarColor">@color/kennariWhite</item>
        <item name="android:windowLightStatusBar">true</item>
        <item name="android:navigationBarColor">@color/kennariWhite</item>
    </style>

    <style name="AppTheme.NoActionBarLaunch" parent="Theme.SplashScreen">
        <item name="android:forceDarkAllowed">false</item>
        <item name="android:windowBackground">@color/kennariWhite</item>
        <item name="windowSplashScreenBackground">@color/kennariWhite</item>
        <item name="windowSplashScreenAnimatedIcon">@android:color/transparent</item>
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
        <item name="android:windowSplashScreenAnimatedIcon">@android:color/transparent</item>
        <item name="windowSplashScreenAnimatedIcon">@android:color/transparent</item>
        <item name="postSplashScreenTheme">@style/AppTheme.NoActionBar</item>
    </style>
</resources>
`);

// Android 8.1+ can also show dark navigation-bar buttons on the light bar. (Separate file because older Android does not know the setting.)
write(path.join(res, 'values-v27', 'styles.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="AppTheme.NoActionBar" parent="Theme.AppCompat.Light.NoActionBar">
        <item name="windowActionBar">false</item>
        <item name="windowNoTitle">true</item>
        <item name="android:forceDarkAllowed">false</item>
        <item name="android:windowBackground">@color/kennariWhite</item>
        <item name="android:background">@color/kennariWhite</item>
        <item name="android:statusBarColor">@color/kennariWhite</item>
        <item name="android:windowLightStatusBar">true</item>
        <item name="android:navigationBarColor">@color/kennariWhite</item>
        <item name="android:windowLightNavigationBar">true</item>
    </style>
</resources>
`);

// Long-press the app icon: "New study pack". It opens kennari://new, which the app turns into the new-pack screen.
write(path.join(res, 'values', 'strings_kennari.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="kennari_shortcut_new_short">New pack</string>
    <string name="kennari_shortcut_new_long">New study pack</string>
</resources>
`);
write(path.join(res, 'drawable', 'kennari_shortcut_new.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="48dp" android:height="48dp" android:viewportWidth="48" android:viewportHeight="48">
    <path android:fillColor="#4F5BD5" android:pathData="M24,2A22,22 0,1 1,23.99 2Z" />
    <path android:fillColor="#00000000" android:strokeColor="#FFFFFFFF" android:strokeWidth="3.2" android:strokeLineCap="round"
        android:pathData="M24,15V33M15,24H33" />
</vector>
`);
write(path.join(res, 'xml', 'shortcuts.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<shortcuts xmlns:android="http://schemas.android.com/apk/res/android">
    <shortcut android:shortcutId="new_pack" android:enabled="true" android:icon="@drawable/kennari_shortcut_new"
        android:shortcutShortLabel="@string/kennari_shortcut_new_short" android:shortcutLongLabel="@string/kennari_shortcut_new_long">
        <intent android:action="android.intent.action.VIEW" android:data="kennari://new"
            android:targetPackage="com.twinravensdigital.kennari" android:targetClass="com.twinravensdigital.kennari.MainActivity" />
    </shortcut>
</shortcuts>
`);

// Themed icon (Android 13+): a one-color open book the phone tints to match the wallpaper.
write(path.join(res, 'drawable', 'kennari_monochrome.xml'),
`<?xml version="1.0" encoding="utf-8"?>
<vector xmlns:android="http://schemas.android.com/apk/res/android"
    android:width="108dp" android:height="108dp" android:viewportWidth="108" android:viewportHeight="108">
    <path android:fillColor="#FFFFFFFF" android:fillAlpha="0.55" android:pathData="M32,40L52,44L52,76L32,72Z M76,40L56,44L56,76L76,72Z" />
    <path android:fillColor="#FFFFFFFF" android:pathData="M52.6,42C47,37.5 41,35.5 35,35.5L35,68.5C41,68.5 47,70.5 52.6,74.5Z M55.4,42C61,37.5 67,35.5 73,35.5L73,68.5C67,68.5 61,70.5 55.4,74.5Z" />
</vector>
`);
const anyDpi = path.join(res, 'mipmap-anydpi-v26');
for (const f of ['ic_launcher.xml', 'ic_launcher_round.xml']) {
  const fp = path.join(anyDpi, f);
  if (!fs.existsSync(fp)) { console.log('no ' + f + ' yet (run the icon step first); themed icon skipped'); continue; }
  let x = fs.readFileSync(fp, 'utf8');
  if (!x.includes('<monochrome')) {
    x = x.replace('</adaptive-icon>', '    <monochrome android:drawable="@drawable/kennari_monochrome" />\n</adaptive-icon>');
    fs.writeFileSync(fp, x);
    console.log('added themed icon to ' + f);
  }
}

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
const mf = path.join(root, 'android', 'app', 'src', 'main', 'AndroidManifest.xml');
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
  // Android 13+ predictive back: on the home screen the system shows its "back to home" preview (the app turns its own
  // back handling off there); everywhere else the app's own slide-back runs.
  if (!m.includes('enableOnBackInvokedCallback')) {
    m = m.replace('<application', '<application\n        android:enableOnBackInvokedCallback="true"');
    console.log('turned on predictive back');
  }
  // The shortcut list goes on the main activity.
  if (!m.includes('android.app.shortcuts')) {
    const at = m.search(/<activity[^>]*MainActivity/);
    if (at < 0) throw new Error('MainActivity not found in AndroidManifest.xml');
    const end = m.indexOf('>', at);
    m = m.slice(0, end + 1) + '\n            <meta-data android:name="android.app.shortcuts" android:resource="@xml/shortcuts" />' + m.slice(end + 1);
    console.log('added the New study pack shortcut');
  }
  fs.writeFileSync(mf, m);
}

// Release signing and version numbers, only when the release workflow asks for them (it sets these environment variables).
const gradle = path.join(root, 'android', 'app', 'build.gradle');
if (fs.existsSync(gradle) && (process.env.KEYSTORE_FILE || process.env.VERSION_CODE)) {
  let g = fs.readFileSync(gradle, 'utf8');
  if (process.env.VERSION_CODE) g = g.replace(/versionCode \d+/, 'versionCode ' + parseInt(process.env.VERSION_CODE, 10));
  if (process.env.VERSION_NAME) g = g.replace(/versionName "[^"]*"/, 'versionName "' + process.env.VERSION_NAME.replace(/[^0-9A-Za-z.\-]/g, '') + '"');
  if (process.env.KEYSTORE_FILE && !g.includes('signingConfigs')) {
    g = g.replace('    buildTypes {', `    signingConfigs {
        release {
            storeFile file(System.getenv('KEYSTORE_FILE'))
            storePassword System.getenv('KEYSTORE_PASSWORD')
            keyAlias System.getenv('KEY_ALIAS')
            keyPassword System.getenv('KEY_PASSWORD')
        }
    }
    buildTypes {`);
    g = g.replace("        release {\n            minifyEnabled false", "        release {\n            signingConfig signingConfigs.release\n            minifyEnabled false");
  }
  if (process.env.KEYSTORE_FILE && !g.includes('signingConfig signingConfigs.release')) throw new Error('Signing setup was not applied to build.gradle. The Capacitor template may have changed.');
  fs.writeFileSync(gradle, g);
  console.log('patched build.gradle for release');
}

// Code shrinking (R8) for the Play release only: smaller app, and the mapping file goes inside the .aab, which clears Play's
// "no deobfuscation file" warning. The keep rules stop R8 from removing code that Capacitor and its plugins load by name.
const proguard = path.join(root, 'android', 'app', 'proguard-rules.pro');
if (fs.existsSync(gradle) && fs.existsSync(proguard) && process.env.KEYSTORE_FILE) {
  let pr = fs.readFileSync(proguard, 'utf8');
  if (!pr.includes('kennari keep rules')) {
    pr += `
# kennari keep rules
-keepattributes *Annotation*,Signature,InnerClasses,EnclosingMethod,Exceptions,SourceFile,LineNumberTable
-keep class com.getcapacitor.** { *; }
-keep class com.capacitorjs.** { *; }
-keep class com.twinravensdigital.kennari.** { *; }
-keep public class * extends com.getcapacitor.Plugin
-keepclassmembers class * { @android.webkit.JavascriptInterface <methods>; }
-keepclassmembers class * { @com.getcapacitor.PluginMethod <methods>; @com.getcapacitor.annotation.PermissionCallback <methods>; @com.getcapacitor.annotation.ActivityCallback <methods>; }
-dontwarn kotlinx.**
`;
    fs.writeFileSync(proguard, pr);
  }
  let g0 = fs.readFileSync(gradle, 'utf8');
  if (/minifyEnabled false/.test(g0)) { g0 = g0.replace(/minifyEnabled false/, 'minifyEnabled true'); console.log('turned on code shrinking for the release build'); }
  if (!g0.includes('debugSymbolLevel')) g0 = g0.replace(/(minifyEnabled true)/, "$1\n            ndk { debugSymbolLevel 'SYMBOL_TABLE' }");
  fs.writeFileSync(gradle, g0);
}
console.log('Done.');
