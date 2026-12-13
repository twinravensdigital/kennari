// The GitHub workflows run this after `npx cap add android` and `npx cap sync android`. Makes the launch screen white and forces light mode,
// which removes the dark/black flash when the app opens, and sets up the reminder icon and permissions. Safe to run again.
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
