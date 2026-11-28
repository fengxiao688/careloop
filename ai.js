/* CareLoop — Firebase AI Logic (hybrid inference) layer.
 *
 * All AI in this app goes through Firebase AI Logic (firebase/ai, SDK v13.3.0):
 *   - Daily summaries, family updates and Q&A use a hybrid model with
 *     InferenceMode.PREFER_ON_DEVICE, so Gemini Nano answers on-device when it
 *     is available and the SDK falls back to gemini-3.5-flash-lite in the cloud.
 *   - The weekly insights report uses PREFER_IN_CLOUD with structured JSON
 *     output, because it needs the bigger cloud model and multi-day reasoning.
 *   - Every response reports result.response.inferenceSource ('ON_DEVICE' or
 *     'IN_CLOUD'), which the UI shows as a badge next to each answer.
 *   - On-device inference uses the Chrome Prompt API; it needs Chrome 139+
 *     on desktop with chrome://flags/#prompt-api-for-gemini-nano-multimodal-input
 *     enabled. initializeDeviceModel() is called on the first user gesture.
 *
 * If no Firebase config is present (config.js missing or still placeholder),
 * the app runs in clearly-labelled PREVIEW mode: the AI buttons return
 * deterministic template text built from the actual log entries, so the UI
 * flow can be reviewed without a Firebase project. Preview output is never
 * presented as AI output.
 */

const CLOUD_MODEL = 'gemini-3.5-flash-lite'; // free-tier text model, Gemini Developer API

let firebaseConfig = null;   // null => preview mode
let app = null;
let ai = null;
let hybridModel = null;      // PREFER_ON_DEVICE
let deviceOnlyModel = null;  // ONLY_ON_DEVICE — used when the user flips the privacy switch
let cloudModel = null;       // PREFER_IN_CLOUD (weekly insights, structured JSON)
let deviceModelInitStarted = false;
let privacyMode = false;     // when true, no request may leave the device

/** When true, hybrid features use ONLY_ON_DEVICE and cloud features refuse. */
export function setPrivacyMode(on) { privacyMode = !!on; }

export const AIState = {
  configured: false,
  preview: true,
  deviceStatus: 'unknown', // 'available' | 'downloading' | 'downloadable' | 'unavailable' | 'unsupported'
  deviceDownloadProgress: null,
  online: navigator.onLine,
};

/* ------------------------------------------------------------------ */
/* Setup                                                               */
/* ------------------------------------------------------------------ */

export async function initAI(onStatus) {
  // Load the user's Firebase config (config.js is gitignored; see config.example.js).
  try {
    const mod = await import('./config.js');
    const cfg = mod.default || mod.firebaseConfig;
    if (cfg && cfg.apiKey && !String(cfg.apiKey).includes('PASTE_')) {
      firebaseConfig = cfg;
    }
  } catch {
    firebaseConfig = null; // config.js not present yet — preview mode
  }

  AIState.configured = !!firebaseConfig;
  AIState.preview = !firebaseConfig;

  // Probe the on-device model for the status UI (informational only;
  // the SDK itself decides availability at request time).
  await probeDeviceModel();

  if (!firebaseConfig) {
    onStatus?.({ type: 'preview' });
    return AIState;
  }

  try {
    const { initializeApp } = await import('firebase/app');
    const { getAI, getGenerativeModel, GoogleAIBackend, InferenceMode, SchemaType } =
      await import('firebase/ai');

    app = initializeApp(firebaseConfig);

    // App Check (debug provider for local development / submission demo).
    // The console enforces App Check for AI Logic; the debug token printed in
    // the browser console must be safelisted in Firebase console > App Check.
    if (firebaseConfig.appCheckDebug) {
      try {
        const { initializeAppCheck, ReCaptchaV3Provider } =
          await import('firebase/app-check');
        self.FIREBASE_APPCHECK_DEBUG_TOKEN = true;
        initializeAppCheck(app, {
          provider: new ReCaptchaV3Provider(firebaseConfig.recaptchaSiteKey || 'debug'),
          isTokenAutoRefreshEnabled: true,
        });
      } catch (e) {
        console.warn('[CareLoop] App Check debug setup failed; continuing without it.', e);
      }
    }

    ai = getAI(app, { backend: new GoogleAIBackend() });

    // Hybrid model: on-device first, cloud fallback. Used for private daily work.
    hybridModel = getGenerativeModel(ai, {
      mode: InferenceMode.PREFER_ON_DEVICE,
      inCloudParams: { model: CLOUD_MODEL },
    });

    // On-device-only model: same features, but the SDK is forbidden from
    // falling back to the cloud. Used when the privacy switch is on.
    deviceOnlyModel = getGenerativeModel(ai, {
      mode: InferenceMode.ONLY_ON_DEVICE,
    });

    // Cloud-preferred model with structured JSON output for the weekly report.
    cloudModel = getGenerativeModel(ai, {
      mode: InferenceMode.PREFER_IN_CLOUD,
      inCloudParams: { model: CLOUD_MODEL },
      generationConfig: {
        responseMimeType: 'application/json',
        responseSchema: {
          type: SchemaType.OBJECT,
          properties: {
            overall: { type: SchemaType.STRING },
            moodTrend: { type: SchemaType.STRING },
            sleepTrend: { type: SchemaType.STRING },
            medicationAdherence: { type: SchemaType.STRING },
            trends: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
            concerns: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
            suggestions: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } },
          },
        },
      },
    });

    onStatus?.({ type: 'ready' });
  } catch (e) {
    console.error('[CareLoop] Firebase init failed — falling back to preview mode.', e);
    AIState.configured = false;
    AIState.preview = true;
    onStatus?.({ type: 'error', error: e });
  }
  return AIState;
}

/** Probe Chrome's Prompt API so the UI can say whether Gemini Nano is ready. */
export async function probeDeviceModel() {
  try {
    if (typeof LanguageModel === 'undefined' || !LanguageModel.availability) {
      AIState.deviceStatus = 'unsupported';
      return AIState.deviceStatus;
    }
    AIState.deviceStatus = await LanguageModel.availability();
  } catch {
    AIState.deviceStatus = 'unsupported';
  }
  return AIState.deviceStatus;
}

/**
 * Must be called on a user gesture before the first on-device request.
 * Starts the Gemini Nano download if needed; progress is reported via callback.
 */
export function ensureDeviceModel(onProgress) {
  if (!hybridModel || deviceModelInitStarted) return;
  deviceModelInitStarted = true;
  try {
    hybridModel.initializeDeviceModel((fraction) => {
      AIState.deviceDownloadProgress = fraction;
      onProgress?.(fraction);
    });
    // Warm up the on-device-only model too, so the privacy switch is instant.
    deviceOnlyModel?.initializeDeviceModel(() => {});
  } catch (e) {
    console.warn('[CareLoop] initializeDeviceModel failed (cloud fallback still works).', e);
  }
}

/* ------------------------------------------------------------------ */
/* Shared call helper                                                  */
/* ------------------------------------------------------------------ */

/**
 * Runs one single-turn generation and returns { text, source, model } where
 * source is 'ON_DEVICE' | 'IN_CLOUD' | 'PREVIEW' | 'UNKNOWN'.
 */
async function runGeneration(model, prompt, { previewText, onProgress } = {}) {
  ensureDeviceModel(onProgress);

  if (AIState.preview || !model) {
    return { text: previewText, source: 'PREVIEW', model: 'template (no AI yet)' };
  }

  // Privacy mode: hybrid features must stay on-device — never the cloud model.
  const effectiveModel = privacyMode && model === hybridModel && deviceOnlyModel
    ? deviceOnlyModel
    : model;

  const result = await effectiveModel.generateContent(prompt);
  const response = result.response;
  const source = response.inferenceSource || 'UNKNOWN';
  const modelName = source === 'ON_DEVICE' ? 'Gemini Nano (on-device)' : CLOUD_MODEL + ' (cloud)';
  return { text: response.text(), source, model: modelName };
}

/* ------------------------------------------------------------------ */
/* The four AI features                                                */
/* ------------------------------------------------------------------ */

function entriesToText(entries, person) {
  return entries
    .map((e) => {
      const bits = [
        `${e.date}: mood ${e.mood ?? '—'}/5`,
        e.sleep != null ? `slept ${e.sleep}h` : null,
        e.meds ? `medication: ${e.meds}` : null,
        e.meals?.length ? `meals: ${e.meals.join(', ')}` : 'no meals recorded',
        e.notes ? `notes: ${e.notes}` : null,
      ].filter(Boolean).join('; ');
      return `- ${bits}`;
    })
    .join('\n') || '(no entries yet)';
}

export async function summarizeToday(todayEntry, person, onProgress) {
  const context = entriesToText(todayEntry ? [todayEntry] : [], person);
  const prompt = `You are a calm, practical helper for a family caregiver. Summarise today's care log for ${person || 'their loved one'} in 3-5 plain sentences. Be factual and gentle; note anything that changed versus a normal day. Do not diagnose or give medical advice. If a note mentions something worrying, say plainly that it may be worth mentioning to the doctor.\n\nToday's log:\n${context}`;
  const previewText =
    `PREVIEW summary (template — connect Firebase for live AI): Today was a ${['', 'difficult', 'low', 'okay', 'calm', 'bright'][todayEntry?.mood ?? 3]} day for ${person || 'your loved one'}. ` +
    (todayEntry?.sleep != null ? `They slept ${todayEntry.sleep} hours. ` : '') +
    (todayEntry?.meds ? `Medication: ${todayEntry.meds}. ` : '') +
    (todayEntry?.notes ? `Notes: ${todayEntry.notes}` : 'No extra notes were written today.');
  return runGeneration(hybridModel, prompt, { previewText, onProgress });
}

export async function draftFamilyUpdate(todayEntry, weekEntries, person, onProgress) {
  const context = entriesToText(todayEntry ? [todayEntry] : [], person);
  const prompt = `You are a calm, practical helper for a family caregiver. Draft a short, warm text message (under 90 words) that the caregiver can send to siblings to update them on how ${person || 'Mum'} is doing today. Use plain language, no medical jargon. Be honest but reassuring; do not invent details that are not in the log. Do not diagnose or give medical advice. Sign off with "Love" and no name.\n\nToday's log:\n${context}`;
  const previewText =
    `PREVIEW family update (template — connect Firebase for live AI):\n\nHi everyone — quick update on ${person || 'Mum'} today. ` +
    (todayEntry?.notes ? `${todayEntry.notes} ` : 'Nothing out of the ordinary to report. ') +
    (todayEntry?.sleep != null ? `She slept ${todayEntry.sleep} hours last night. ` : '') +
    `I'll keep you posted if anything changes. Love`;
  return runGeneration(hybridModel, prompt, { previewText, onProgress });
}

export async function askAboutWeek(question, weekEntries, person, onProgress) {
  const context = entriesToText(weekEntries, person);
  const prompt = `You are a calm, practical helper for a family caregiver. Answer this one question about the past week's care log for ${person || 'their loved one'}, using ONLY the facts in the log below. Keep the answer under 120 words, plain language, no medical jargon. If the log does not contain enough information, say so honestly instead of guessing. Do not diagnose or give medical advice.\n\nQuestion: ${question}\n\nWeek's log:\n${context}`;
  const previewText =
    `PREVIEW answer (template — connect Firebase for live AI): I can only answer this properly with live AI connected. From the log itself: ${weekEntries.length} day(s) recorded this week` +
    (weekEntries.some((e) => e.sleep != null)
      ? `, with sleep ranging from ${Math.min(...weekEntries.filter((e) => e.sleep != null).map((e) => e.sleep))} to ${Math.max(...weekEntries.filter((e) => e.sleep != null).map((e) => e.sleep))} hours`
      : '') +
    '. Connect Firebase to get a real answer.';
  return runGeneration(hybridModel, prompt, { previewText, onProgress });
}

export async function weeklyInsights(weekEntries, person, onProgress) {
  const context = entriesToText(weekEntries, person);
  const prompt = `You are a calm, practical helper for a family caregiver. Analyse this week's care log for ${person || 'their loved one'} and return a JSON object with these fields: overall (one-paragraph summary), moodTrend, sleepTrend, medicationAdherence (short factual statement), trends (array of 2-4 short observations), concerns (array of 0-3 things worth mentioning to the doctor, or empty), suggestions (array of 2-4 gentle, practical suggestions for next week). Plain language, no medical jargon. Do not diagnose. Do not invent facts not in the log.\n\nWeek's log:\n${context}`;

  // Preview: build the same JSON shape from the real entries, rule-based.
  const moods = weekEntries.map((e) => e.mood).filter((m) => m != null);
  const avgMood = moods.length ? (moods.reduce((a, b) => a + b, 0) / moods.length).toFixed(1) : '—';
  const previewObj = {
    overall: `PREVIEW report (template — connect Firebase for live AI): ${weekEntries.length} day(s) logged this week. Average mood ${avgMood}/5.`,
    moodTrend: moods.length ? `Average mood ${avgMood}/5 across ${moods.length} logged day(s).` : 'No mood entries this week.',
    sleepTrend: 'Sleep data is summarised from the log once live AI is connected.',
    medicationAdherence: weekEntries.filter((e) => e.meds === 'all').length + ' of ' + weekEntries.length + ' logged day(s) had all doses taken.',
    trends: ['Template trend: connect Firebase to see real patterns.'],
    concerns: [],
    suggestions: ['Connect Firebase to get personalised suggestions.'],
  };

  if (AIState.preview || !cloudModel) {
    return { text: JSON.stringify(previewObj), source: 'PREVIEW', model: 'template (no AI yet)', parsed: previewObj };
  }

  // Privacy mode forbids cloud requests entirely — the UI disables this button,
  // but refuse here too so no code path can leak a week of health notes.
  if (privacyMode) {
    throw new Error('Weekly insights are paused while “Keep everything on this device” is on — they need the cloud model.');
  }

  ensureDeviceModel(onProgress);
  const result = await cloudModel.generateContent(prompt);
  const response = result.response;
  const source = response.inferenceSource || 'UNKNOWN';
  const raw = response.text();
  let parsed = null;
  try {
    parsed = JSON.parse(raw);
  } catch {
    parsed = null; // UI falls back to showing the raw text
  }
  return {
    text: raw,
    source,
    model: source === 'ON_DEVICE' ? 'Gemini Nano (on-device)' : CLOUD_MODEL + ' (cloud)',
    parsed,
  };
}
