import { $, clear } from './dom.js?v=3';
import { buildICS } from './ics.js?v=3';
import { announce, renderBudget, renderChecklist, renderResilience, renderResources, renderRisks, renderSchedule, renderTraceEntry, renderVerdict, toPlainText } from './render.js?v=3';

const form = $('#brief');
const submit = $('#submit');
const skip = $('#skip');
const trace = $('#trace');
const status = $('#status');
const FIELDS = ['eventType', 'date', 'guests', 'budget', 'currency', 'notes'];
const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let lastResult = null;
let replay = null;

const localISO = (date = new Date()) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const inDays = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return localISO(d); };

const PRESETS = {
  wedding: { eventType: 'wedding', days: 100, guests: 300, budget: 1800000, currency: 'INR' },
  stress: { eventType: 'hackathon', days: 10, guests: 400, budget: 150000, currency: 'INR' },
  launch: { eventType: 'launch', days: 50, guests: 120, budget: 900000, currency: 'INR' },
};

/* -------------------------------------------------------------------- form */

function setErrors(fields = {}, general = '') {
  for (const name of FIELDS) {
    const input = $(`#${name}`);
    const msg = fields[name] ?? '';
    $(`#${name}-err`).textContent = msg;
    if (msg) input.setAttribute('aria-invalid', 'true'); else input.removeAttribute('aria-invalid');
  }
  $('#form-err').textContent = general;
}

function readForm() {
  const v = Object.fromEntries(FIELDS.map((n) => [n, $(`#${n}`).value]));
  return { ...v, guests: v.guests === '' ? '' : Number(v.guests), budget: v.budget === '' ? '' : Number(v.budget), today: localISO() };
}

/** Same rules as the server, for instant feedback. The server remains the source of truth. */
function clientValidate(v) {
  const e = {};
  if (!v.eventType) e.eventType = 'Pick an event type.';
  if (!v.date) e.date = 'Choose the event date.'; else if (v.date < v.today) e.date = 'That date is already in the past.';
  if (!Number.isInteger(v.guests) || v.guests < 1 || v.guests > 5000) e.guests = 'Enter 1 to 5000 participants.';
  if (!Number.isFinite(v.budget) || v.budget < 100) e.budget = 'Enter a budget of at least 100.';
  if (typeof v.notes === 'string' && v.notes.trim().length > 500) e.notes = 'Keep event notes to 500 characters or fewer.';
  return e;
}

function updateNotesCount() {
  const notes = $('#notes');
  const count = $('#notes-count');
  if (notes && count) count.textContent = `${notes.value.length} / 500`;
}

function applyPreset(name) {
  const p = PRESETS[name];
  $('#eventType').value = p.eventType;
  $('#date').value = inDays(p.days);
  $('#guests').value = p.guests;
  $('#budget').value = p.budget;
  $('#currency').value = p.currency;
  $('#notes').value = '';
  updateNotesCount();
  form.requestSubmit();
}

/* ------------------------------------------------------------------ replay */

function finishReplay(result) {
  replay = null;
  skip.hidden = true;
  submit.disabled = false;
  submit.removeAttribute('aria-busy');
  renderRisks(result, $('#risks-body'));
  renderSchedule(result, $('#schedule-body'));
  renderBudget(result, $('#budget-body'));
  renderResources(result, $('#resources-body'));
  renderChecklist(result, $('#checklist-body'));
  renderResilience(result, $('#resilience-body'));
  $('#verdict').textContent = renderVerdict(result);
  $('#plan').hidden = false;
  status.textContent = result.verdict.text;
  $('#plan-h').focus({ preventScroll: true });
  $('#plan').scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'start' });
}

function playTrace(result) {
  const entries = result.trace;
  const delay = reduceMotion ? 0 : Math.min(520, 5000 / entries.length);
  let index = 0;
  const step = () => {
    if (index >= entries.length) return finishReplay(result);
    const entry = entries[index++];
    trace.append(renderTraceEntry(entry));
    const say = announce(entry);
    if (say) status.textContent = say;
    if (!reduceMotion) trace.lastElementChild.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    replay = delay > 0 ? setTimeout(step, delay) : null;
    if (delay === 0) step();
  };
  skip.hidden = reduceMotion;
  skip.onclick = () => { clearTimeout(replay); while (index < entries.length) trace.append(renderTraceEntry(entries[index++])); finishReplay(result); };
  step();
}

/* ------------------------------------------------------------------ submit */

async function onSubmit(event) {
  event.preventDefault();
  clearTimeout(replay);
  const values = readForm();
  const errors = clientValidate(values);
  setErrors(errors);
  if (Object.keys(errors).length) { $(`#${Object.keys(errors)[0]}`).focus(); return; }

  submit.disabled = true;
  submit.setAttribute('aria-busy', 'true');
  $('#plan').hidden = true;
  $('#warroom').hidden = false;
  clear(trace);
  skip.hidden = true;
  status.textContent = 'The Mastermind is reading your brief…';

  try {
    const res = await fetch('/api/plan', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(values) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setErrors(data.fields ?? {}, data.fields ? '' : data.error ?? 'Something went wrong. Please try again.');
      $('#warroom').hidden = true;
      submit.disabled = false;
      submit.removeAttribute('aria-busy');
      const first = data.fields && Object.keys(data.fields)[0];
      if (first) $(`#${first}`).focus();
      return;
    }
    lastResult = { ...data, input: { ...data.input, today: values.today } };
    $('#war-h').focus({ preventScroll: true });
    playTrace(lastResult);
  } catch {
    setErrors({}, 'Could not reach the server. Check your connection and try again.');
    $('#warroom').hidden = true;
    submit.disabled = false;
    submit.removeAttribute('aria-busy');
  }
}

/* ----------------------------------------------------------------- actions */

function download(name, text, type) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

const note = (msg) => { $('#action-status').textContent = msg; };

$('#ics').addEventListener('click', () => {
  if (!lastResult) return;
  download(`run-of-show-${lastResult.input.date}.ics`, buildICS(lastResult), 'text/calendar;charset=utf-8');
  note('Calendar file downloaded.');
});
$('#copy').addEventListener('click', async () => {
  if (!lastResult) return;
  try { await navigator.clipboard.writeText(toPlainText(lastResult)); note('Plan copied to the clipboard.'); } catch { note('Copy was blocked by the browser. Use Print instead.'); }
});
$('#print').addEventListener('click', () => window.print());

/* -------------------------------------------------------------------- boot */

async function boot() {
  try {
    const res = await fetch('/api/event-types');
    const { eventTypes } = await res.json();
    const select = $('#eventType');
    for (const t of eventTypes) select.append(new Option(t.label, t.key));
  } catch {
    setErrors({}, 'Could not load event types. Refresh the page.');
  }
  const date = $('#date');
  date.min = localISO();
  date.value = inDays(45);
  $('#guests').value = 150;
  $('#budget').value = 500000;
  $('#notes').addEventListener('input', updateNotesCount);
  updateNotesCount();
  form.addEventListener('submit', onSubmit);
  for (const btn of document.querySelectorAll('[data-preset]')) btn.addEventListener('click', () => applyPreset(btn.dataset.preset));
}

boot();
