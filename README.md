# Kennari

*Kennari* is Old Norse and Icelandic for "teacher". The parent is the teacher; the app is the lesson plan.

Parents photograph workbook or textbook pages. Kennari builds a study pack: a Parent Coach, flashcards, a study guide, a practice quiz and a test plan. Everything about the child stays on the phone.

## What makes it different from Quizlet, Knowt and similar

- **Parent Coach.** Plain-language "say it like this" explanations, common mistakes, and how the material may be taught now. Built for a parent who has not seen the material in years.
- **Quiz your child out loud.** The parent reads the question, sees the answer privately, and taps "got it" or "missed it". The child never needs a screen. Missed cards come back sooner.
- **Every card shows its source.** Each card quotes the line from the photographed page it came from. Cards the AI was unsure about are marked CHECK THIS. Parents can edit or delete any card.
- **Test plan.** Pick the test date and get short daily sessions that lead up to it, with checkboxes.
- **Weak spots.** Misses collect in one place, and "More practice like these" writes new questions on the same ideas.
- **No accounts, no child data collected.** Packs live on the phone. Export and import a backup file.

## Files

| File | What it is |
|---|---|
| `index.html`, `config.js`, `manifest.webmanifest`, icons | The app |
| `worker.js`, `wrangler.toml` | Backend: holds the AI key, enforces free limits |
| `capacitor.config.json`, `package.json`, `copy-web.js`, `make-assets.js`, `patch-native.js` | Android wrapper setup |
| `icon-*.png`, `splash.png` | Logo, icons and splash source images |
| `privacy-policy.md` | Draft policy text for twinravensdigital.com |

## 1. Deploy the backend

```
npm install
npx wrangler login
npx wrangler secret put GEMINI_API_KEY
npm run deploy:worker
```

Copy the `https://kennari.<your-subdomain>.workers.dev/` address it prints into `config.js`.

Free limits are set in `wrangler.toml`: 5 packs and 20 "more practice" sets per install per month, and a global daily cap of 400 calls so a bug or abuse cannot run up a bill. The default model is `gemini-3.5-flash-lite` (cheapest, same Google billing as your other apps). Change `MODEL` in `wrangler.toml` to `gemini-3.5-flash` if card quality matters more than cost. Set a budget alert in Google Cloud as a second safety net.

Honest limit: the per-install counter can be reset by reinstalling the app. The global daily cap is the real protection. Before a wide launch, add Google Play Integrity checks.

## 2. Build the Android app

```
npm install
npm run web
npx cap add android
npm run patch
npm run icons
npm run sync
npm run open
```

What those do: `patch` makes the launch screen white and forces light mode, so there is no dark or black flash when the app opens (same fix as deild), and adds the CAMERA permission so "Take photo" works. `icons` turns the logo files in this folder into the Android launcher icons and splash images. `sync` copies the web files into the app.

Then in Android Studio:

1. Confirm the target API is 36 (Capacitor 8 should already do this; check `android/variables.gradle`).
2. Build a signed release bundle (.aab). Keep the keystore out of git.

The app is light mode only on purpose. It also has its own splash screen (logo on white) that fades out after the first screen draws.

## 3. Play Console checklist

- Privacy policy URL: publish `privacy-policy.md` on twinravensdigital.com (edit the contact line).
- Target audience: choose **18 and over / parents**. Do not select children. If a child ever uses the app on the parent's phone, that is fine, but the app must not be directed at children, or the Families policy applies.
- Data safety form: photos are sent to the server to build the pack and are not stored; an anonymous install ID is used for usage limits; no account, no location, no ads. Data is encrypted in transit.
- Account deletion: not required, because there are no accounts. The in-app "Delete all packs" covers local data.
- App access: no login, nothing to provide to reviewers.
- Store listing should say it can make mistakes and that answers should be checked against the page.
- If you add a paid tier later, use Google Play Billing (Play requires it for digital subscriptions).

## Ideas for after v1

Subscription for more packs; photo of a finished worksheet to find which problems were wrong; spelling lists with audio; share a pack with the other parent via a file or link; Google Play Integrity check.
