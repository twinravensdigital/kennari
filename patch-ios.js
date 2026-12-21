// The iOS GitHub workflow runs this after `npx cap add ios`, `npx cap sync ios` and the icon step. It gets the Xcode project
// ready for the App Store: camera and photo permission text, light mode only, no encryption question on every upload,
// a plain launch screen (the in-app splash in index.html shows the logo, same as Android), iPhone only, your team ID,
// and Apple's privacy manifest. Safe to run again.
//   TEAM_ID      your 10-character Apple team ID (the workflow passes the APPLE_TEAM_ID secret)
//   IOS_IPAD=1   also offer the app on iPad as a full iPad app (needs iPad screenshots in App Store Connect). Off by default.
const fs = require('fs');
const path = require('path');
const root = __dirname;
const app = path.join(root, 'ios', 'App', 'App');
const pbxPath = path.join(root, 'ios', 'App', 'App.xcodeproj', 'project.pbxproj');
if (!fs.existsSync(pbxPath)) { console.error('ios/ not found. Run: npx cap add ios'); process.exit(1); }
const must = (cond, what) => { if (!cond) throw new Error('patch-ios.js: could not find ' + what + ' (the Capacitor iOS template changed?)'); };

/* ---------- Info.plist ---------- */
const plistPath = path.join(app, 'Info.plist');
let plist = fs.readFileSync(plistPath, 'utf8');
const setKey = (key, xmlValue) => {
  const re = new RegExp('\\s*<key>' + key + '</key>\\s*(<string>[^<]*</string>|<true/>|<false/>|<array>[\\s\\S]*?</array>)');
  plist = plist.replace(re, '');
  const end = plist.lastIndexOf('</dict>');
  must(end > 0, 'the end of Info.plist');
  plist = plist.slice(0, end) + '\t<key>' + key + '</key>\n\t' + xmlValue + '\n' + plist.slice(end);
};
// Apple rejects apps whose permission text is vague, so these say exactly what Kennari does with the camera and photos.
setKey('NSCameraUsageDescription', '<string>Kennari uses the camera to take pictures of workbook and textbook pages, so it can make flash cards, quizzes and study guides from them.</string>');
setKey('NSPhotoLibraryUsageDescription', '<string>Kennari opens the photos you pick of workbook and textbook pages, so it can make flash cards, quizzes and study guides from them.</string>');
setKey('NSPhotoLibraryAddUsageDescription', '<string>Kennari can save study guides and pictures you choose to keep to your photo library.</string>');
setKey('UIUserInterfaceStyle', '<string>Light</string>'); // light mode only, like the Android app
setKey('ITSAppUsesNonExemptEncryption', '<false/>'); // only standard HTTPS, so App Store Connect stops asking about export compliance
setKey('UIRequiredDeviceCapabilities', '<array>\n\t\t<string>arm64</string>\n\t</array>');
setKey('UIStatusBarStyle', '<string>UIStatusBarStyleDarkContent</string>');
fs.writeFileSync(plistPath, plist);
console.log('patched ' + plistPath);

/* ---------- plain launch screen in Kennari's background color ---------- */
const BG_PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGN48+4TAAWWAs10xvoBAAAAAElFTkSuQmCC', 'base64'); // 1x1, #ECEEF2
const splashDir = path.join(app, 'Assets.xcassets', 'Splash.imageset');
if (fs.existsSync(splashDir)) {
  for (const f of fs.readdirSync(splashDir)) if (f.endsWith('.png')) fs.writeFileSync(path.join(splashDir, f), BG_PNG);
  console.log('blanked the launch image');
}
const lsPath = path.join(app, 'Base.lproj', 'LaunchScreen.storyboard');
if (fs.existsSync(lsPath)) {
  let ls = fs.readFileSync(lsPath, 'utf8');
  ls = ls.replace(/<color key="backgroundColor" systemColor="systemBackgroundColor"\/>/, '<color key="backgroundColor" red="0.92549019607843142" green="0.93333333333333335" blue="0.94901960784313721" alpha="1" colorSpace="custom" customColorSpace="sRGB"/>');
  fs.writeFileSync(lsPath, ls);
  console.log('patched ' + lsPath);
}

/* ---------- privacy manifest (Apple requires one) ---------- */
// Capacitor and its plugins bring their own. This one covers the app: no tracking, the hashed phone id the free trial
// uses (app functionality only, not linked to the person), and the app settings storage Capacitor uses.
fs.writeFileSync(path.join(app, 'PrivacyInfo.xcprivacy'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>NSPrivacyTracking</key>
	<false/>
	<key>NSPrivacyTrackingDomains</key>
	<array/>
	<key>NSPrivacyCollectedDataTypes</key>
	<array>
		<dict>
			<key>NSPrivacyCollectedDataType</key>
			<string>NSPrivacyCollectedDataTypeDeviceID</string>
			<key>NSPrivacyCollectedDataTypeLinked</key>
			<false/>
			<key>NSPrivacyCollectedDataTypeTracking</key>
			<false/>
			<key>NSPrivacyCollectedDataTypePurposes</key>
			<array>
				<string>NSPrivacyCollectedDataTypePurposeAppFunctionality</string>
			</array>
		</dict>
	</array>
	<key>NSPrivacyAccessedAPITypes</key>
	<array>
		<dict>
			<key>NSPrivacyAccessedAPIType</key>
			<string>NSPrivacyAccessedAPICategoryUserDefaults</string>
			<key>NSPrivacyAccessedAPITypeReasons</key>
			<array>
				<string>CA92.1</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
`);

/* ---------- Xcode project settings ---------- */
let pbx = fs.readFileSync(pbxPath, 'utf8');
const FREF = 'A1B2C3D4E5F6071829304A5B', BFILE = 'A1B2C3D4E5F6071829304A5C';
if (!pbx.includes('PrivacyInfo.xcprivacy')) {
  const fileRef = `\t\t${FREF} /* PrivacyInfo.xcprivacy */ = {isa = PBXFileReference; lastKnownFileType = text.xml; path = PrivacyInfo.xcprivacy; sourceTree = "<group>"; };\n`;
  const buildFile = `\t\t${BFILE} /* PrivacyInfo.xcprivacy in Resources */ = {isa = PBXBuildFile; fileRef = ${FREF} /* PrivacyInfo.xcprivacy */; };\n`;
  must(pbx.includes('/* Begin PBXFileReference section */\n'), 'PBXFileReference section');
  must(pbx.includes('/* Begin PBXBuildFile section */\n'), 'PBXBuildFile section');
  pbx = pbx.replace('/* Begin PBXFileReference section */\n', '/* Begin PBXFileReference section */\n' + fileRef);
  pbx = pbx.replace('/* Begin PBXBuildFile section */\n', '/* Begin PBXBuildFile section */\n' + buildFile);
  const grp = /(\n(\t+)[0-9A-F]{24} \/\* capacitor\.config\.json \*\/,\n)/;
  must(grp.test(pbx), 'the App group');
  pbx = pbx.replace(grp, (m, all, tabs) => all + tabs + FREF + ' /* PrivacyInfo.xcprivacy */,\n');
  const res = /(\n(\t+)[0-9A-F]{24} \/\* capacitor\.config\.json in Resources \*\/,\n)/;
  must(res.test(pbx), 'the Resources build phase');
  pbx = pbx.replace(res, (m, all, tabs) => all + tabs + BFILE + ' /* PrivacyInfo.xcprivacy in Resources */,\n');
}
// iPhone only unless IOS_IPAD=1 (an iPhone app still runs on iPads, and the listing needs no iPad screenshots).
const family = process.env.IOS_IPAD === '1' ? '"1,2"' : '1';
must(/TARGETED_DEVICE_FAMILY = [^;]+;/.test(pbx), 'TARGETED_DEVICE_FAMILY');
pbx = pbx.replace(/TARGETED_DEVICE_FAMILY = [^;]+;/g, 'TARGETED_DEVICE_FAMILY = ' + family + ';');
// Team ID for automatic signing
const team = String(process.env.TEAM_ID || '').trim();
if (team) {
  pbx = pbx.replace(/\n\t+DEVELOPMENT_TEAM = [^;]*;/g, '');
  must(/(\n(\t+)CODE_SIGN_STYLE = Automatic;)/.test(pbx), 'CODE_SIGN_STYLE');
  pbx = pbx.replace(/(\n(\t+)CODE_SIGN_STYLE = Automatic;)/g, (m, all, tabs) => all + '\n' + tabs + 'DEVELOPMENT_TEAM = ' + team + ';');
}
fs.writeFileSync(pbxPath, pbx);
console.log('patched ' + pbxPath + (team ? ' (team ' + team + ')' : ' (no TEAM_ID given)') + ', device family ' + family);
