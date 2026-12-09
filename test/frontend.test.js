import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { buildICS } from '../public/js/ics.js';

const landingHtml = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const plannerHtml = readFileSync(new URL('../public/app.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../public/styles.css', import.meta.url), 'utf8');
const landingCss = readFileSync(new URL('../public/landing.css', import.meta.url), 'utf8');

test('planner page (app.html) has accessibility basics, notes textarea and no Doors open field', () => {
  assert.match(plannerHtml, /<html lang="en">/);
  assert.match(plannerHtml, /class="skip"/);
  assert.equal((plannerHtml.match(/<h1/g) ?? []).length, 1);
  assert.match(plannerHtml, /<main id="main"/);
  assert.match(plannerHtml, /href="\/"[^>]*>.*Back to home/i);
  assert.doesNotMatch(plannerHtml, /id="startTime"/);
  for (const id of ['eventType', 'date', 'guests', 'budget', 'currency', 'notes']) {
    assert.match(plannerHtml, new RegExp(`<label for="${id}"`), `label for ${id}`);
    assert.match(plannerHtml, new RegExp(`id="${id}-err"`), `error slot for ${id}`);
  }
  assert.match(plannerHtml, /<textarea id="notes"/);
  assert.match(plannerHtml, /id="notes-count"/);
  assert.match(plannerHtml, /id="sec-resources"/);
  assert.match(plannerHtml, /id="sec-resilience"/);
  assert.match(plannerHtml, /role="status"/);
});

test('landing page (index.html) has accessibility basics, required sections and SVG assets', () => {
  assert.match(landingHtml, /<html lang="en">/);
  assert.match(landingHtml, /class="skip"/);
  assert.equal((landingHtml.match(/<h1/g) ?? []).length, 1);
  assert.match(landingHtml, /<header/);
  assert.match(landingHtml, /<main id="main"/);
  assert.match(landingHtml, /<footer/);
  assert.ok((landingHtml.match(/href="\/app\.html"[^>]*>Take a trial</g) ?? []).length >= 3);
  for (const heading of ['How it works', 'About', 'FAQ', 'Built by']) {
    assert.ok(landingHtml.includes(heading), `missing section ${heading}`);
  }
  assert.equal((landingHtml.match(/<details class="faq-item">/g) ?? []).length, 6);

  const imgDir = new URL('../public/img/', import.meta.url);
  const svgs = readdirSync(imgDir).filter((f) => f.endsWith('.svg'));
  assert.ok(svgs.length >= 5);
  for (const file of svgs) {
    assert.ok(statSync(new URL(file, imgDir)).size <= 6144, `${file} should be <= 6 KB`);
  }
});

test('no inline scripts or styles (strict CSP) and no blue or purple gradients', () => {
  for (const [name, html] of [['index.html', landingHtml], ['app.html', plannerHtml]]) {
    assert.doesNotMatch(html, /<script(?![^>]*src=)/, name);
    assert.doesNotMatch(html, /\sstyle=/, name);
  }
  for (const [name, sheet] of [['styles.css', css], ['landing.css', landingCss]]) {
    const gradients = sheet.match(/gradient\([^;]*\)/g) ?? [];
    for (const g of gradients) assert.doesNotMatch(g, /blue|purple|violet|indigo|#[0-9a-f]{2}[0-9a-f]{2}(?:ff|f[0-9a-f]|e[0-9a-f])\b/i, `${name}: ${g}`);
    assert.match(sheet, /prefers-reduced-motion/, name);
  }
  assert.match(css, /:focus-visible/);
  assert.doesNotMatch(landingCss, /html\.js \.story-art-inline\s*\{\s*display:\s*none/i);
});

test('ICS output is valid enough for calendars and includes resource notes', () => {
  const result = {
    input: { date: '2026-12-19' },
    context: { label: 'Hackathon' },
    resources: [{ kind: 'equipment', summary: '1500 active units + 90 spares' }],
    schedule: { startMin: 540, blocks: [{ key: 'setup', title: 'Setup, Wi-Fi', offset: -600, dur: 60, note: 'a;b' }, { key: 'x', title: 'Go', offset: 0, dur: 30, note: '' }] },
  };
  const ics = buildICS(result, new Date('2026-12-09T00:00:00Z'));
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
  assert.equal((ics.match(/BEGIN:VEVENT/g) ?? []).length, 2);
  assert.match(ics, /DTSTART:20261218T230000/); // rolls to the previous day
  assert.match(ics, /SUMMARY:Hackathon: Setup\\, Wi-Fi/);
  assert.ok(ics.includes('DESCRIPTION:a\\;b | Resources: 1500 active units + 90 spares'));
});

test('runtime render module formats plan sections safely via textContent without innerHTML', async () => {
  const makeNode = (tag) => {
    const node = {
      nodeType: tag === '#text' ? 3 : 1,
      tagName: tag.toUpperCase(),
      attrs: {},
      children: [],
      textContent: '',
      className: '',
      dataset: {},
      style: { setProperty(k, v) { node.attrs[`--${k}`] = v; } },
      setAttribute(k, v) { node.attrs[k] = v; },
      addEventListener() {},
      append(...items) {
        for (const it of items) {
          node.children.push(it);
          if (it.nodeType === 3) node.textContent += it.textContent;
          else if (it.textContent) node.textContent += it.textContent;
        }
      },
      replaceChildren() { node.children = []; node.textContent = ''; },
    };
    return node;
  };
  globalThis.document = {
    createElement: (tag) => makeNode(tag),
    createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt) }),
  };
  const store = new Map();
  globalThis.localStorage = {
    getItem: (k) => store.get(k) ?? null,
    setItem: (k, v) => store.set(k, v),
  };

  const { renderVerdict, renderRisks, renderSchedule, renderBudget, renderResources, renderResilience, renderChecklist, toPlainText } = await import('../public/js/render.js');
  const { runPlan } = await import('../src/agents/orchestrator.js');
  const { validatePlanRequest } = await import('../src/domain/validate.js');
  const v = validatePlanRequest({ eventType: 'hackathon', date: '2027-02-15', guests: 400, budget: 1200000, currency: 'INR', notes: '400 laptops, 2 meals' }, '2026-12-09');
  const plan = await runPlan(v.value);

  const verdictText = renderVerdict(plan);
  assert.match(verdictText, /Verified/);

  for (const fn of [renderRisks, renderSchedule, renderBudget, renderResources, renderChecklist, renderResilience]) {
    const root = makeNode('div');
    fn(plan, root);
    assert.ok(root.children.length > 0, `expected rendered children for ${fn.name}`);
  }
  const plain = toPlainText(plan);
  assert.match(plain, /EVENT RESILIENCE LAB/);
  assert.match(plain, /ASSUMPTIONS/);
});
