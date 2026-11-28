# CareLoop — a private daily care log for family caregivers

**Built for the #BuildHybridAI 2026 hackathon (Google / Firebase, Devpost).**
Web (Chrome) entry. Open source under the Apache License 2.0.

## The idea in one sentence

Family caregivers of a loved one with dementia keep scattered notes about each
day; CareLoop turns those notes into a clear daily summary, a message to send
to the family, and a weekly picture of how their loved one is really doing —
with the private daily work done **on-device by Gemini Nano**, and only the
deeper weekly analysis sent to **Gemini in the cloud through Firebase AI Logic**.

## Who it is for

The adult daughter, son, or spouse caring for a parent or partner with
dementia at home. They are not tech people, they are tired, and the notes they
keep are health notes about someone they love — the most private data there
is. That is exactly why the hybrid split matters: daily, sensitive work never
leaves the device; the cloud is used only for the one job that needs a bigger
model, only when the caregiver asks for it, and only when they are online.

## What it does

| Feature | Where it runs | Why that route |
|---|---|---|
| **Summarise today** — 3–5 plain sentences from today's log | On-device preferred (`PREFER_ON_DEVICE`) | Private health notes stay on the device |
| **Draft a family update** — warm message to send to siblings | On-device preferred (`PREFER_ON_DEVICE`) | Private; works offline |
| **Ask about this week** — one question over the week's log | On-device preferred (`PREFER_ON_DEVICE`) | Private; single-turn, which is what on-device supports |
| **Weekly insights report** — sleep/mood trends, medication adherence, concerns worth mentioning to the doctor, suggestions | Cloud preferred (`PREFER_IN_CLOUD`, structured JSON) | Needs multi-day reasoning and a bigger model |
| **Privacy switch** — "Keep everything on this device" | `ONLY_ON_DEVICE` for daily features; cloud features refuse | The caregiver controls the boundary, not the app |
| **Week view, log form, sample week, export / erase** | Local only (localStorage) | No account, no server copy of entries |

Every AI answer shows a badge: **On-device · Gemini Nano** or
**Cloud · Gemini 3.5 Flash-Lite via Firebase AI Logic**, read from
`result.response.inferenceSource`. The header also shows live status for the
on-device model, connectivity, and Firebase.

## How hybrid inference is implemented

All AI goes through Firebase AI Logic (`firebase/ai`, JS SDK **v13.3.0**,
loaded from the official gstatic CDN — no build step, no backend):

```js
import { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode } from 'firebase/ai';

const ai = getAI(app, { backend: new GoogleAIBackend() });

// Private daily work: on-device first, cloud fallback
const hybridModel = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_ON_DEVICE,
  inCloudParams: { model: 'gemini-3.5-flash-lite' }, // free-tier text model
});

// Privacy mode: on-device only, no fallback allowed
const deviceOnlyModel = getGenerativeModel(ai, { mode: InferenceMode.ONLY_ON_DEVICE });

// Weekly report: cloud first, structured JSON output
const cloudModel = getGenerativeModel(ai, {
  mode: InferenceMode.PREFER_IN_CLOUD,
  inCloudParams: { model: 'gemini-3.5-flash-lite' },
  generationConfig: { responseMimeType: 'application/json', responseSchema: { /* … */ } },
});

// Called on the first user gesture, before any on-device request:
hybridModel.initializeDeviceModel((fraction) => { /* download progress */ });

// Which route served a request:
const result = await hybridModel.generateContent(prompt);
result.response.inferenceSource; // 'ON_DEVICE' | 'IN_CLOUD'
```

Key files:

- `index.html` — the single-page app shell (English UI).
- `styles.css` — warm, calm, large-type design for a caregiver audience.
- `app.js` — local state (localStorage), week view, log form, UI wiring.
- `ai.js` — **all Firebase AI Logic code lives here**: init, App Check debug
  provider, the three model instances, the four features, preview mode.
- `config.example.js` — copy to `config.js` (gitignored) and paste your
  Firebase web app config. **Never commit `config.js`.**
- `firebase.json` — Firebase Hosting config (`firebase deploy`).

## Run it locally

```bash
# 1. Copy the config template and paste your Firebase web app config:
cp config.example.js config.js
#    (edit config.js — see USER-STEPS.md for where the values come from)

# 2. Serve the folder (any static server works):
python3 -m http.server 8080
#    then open http://localhost:8080

# 3. In Chrome 139+ on desktop, enable the on-device model flag:
#    chrome://flags/#prompt-api-for-gemini-nano-multimodal-input  →  Enabled
#    Restart Chrome. First use downloads Gemini Nano in the background;
#    the app shows download progress.
```

Without a `config.js`, the app runs in **preview mode**: the AI buttons return
clearly-labelled template text built from your real entries, so the UI flow
can be reviewed. Preview output is watermarked "PREVIEW — template, not AI"
and is never presented as AI output.

## Deploy (Firebase Hosting)

```bash
npm install -g firebase-tools   # once
firebase login
firebase deploy --only hosting
```

Note: `config.js` is gitignored and excluded from hosting deploys by
`firebase.json`, so the deployed site needs `config.js` present in the deploy
directory. For the demo, copy your filled `config.js` into the folder before
deploying, or paste the config via the Firebase console's hosting workflow.
(For the hackathon demo, the debug App Check token must be safelisted in the
Firebase console — see USER-STEPS.md.)

## On-device requirements (for the demo video)

- **Chrome 139+ on desktop** (Windows/Mac/Linux).
- Flag: `chrome://flags/#prompt-api-for-gemini-nano-multimodal-input` → **Enabled**, then restart Chrome.
- Optional: pre-download Gemini Nano before recording — open DevTools console and run `await LanguageModel.create();` until `await LanguageModel.availability()` returns `"available"`.
- If Gemini Nano is not ready during the demo, the app still works: requests fall back to the cloud and the badge says so. That fallback is itself part of the demo.

## What was tested

- `node --check` on `ai.js` / `app.js`; HTML structure and all asset paths verified by serving locally and fetching the page.
- Firebase JS SDK v13.3.0 CDN modules verified to exist and to export `getAI`, `getGenerativeModel`, `GoogleAIBackend`, `InferenceMode`, `SchemaType`, `initializeDeviceModel`, and `inferenceSource`.
- UI rendered and exercised in preview mode (log form, sample week, all four AI buttons, privacy switch, export/erase).
- **Not tested live:** real Gemini Nano inference and real cloud inference — this VM has no Chrome with the Prompt API and no Firebase project yet. The user creates the Firebase project and records the live demo (see USER-STEPS.md). Code is defensive: availability is probed, `initializeDeviceModel` progress is shown, every call falls back gracefully, and errors are shown in plain language.

## Privacy & safety notes

- Log entries are stored only in this browser (localStorage). There is no account and no server copy.
- Daily features are designed so health notes stay on-device; the weekly report is the only cloud call, and it only happens when the caregiver taps the button.
- This app is a personal organisation tool, not a medical device. It does not diagnose and does not replace professional advice. Prompts instruct the model to say plainly when something may be worth mentioning to the doctor.

## License

Apache License 2.0 — see `LICENSE`.
