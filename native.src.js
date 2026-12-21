// Native (Android and iPhone) plugins. Bundled by build-www.js into the store app only; the website never loads this.
// It registers each plugin and puts it where the app looks for it: window.Capacitor.Plugins.<Name>.
import { Capacitor } from '@capacitor/core';
import { App } from '@capacitor/app';
import { Camera } from '@capacitor/camera';
import { Filesystem } from '@capacitor/filesystem';
import { Share } from '@capacitor/share';
import { SplashScreen } from '@capacitor/splash-screen';
import { LocalNotifications } from '@capacitor/local-notifications';
import { TextToSpeech } from '@capacitor-community/text-to-speech';
import { Haptics } from '@capacitor/haptics';
import { Device } from '@capacitor/device';
import { Purchases } from '@revenuecat/purchases-capacitor';

// RevenueCat's public keys: Android (goog_...) and iPhone (appl_...). build-www.js fills them in from the RC_ANDROID_KEY
// and RC_IOS_KEY repository secrets. Each app picks its own.
window.KENNARI_RC_KEY = Capacitor.getPlatform() === 'ios' ? __RC_IOS_KEY__ : __RC_ANDROID_KEY__;

if (Capacitor.isNativePlatform()) {
  const root = window.Capacitor || Capacitor;
  root.Plugins = Object.assign(root.Plugins || {}, { App, Camera, Filesystem, Share, SplashScreen, LocalNotifications, TextToSpeech, Haptics, Device, Purchases });
}
