/* CareLoop — UI + local state.
 * Entries live only in this browser (localStorage). No account, no server copy.
 * AI calls go through ai.js (Firebase AI Logic). This file never talks to the
 * network except through ai.js.
 */

import {
  initAI, AIState, probeDeviceModel, setPrivacyMode,
  summarizeToday, draftFamilyUpdate, askAboutWeek, weeklyInsights,
} from './ai.js';

const STORE_KEY = 'careloop.entries.v1';
const PERSON_KEY = 'careloop.person.v1';
const PRIVACY_KEY = 'careloop.privacy.v1';

const MOODS = {
  5: { word: 'Bright', emoji: '😊' },
  4: { word: 'Calm', emoji: '🙂' },
  3: { word: 'Okay', emoji: '😐' },
  2: { word: 'Low', emoji: '😟' },
  1: { word: 'Agitated', emoji: '😣' },
};

/* ------------------------------------------------------------------ */
/* State                                                               */
/* ------------------------------------------------------------------ */

let entries = loadEntries();          // { 'YYYY-MM-DD': entry }
let person = localStorage.getItem(PERSON_KEY) || 'Mum';
let privacyMode = localStorage.getItem(PRIVACY_KEY) === '1';
let selectedDate = isoDate(new Date());

function loadEntries() {
  try { return JSON.parse(localStorage.getItem(STORE_KEY) || '{}'); } catch { return {}; }
}
function saveEntries() {
  localStorage.setItem(STORE_KEY, JSON.stringify(entries));
}

function isoDate(d) {
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}
function parseISO(s) { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); }
function fmtDay(d) { return d.toLocaleDateString('en-GB', { weekday: 'short' }); }
function fmtDate(d) { return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); }

/** Monday..Sunday of the week containing today. */
function thisWeekDates() {
  const today = new Date();
  const dow = (today.getDay() + 6) % 7; // Monday = 0
  const monday = new Date(today); monday.setDate(today.getDate() - dow);
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(monday); d.setDate(monday.getDate() + i); return d;
  });
}
function weekEntries() {
  return thisWeekDates().map((d) => entries[isoDate(d)]).filter(Boolean);
}

/* ------------------------------------------------------------------ */
/* Sample data (realistic week, dates relative to today)               */
/* ------------------------------------------------------------------ */

const SAMPLE_NOTES = [
  { mood: 4, sleep: 6.5, meds: 'all', meals: ['Breakfast', 'Lunch', 'Dinner'],
    notes: 'Good morning — Mum recognised me straight away and we looked at old photos together. She ate all her lunch. A little tired by evening.' },
  { mood: 3, sleep: 5, meds: 'all', meals: ['Breakfast', 'Dinner'],
    notes: 'Restless night, up twice. Skipped lunch, said she wasn’t hungry. Kept asking when Dad is coming home. Calm after a walk in the garden.' },
  { mood: 2, sleep: 4.5, meds: 'some', meals: ['Breakfast', 'Lunch'],
    notes: 'Sundowning was bad today — agitated from about 4pm, tried to leave the house twice. Forgot her evening tablets; will mention it to the GP. Hard day.' },
  { mood: 4, sleep: 7, meds: 'all', meals: ['Breakfast', 'Lunch', 'Dinner'],
    notes: 'Much better after a full night’s sleep. She helped fold laundry and sang along to the radio. Ate really well at dinner.' },
  { mood: 3, sleep: 6, meds: 'all', meals: ['Lunch', 'Dinner'],
    notes: 'Quiet day. Didn’t want breakfast. The carer visit went well — Mum enjoyed the company. Asked about her sister three times.' },
  { mood: 5, sleep: 7.5, meds: 'all', meals: ['Breakfast', 'Lunch', 'Dinner'],
    notes: 'Lovely day — her granddaughter visited and Mum was bright and chatty for hours. Best mood all week. She even asked to bake biscuits.' },
  { mood: 3, sleep: 6, meds: 'all', meals: ['Breakfast', 'Lunch'],
    notes: 'A bit confused this morning about where she is, but settled after breakfast. Refused dinner, said she already ate. Keeping an eye on appetite.' },
];

function loadSampleWeek() {
  const dates = thisWeekDates();
  dates.forEach((d, i) => {
    const s = SAMPLE_NOTES[i % SAMPLE_NOTES.length];
    entries[isoDate(d)] = { date: isoDate(d), person, ...s };
  });
  saveEntries();
  renderWeek();
  setStatus('Sample week loaded — try the AI studio below.');
}

/* ------------------------------------------------------------------ */
/* Rendering                                                           */
/* ------------------------------------------------------------------ */

const $ = (sel) => document.querySelector(sel);

function renderWeek() {
  const grid = $('#weekGrid');
  const todayISO = isoDate(new Date());
  grid.innerHTML = '';
  for (const d of thisWeekDates()) {
    const iso = isoDate(d);
    const e = entries[iso];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'day-card' + (iso === todayISO ? ' today' : '') +
      (iso === selectedDate ? ' selected' : '') + (e ? '' : ' empty');
    if (e) {
      const m = MOODS[e.mood] || MOODS[3];
      btn.innerHTML =
        `<span class="day-name">${fmtDay(d)}${iso === todayISO ? ' · Today' : ''}</span>
         <span class="day-date">${fmtDate(d)}</span>
         <span class="day-mood" aria-hidden="true">${m.emoji}</span>
         <span class="day-mood-word">${m.word}</span>
         <span class="day-meta">${e.sleep != null ? `Slept ${e.sleep}h · ` : ''}${e.meds === 'all' ? 'Meds ✓' : e.meds ? 'Meds: ' + e.meds : 'Meds —'}</span>
         ${e.notes ? `<span class="day-note">${escapeHtml(e.notes)}</span>` : ''}`;
    } else {
      btn.innerHTML =
        `<span class="day-name">${fmtDay(d)}${iso === todayISO ? ' · Today' : ''}</span>
         <span class="day-date">${fmtDate(d)}</span>
         <span class="day-empty-note">No entry yet — tap to add one.</span>`;
    }
    btn.addEventListener('click', () => { selectedDate = iso; fillForm(iso); renderWeek(); });
    grid.appendChild(btn);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

function fillForm(iso) {
  const e = entries[iso];
  $('#fDate').value = iso;
  $('#fPerson').value = person;
  document.querySelectorAll('input[name="mood"]').forEach((r) => { r.checked = e && Number(r.value) === e.mood; });
  $('#fSleep').value = e?.sleep ?? '';
  $('#fMeds').value = e?.meds ?? '';
  $('#fMealB').checked = e?.meals?.includes('Breakfast') ?? false;
  $('#fMealL').checked = e?.meals?.includes('Lunch') ?? false;
  $('#fMealD').checked = e?.meals?.includes('Dinner') ?? false;
  $('#fNotes').value = e?.notes ?? '';
}

function setStatus(msg) {
  $('#formStatus').textContent = msg;
  setTimeout(() => { if ($('#formStatus').textContent === msg) $('#formStatus').textContent = ''; }, 6000);
}

/* ------------------------------------------------------------------ */
/* Status pills                                                        */
/* ------------------------------------------------------------------ */

function setPill(id, text, tone) {
  const el = $(id);
  el.textContent = text;
  el.classList.remove('ok', 'warn', 'bad');
  if (tone) el.classList.add(tone);
}

function updateNetPill() {
  AIState.online = navigator.onLine;
  setPill('#pillNet', navigator.onLine ? 'Online' : 'Offline — on-device AI still works', navigator.onLine ? 'ok' : 'warn');
  updateWeeklyButton();
}

function updateDevicePill() {
  const s = AIState.deviceStatus;
  const map = {
    available: ['On-device: ready (Gemini Nano)', 'ok'],
    downloading: ['On-device: downloading model…', 'warn'],
    downloadable: ['On-device: model ready to download', 'warn'],
    unavailable: ['On-device: unavailable — cloud fallback', 'warn'],
    unsupported: ['On-device: not supported here — cloud fallback', 'warn'],
    unknown: ['On-device: checking…', ''],
  };
  const [text, tone] = map[s] || map.unknown;
  setPill('#pillDevice', text, tone);
  const detail = {
    available: 'Gemini Nano is downloaded and ready on this device. Daily summaries and family updates will run on-device — nothing leaves the browser.',
    downloading: 'Gemini Nano is downloading in the background (first use only). Daily features will use it as soon as it is ready; the cloud fills in meanwhile.',
    downloadable: 'Gemini Nano can be downloaded on this device. Tap any on-device feature and it will start the download.',
    unavailable: 'Gemini Nano is not available on this device/browser right now, so requests fall back to Gemini in the cloud via Firebase AI Logic. For on-device mode, use Chrome 139+ on desktop with chrome://flags/#prompt-api-for-gemini-nano-multimodal-input enabled.',
    unsupported: 'This browser does not expose the on-device model (Chrome 139+ on desktop required). The app still works fully via cloud fallback.',
    unknown: 'Checking on-device model…',
  }[s] || '';
  $('#modelStatusText').textContent = detail;
}

function updateAiPill() {
  if (AIState.preview) {
    setPill('#pillAi', 'AI: preview mode (no Firebase config)', 'warn');
    $('#setupBanner').hidden = false;
  } else {
    setPill('#pillAi', 'AI: Firebase AI Logic connected', 'ok');
    $('#setupBanner').hidden = true;
  }
}

function updateWeeklyButton() {
  const btn = document.querySelector('[data-ai="weekly"]');
  const blocked = privacyMode || !navigator.onLine;
  btn.disabled = blocked;
  btn.title = privacyMode
    ? 'Paused: “Keep everything on this device” is on.'
    : !navigator.onLine ? 'Paused: you are offline. Weekly insights need the cloud model.' : '';
}

/* ------------------------------------------------------------------ */
/* AI output rendering                                                 */
/* ------------------------------------------------------------------ */

function sourceBadge(source, model) {
  if (source === 'ON_DEVICE') {
    return `<span class="chip chip-device src-badge">On-device · ${escapeHtml(model)}</span><br><small>Computed on this device — your notes never left the browser.</small>`;
  }
  if (source === 'IN_CLOUD') {
    return `<span class="chip chip-cloud src-badge">Cloud · ${escapeHtml(model)}</span><br><small>Computed by Gemini in the cloud via Firebase AI Logic.</small>`;
  }
  if (source === 'PREVIEW') {
    return `<span class="preview-tag">PREVIEW — template, not AI. Add your Firebase config to enable live AI.</span>`;
  }
  return `<span class="chip chip-cloud src-badge">Hybrid · ${escapeHtml(model)}</span>`;
}

function showOutput(key, result) {
  const out = document.querySelector(`[data-output="${key}"]`);
  out.innerHTML = '';
  const badge = document.createElement('div');
  badge.innerHTML = sourceBadge(result.source, result.model);
  out.appendChild(badge);
  if (result.parsed) {
    renderWeeklyReport(out, result.parsed);
  } else {
    const body = document.createElement('div');
    body.textContent = result.text;
    out.appendChild(body);
  }
  const copy = document.createElement('button');
  copy.type = 'button';
  copy.className = 'btn btn-ghost copy-btn';
  copy.textContent = 'Copy';
  // For the weekly report, copy readable plain text instead of raw JSON.
  const copyText = result.parsed
    ? [
      result.parsed.overall,
      result.parsed.moodTrend && `Mood: ${result.parsed.moodTrend}`,
      result.parsed.sleepTrend && `Sleep: ${result.parsed.sleepTrend}`,
      result.parsed.medicationAdherence && `Medication: ${result.parsed.medicationAdherence}`,
      ...(result.parsed.trends || []).map((t) => `• ${t}`),
      ...(result.parsed.concerns || []).map((t) => `Doctor: ${t}`),
      ...(result.parsed.suggestions || []).map((t) => `Next week: ${t}`),
    ].filter(Boolean).join('\n')
    : result.text;
  copy.addEventListener('click', async () => {
    await navigator.clipboard.writeText(copyText).catch(() => {});
    copy.textContent = 'Copied ✓';
    setTimeout(() => { copy.textContent = 'Copy'; }, 2000);
  });
  out.appendChild(copy);
}

function renderWeeklyReport(out, r) {
  const section = (title, items) => {
    if (!items || (Array.isArray(items) && !items.length)) return '';
    const list = Array.isArray(items) ? items : [items];
    return `<h4>${escapeHtml(title)}</h4><ul>${list.map((i) => `<li>${escapeHtml(i)}</li>`).join('')}</ul>`;
  };
  const html = `
    ${r.overall ? `<p>${escapeHtml(r.overall)}</p>` : ''}
    ${section('Mood trend', r.moodTrend)}
    ${section('Sleep trend', r.sleepTrend)}
    ${section('Medication', r.medicationAdherence)}
    ${section('Patterns this week', r.trends)}
    ${section('Worth mentioning to the doctor', r.concerns)}
    ${section('Suggestions for next week', r.suggestions)}`;
  const div = document.createElement('div');
  div.innerHTML = html;
  out.appendChild(div);
}

function showWorking(key, msg) {
  const out = document.querySelector(`[data-output="${key}"]`);
  out.innerHTML = `<span class="spinner">${escapeHtml(msg)}</span>`;
}

function showError(key, err) {
  const out = document.querySelector(`[data-output="${key}"]`);
  out.innerHTML = `<span class="error-text">Something went wrong: ${escapeHtml(err?.message || String(err))}. ` +
    `If this keeps happening, check the Firebase config and that the App Check debug token is safelisted (see README.md).</span>`;
}

/* ------------------------------------------------------------------ */
/* AI actions                                                          */
/* ------------------------------------------------------------------ */

async function runAi(key, fn) {
  const btn = document.querySelector(`[data-ai="${key}"]`);
  btn.disabled = true;
  showWorking(key, key === 'weekly'
    ? 'Reading the whole week in the cloud…'
    : 'Thinking on this device… (first use may download the on-device model)');
  try {
    const result = await fn((fraction) => {
      showWorking(key, `Downloading the on-device model… ${Math.round(fraction * 100)}%`);
    });
    showOutput(key, result);
  } catch (err) {
    console.error('[CareLoop] AI call failed', err);
    showError(key, err);
  } finally {
    btn.disabled = key === 'weekly' ? (privacyMode || !navigator.onLine) : false;
  }
}

function todayEntry() { return entries[isoDate(new Date())] || entries[selectedDate] || null; }

function wireAiButtons() {
  document.querySelector('[data-ai="summary"]').addEventListener('click', () => {
    const e = todayEntry();
    if (!e) { showWorking('summary', 'No log for today yet — add one above first, or load the sample week.'); return; }
    runAi('summary', (p) => summarizeToday(e, person, p));
  });
  document.querySelector('[data-ai="family"]').addEventListener('click', () => {
    const e = todayEntry();
    if (!e) { showWorking('family', 'No log for today yet — add one above first, or load the sample week.'); return; }
    runAi('family', (p) => draftFamilyUpdate(e, weekEntries(), person, p));
  });
  document.querySelector('[data-ai="ask"]').addEventListener('click', () => {
    const q = $('#askInput').value.trim();
    if (!q) { showWorking('ask', 'Type a question first — for example, “How has Mum’s sleep been this week?”'); return; }
    if (!weekEntries().length) { showWorking('ask', 'No entries this week yet — add a log above first, or load the sample week.'); return; }
    runAi('ask', (p) => askAboutWeek(q, weekEntries(), person, p));
  });
  document.querySelector('[data-ai="weekly"]').addEventListener('click', () => {
    if (!weekEntries().length) { showWorking('weekly', 'No entries this week yet — add a log above first, or load the sample week.'); return; }
    runAi('weekly', (p) => weeklyInsights(weekEntries(), person, p));
  });
}

/* ------------------------------------------------------------------ */
/* Form + data actions                                                 */
/* ------------------------------------------------------------------ */

function wireForm() {
  $('#logForm').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const iso = $('#fDate').value;
    if (!iso) return;
    person = $('#fPerson').value.trim() || 'Mum';
    localStorage.setItem(PERSON_KEY, person);
    const mood = Number(document.querySelector('input[name="mood"]:checked')?.value || 0) || null;
    const sleepVal = $('#fSleep').value === '' ? null : Number($('#fSleep').value);
    const meals = ['fMealB', 'fMealL', 'fMealD']
      .filter((id) => document.getElementById(id).checked)
      .map((id) => ({ fMealB: 'Breakfast', fMealL: 'Lunch', fMealD: 'Dinner' }[id]));
    entries[iso] = {
      date: iso, person,
      mood, sleep: sleepVal,
      meds: $('#fMeds').value || null,
      meals,
      notes: $('#fNotes').value.trim(),
    };
    saveEntries();
    selectedDate = iso;
    renderWeek();
    setStatus(`Saved ${iso === isoDate(new Date()) ? 'today' : fmtDate(parseISO(iso))} ✓`);
  });
}

function wireDataActions() {
  $('#btnSample').addEventListener('click', loadSampleWeek);
  $('#btnExport').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify({ person, entries }, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'careloop-log.json';
    a.click();
    URL.revokeObjectURL(a.href);
  });
  $('#btnClear').addEventListener('click', () => {
    if (!confirm('Erase all log entries stored in this browser? This cannot be undone.')) return;
    entries = {};
    saveEntries();
    renderWeek();
    fillForm(selectedDate);
    setStatus('All entries erased.');
  });
  const toggle = $('#privacyToggle');
  toggle.checked = privacyMode;
  setPrivacyMode(privacyMode);
  toggle.addEventListener('change', () => {
    privacyMode = toggle.checked;
    localStorage.setItem(PRIVACY_KEY, privacyMode ? '1' : '0');
    setPrivacyMode(privacyMode);
    updateWeeklyButton();
    setStatus(privacyMode
      ? 'Privacy mode on — only on-device AI will run; weekly insights paused.'
      : 'Privacy mode off — weekly insights (cloud) available again.');
  });
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */

async function boot() {
  fillForm(selectedDate);
  renderWeek();
  wireForm();
  wireDataActions();
  wireAiButtons();
  updateNetPill();
  window.addEventListener('online', updateNetPill);
  window.addEventListener('offline', updateNetPill);

  await initAI(() => { updateAiPill(); updateDevicePill(); });
  updateAiPill();
  updateDevicePill();
  // Re-probe once after a moment: the model download state can change.
  setTimeout(async () => { await probeDeviceModel(); updateDevicePill(); }, 4000);
}

boot();
