# Kennari

*Kennari* is Old Norse and Icelandic for "teacher". The parent is the teacher; the app is the lesson plan.

Parents photograph workbook or textbook pages. Kennari builds a study pack: a Parent Coach, flash cards, a study guide, a practice quiz and a test plan. Everything about the child stays on the phone.

## What makes it different from Quizlet, Knowt and similar

- **Math you can actually do together.** Math packs are built around solving problems, not vocabulary. "Work it through together" solves problems from the pages one step at a time, in the method the class uses, with what to write and what to say. Every practice problem, flash card and homework miss shows its steps. Plain calculations are double-checked by the server, and a wrong AI answer is marked CHECK THIS.
- **Parent Coach.** Plain-language "say it like this" explanations, common mistakes, and how the material may be taught now. Built for a parent who has not seen the material in years.
- **Quiz your child out loud.** The parent reads the question, sees the answer privately, and taps "got it" or "missed it". The child never needs a screen. Missed cards come back sooner.
- **Every card shows its source.** Each card quotes the line from the photographed page it came from. Cards the AI was unsure about are marked CHECK THIS. Parents can edit or delete any card.
- **Test plan.** Pick the test date and get short daily sessions that lead up to it, with checkboxes.
- **Weak spots.** Misses collect in one place, and "More practice like these" writes new questions on the same ideas.
- **Homework check built into scanning.** Include photos of finished homework with the pages. Kennari marks the child's answers, the parent can correct any mark, and the misses become practice. No separate step.
- **Test readiness and a plan that follows it.** The test plan aims each day at the weakest topic, with an optional daily reminder.
- **Parent Coach in Spanish.** Explanations for the parent in Spanish, while the cards and quiz stay in the language the child is tested in.
- **Share and print.** Share a pack's material with the other parent (not the child's scores). Print the study guide (with worked examples, your highlights and notes) or a quiz with work space and a step-by-step answer key, as PDFs.
- **Add pages any time.** Up to 12 pages per scan. New pages (or finished homework) can be added to a pack later, and the child's progress stays.
- **No accounts, no child data collected.** Packs live on the phone (in its app storage, room for thousands of packs; photos for a pack in progress are kept too, so they survive Android closing the app while the camera is open). Export and import a backup file.

## Files

| File | What it is |
|---|---|
| `index.html`, `config.js`, `manifest.webmanifest`, icons | The app |
| `worker.js`, `wrangler.toml`, `test-worker.js` | Backend: holds the AI key, enforces free limits, plus an end-to-end test |
| `capacitor.config.json`, `package.json`, `package-lock.json`, `build-www.js`, `native.src.js`, `make-assets.js`, `patch-native.js`, `.github/workflows/` | Android wrapper setup and the GitHub build workflows |
| `icon-*.png`, `splash.png` | Logo, icons and splash source images |
| `privacy-policy.md` | Draft policy text for twinravensdigital.com |

## 1. Connect Gemini and deploy the backend (no command line)

1. **Get a key on the billing you already use.** Open Google AI Studio (aistudio.google.com), choose Get API key, and create the key inside the same Google Cloud project your other apps use. That keeps Kennari on the same bill.
2. **Put these files in a new GitHub repo** (upload them to the repo root, like your other apps).
3. **Connect the repo to Cloudflare.** Open the worker in the Cloudflare dashboard, go to Settings, then Builds, and connect the GitHub repo (or import the repo when you create the worker). Keep the defaults. `wrangler.toml` already sets the worker name (`kennari`) and the storage it needs, so Cloudflare deploys it for you every time you push.
4. **Add the key as a secret.** Open the worker, then Settings, then Variables and Secrets. Add a **Secret** named `GEMINI_API_KEY`, paste the key, and deploy. The key lives only on the server and never ships inside the app.
5. **Check it.** Open `https://kennari.<your-subdomain>.workers.dev/health` in a browser. You should see `"ok":true` and `"keySet":true`. If `keySet` is false, the secret was not saved or the worker was not redeployed.
6. **Put that address in `config.js`** and commit. The first real scan in the app is the final test. Prefer the command line? `npm run test:worker` does the same check and also sends a made-up sample page through Gemini.

### Your private pages: AI cost and reports

Add one more **Secret** to the worker: `ADMIN_KEY`, any long password you make up. Then open these in a browser (keep the links to yourself):

- `https://kennari.ericwoodliff.workers.dev/admin/stats?key=YOUR_ADMIN_KEY` shows Gemini's own token counts for every AI call: input, output and thinking tokens, seconds, and the cost per scan and per page, by month. Do a few real scans (different subjects, 1 page, 4 pages, 12 pages, with and without finished homework) and this page gives the exact cost to set the price from. Prices used are $0.30 / $2.50 per million tokens; set `PRICE_IN_PER_M` and `PRICE_OUT_PER_M` in `wrangler.toml` if Google changes them.
- `https://kennari.ericwoodliff.workers.dev/admin/reports?key=YOUR_ADMIN_KEY` lists what parents reported with "Report a problem" (Google Play requires this for AI-made content). Reports hold the text that was shown, the reason and an optional note, never photos or names, and are kept 180 days.

If a pack is too long for one AI answer, the server asks again for a shorter one automatically (still one scan). Photos the phone cannot open (some HEIC files) are sent as they are, because Gemini reads HEIC.

If a scan fails with `generation_failed`, check that billing is on for the Google project that owns the key and that `MODEL` in `wrangler.toml` is valid.

Limits are set in `wrangler.toml`. Each phone gets one free trial with no card: 3 days from its first scan, 3 scans (a new pack, or pages added to a pack, homework checks included) and 5 "more practice" sets (`TRIAL_DAYS`, `TRIAL_SCANS`, `TRIAL_MORE`). Subscribers get 40 scans and 60 practice sets a month (`SUB_PACKS_PER_MONTH`, `SUB_MORE_PER_MONTH`). With `REQUIRE_SUB = "0"` (testing), requests that carry neither a trial id nor a subscription fall back to 5 scans and 20 practice sets per install per month. There is also a global daily cap of 400 calls so a bug or abuse cannot run up a bill. On top of that, each network address gets 6 AI calls a minute and 60 a day (`IP_PER_MINUTE`, `IP_PER_DAY`), so one person cannot use up the daily cap by making up install IDs. Addresses are never stored, only a daily-changing one-way hash, and old counts are deleted automatically.

`ALLOWED_ORIGINS` is set to `https://localhost`, which is the Android app. Browser pages on any other website are refused. If you test the app in a desktop browser, add that address too (for example `http://localhost:8080`), or leave the variable empty while testing.

If a parent leaves the app while a pack is building, the server finishes it and keeps it for 20 minutes. The app picks it up when it opens again, and a retry of the same build is never charged twice. The default model is `gemini-3.5-flash-lite` (cheapest). Change `MODEL` to `gemini-3.5-flash` if card quality matters more than cost. Set a budget alert in Google Cloud as a second safety net.

Honest limit: the per-install counter can be reset by reinstalling the app. The per-address and global daily caps are the real protection. Before a wide launch, add Google Play Integrity checks.

## 2. Build the Android app (GitHub does it, no command line)

Two workflows in `.github/workflows` build the app on GitHub's machines, the same way deild is built. Open the repo's **Actions** tab, pick one, and press **Run workflow**. When it finishes, the file is under **Artifacts** at the bottom of the run page.

- **Android test build**: a debug APK to install on your phone for testing. Needs no secrets.
- **Android release bundle (for Google Play)**: the signed `.aab` for Play Console. Each run gets a higher version number automatically. It needs four repository secrets (Settings > Secrets and variables > Actions): `ANDROID_KEYSTORE_B64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`. You can use the same upload keystore as deild.

What each run does: installs the packages from `package-lock.json`, runs `build-www.js` (copies the app files, adds the PDF maker, and bundles the native plugins from `native.src.js` into `native.js`), creates the Android project, makes the icons from the logo files, then runs `patch-native.js`. That gives a white launch screen and light mode only (no black flash, same fix as deild), the CAMERA permission, a white status-bar icon for reminders, and removes the exact-alarm permission. For the release it also adds signing, the version number and code shrinking.

Native plugins the app uses:

| Plugin | Why |
|---|---|
| `@capacitor/app` | The phone's back button goes back a screen instead of closing the app |
| `@capacitor/camera` | Take photo and From gallery: opens reliably, turns HEIC photos into JPEG, and brings a photo back if Android closed Kennari while the camera was open |
| `@capacitor/filesystem` + `@capacitor/share` | Export backup, share a pack, print a quiz (the WebView cannot download files) |
| `@capacitor-community/text-to-speech` | Read aloud (the WebView has no built-in voices) |
| `@capacitor/local-notifications` | Daily test-plan reminders (asks for notification permission the first time) |
| `@capacitor/splash-screen` | Hides the launch screen as soon as the app draws |
| `@capacitor/haptics` | Small vibrations on answers, card flips, tabs and rewards |
| `jspdf` | Builds the printable quiz PDF on the phone |

Adding a plugin later means adding it to `package.json`, `package-lock.json` and `native.src.js`.

The app is light mode only on purpose. The splash screen is large (logo, name and tagline on white) and fades out after the first screen draws. On Android 12 and newer the system draws its own small launch icon, so `patch-native.js` makes that one blank and lets the big in-app splash take over.

First launch shows a short tour for parents, with a sample pack they can open without using a free scan. It can be replayed from Settings. A "My child" profile is created automatically; tapping it adds a name and grade.

### Look and feel

- Screens slide in and out like a native app (the View Transitions feature of the phone's Chrome WebView), with a simple slide-in fallback on older phones.
- Pack sections (Coach, Cards, Guide, Quiz) are a bottom tab bar; the header shrinks as you scroll.
- Subject and grade are tappable chips, and the test date uses Kennari's own date picker. Sheets can be pulled down to close.
- The font is Nunito, bundled in the app as `nunito.woff2` (SIL Open Font License, see `nunito-OFL.txt`), so nothing loads from the internet.
- `patch-native.js` also matches the status and navigation bars to the app (with dark icons), adds a "New study pack" shortcut on a long press of the app icon, adds the themed (monochrome) icon for Android 13+, and turns on Android's predictive back gesture. Run it after the icon step so the themed icon can be added.

### Test on a real phone before release

- Read aloud on a flash card, and Settings > Test the voice
- Settings > Export backup, and pack menu > Share this pack / Print a quiz (the share sheet should open)
- Test plan > turn on the daily reminder, set it a few minutes ahead, and check the notification opens the pack
- The back button from a pack, a quiz, the plan and homework results, and the swipe-back gesture (on the home screen it should show the system's back-to-home preview)
- Vibrations on Got it / Missed it and quiz answers
- Long-press the app icon > New study pack
- With themed icons turned on (Wallpaper & style), the Kennari icon turns one color
- The status bar icons are dark and readable on every screen

## 3. Play Console checklist

- Privacy policy URL: publish `privacy-policy.md` on twinravensdigital.com (edit the contact line).
- Target audience: choose **18 and over / parents**. Do not select children. If a child ever uses the app on the parent's phone, that is fine, but the app must not be directed at children, or the Families policy applies.
- Data safety form: photos (pages, including any finished homework) are sent to the server to build the pack and check the homework, and are not stored; an anonymous install ID is used for usage limits; network addresses are only used as a daily one-way hash for abuse limits; no account, no location, no ads, no microphone. Data is encrypted in transit. Notifications are scheduled on the phone.
- Make sure billing is turned on for the Google Cloud project that owns the Gemini key. The privacy policy says Google does not train on the content, which is only true for the paid tier.
- Families risk: stickers, confetti and report cards appeal to kids, and Google can treat an app as "mixed audience" because of that. Keep the store listing, screenshots and description clearly aimed at parents.
- Account deletion: not required, because there are no accounts. The in-app "Delete all packs" covers local data.
- App access: no login, nothing to provide to reviewers.
- Store listing should say it can make mistakes and that answers should be checked against the page.
- Data safety form: "Device or other IDs" is collected (a one-way code made from the device ID, for the free trial and fraud prevention), and purchase history is handled by Google Play and RevenueCat. Nothing is shared for advertising.

## Ideas for after v1

Teach-back (the child explains an idea out loud and gets feedback; removed from v1, the earlier code is in the git history); spelling lists with audio; combine packs for a unit test; step-by-step help for one problem; Google Play Integrity check; full Spanish app screens (today only the Parent Coach content is in Spanish).

## Subscriptions and the free trial

- $3.99 a month or $29.99 a year, through Google Play, checked with RevenueCat. Nobody signs in.
- Free trial: 3 days, 3 scans and 5 practice sets per phone, no card. The 3 days start with the first scan, not when the app is installed. It is run by the worker against a one-way code made from the phone's device ID, so reinstalling does not start a new trial.
- No paywall when the app opens (Google Play rejected Schooled for a first-open paywall whose prices did not load). The subscribe screen only appears when a scan or "more practice" needs a subscription, or when the parent taps Subscribe on the home screen or in Settings. Packs already made always stay open.
- The worker decides who may scan (`gate()` in `worker.js`). The app sends `X-RC-User` (RevenueCat's id) and `X-Device` (the trial code) with every request.

### Before launch (one time)

1. **Google Play Console** > Kennari > Monetize > Subscriptions: create one subscription with product ID `kennari_pro`, and two auto-renewing base plans: monthly at $3.99 and yearly at $29.99. Do not add a free-trial offer (the trial is in the app).
2. **RevenueCat** (app.revenuecat.com): create a project "Kennari", add a Google Play app with package `com.twinravensdigital.kennari`, and give it the Play service account file (the same one Schooled uses works once it has access to Kennari in Play Console > Users and permissions). Then:
   - Entitlements: add `kennari_pro`.
   - Products: import the monthly and yearly base plans and attach both to `kennari_pro`.
   - Offerings: make the default offering current, with a Monthly package and an Annual package.
3. **Keys**:
   - RevenueCat > API keys > the public Google Play key (starts with `goog_`): add it in GitHub, kennari repo > Settings > Secrets and variables > Actions > New repository secret, name `RC_ANDROID_KEY`.
   - RevenueCat > API keys > a secret key (starts with `sk_`): add it in Cloudflare > Workers > kennari > Settings > Variables and Secrets > Add, type Secret, name `REVENUECAT_SECRET`.
4. Run **Android release bundle** in the Actions tab, upload the `.aab` to Internal testing, and add yourself under Play Console > Settings > License testing so test purchases are free.
5. Right before submitting for review: in `wrangler.toml` set `REQUIRE_SUB = "1"` and upload it (Cloudflare redeploys the worker). Reset nothing else: the trial and subscriber limits are already the launch values.

