// Native (Android) plugins. Bundled by build-www.js into the store app only; the website never loads this.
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

// RevenueCat's public Android key (goog_...). build-www.js fills it in from the RC_ANDROID_KEY repository secret.
window.KENNARI_RC_KEY = __RC_ANDROID_KEY__;

if (Capacitor.isNativePlatform()) {
  const root = window.Capacitor || Capacitor;
  root.Plugins = Object.assign(root.Plugins || {}, { App, Camera, Filesystem, Share, SplashScreen, LocalNotifications, TextToSpeech, Haptics, Device, Purchases });
}
