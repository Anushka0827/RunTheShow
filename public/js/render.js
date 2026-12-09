import { h, clear } from './dom.js?v=3';

const AGENTS = {
  mastermind: { glyph: '◆', name: 'Mastermind' },
  workhorse: { glyph: '■', name: 'Workhorse' },
  devil: { glyph: '▲', name: "Devil's Advocate" },
};

const CODE_LABELS = {
  CONTINGENCY_LOW: 'Reserve too thin',
  CATERING_BELOW_FLOOR: 'Food budget too low',
  BUDGET_SUM: 'Budget does not add up',
  UNDERFUNDED: 'Budget is tight for this event',
  SCHEDULE_VALIDITY: 'Invalid schedule timing',
  SCHEDULE_OVERLAP: 'Schedule overlap',
  SCHEDULE_OVERRUN: 'Runs past the venue window',
  SCHEDULE_PHASES: 'Missing phase',
  CHECKIN_BOTTLENECK: 'Check-in bottleneck',
  LATE_FINISH: 'Late finish',
  CHECKLIST_PAST_DUE: 'Tasks already overdue',
  CHECKLIST_AFTER_EVENT: 'Task after the event',
  DEPENDENCY_ORDER: 'Task dependency order',
  BUDGET_LINK_MISSING: 'Budget line with no owner',
  TIMELINE_TIGHT: 'Short lead time',
  POWER_CAPACITY: 'Power capacity risk',
  WIFI_CAPACITY: 'Wi-Fi / network capacity',
  CROWD_SAFETY: 'Crowd & first-aid safety',
  OUTDOOR_WEATHER: 'Outdoor weather backup',
  CATERING_THROUGHPUT: 'Meal throughput bottleneck',
  SETUP_TIME: 'Setup window too short',
  REQUIREMENT_UNFUNDED: 'Requirement underfunded',
  NOTES_NOT_REFLECTED: 'Missing tasks from notes',
  DEVIL_AGENT_BLOCKER: 'Audit blocker',
  DEVIL_AGENT_RISK: 'Audit risk note',
};

const VERIFY_LABELS = {
  verified: 'Verified',
  verified_with_warnings: 'Verified with warnings',
  not_verified: 'Not verified',
};

export const money = (amount, currency) => {
  const locale = { INR: 'en-IN', USD: 'en-US', EUR: 'de-DE' }[currency] ?? 'en-IN';
  return new Intl.NumberFormat(locale, { style: 'currency', currency, maximumFractionDigits: 0 }).format(amount);
};

export const fmtDate = (iso) =>
  new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${iso}T00:00:00Z`));

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

/* ------------------------------------------------------------------- trace */

function severityTag(issue) {
  if (issue.accepted) return h('span', { class: 'tag tag-risk' }, 'Accepted risk');
  return issue.severity === 'blocker' ? h('span', { class: 'tag tag-blocker' }, 'Blocker') : h('span', { class: 'tag tag-risk' }, 'Risk');
}

export function renderTraceEntry(entry) {
  const agent = AGENTS[entry.agent];
  const kind = { plan: 'Plan', draft: `Draft: ${entry.deliverable ?? ''}`, review: 'Review', reassign: 'Re-assign', revise: `Revision: ${entry.deliverable ?? ''}`, observation: 'Field notes', verdict: 'Verdict' }[entry.kind] ?? entry.kind;
  const body = [h('p', { class: 'entry-text' }, entry.text)];

  if (entry.items?.length) body.push(h('ul', { class: 'entry-list' }, entry.items.map((i) => h('li', {}, i))));
  if (entry.notes?.length) body.push(h('ul', { class: 'entry-list entry-notes' }, entry.notes.map((n) => h('li', {}, n))));
  if (entry.issues?.length) {
    body.push(
      h('ul', { class: 'entry-list issues' },
        entry.issues.map((i) => h('li', {}, severityTag(i), ' ', h('strong', {}, CODE_LABELS[i.code] ?? i.code), ': ', i.message))),
    );
  }
  if (entry.changes?.length) body.push(h('ul', { class: 'entry-list changes' }, entry.changes.map((c) => h('li', {}, c))));

  return h('li', { class: `entry entry-${entry.agent} kind-${entry.kind}` },
    h('div', { class: 'entry-head' },
      h('span', { class: `badge badge-${entry.agent}`, 'aria-hidden': 'true' }, agent.glyph),
      h('span', { class: 'agent-name' }, agent.name),
      h('span', { class: 'entry-kind' }, entry.round > 0 ? `Round ${entry.round} · ${kind}` : kind),
      entry.ai ? h('span', { class: 'tag tag-ai' }, 'Gemini') : null),
    ...body);
}

/** Short sentence for the polite live region, so screen-reader users follow the argument without reading every card. */
export function announce(entry) {
  if (entry.kind === 'review' || entry.kind === 'verdict' || entry.kind === 'plan') return `${AGENTS[entry.agent].name}: ${entry.text}`;
  return '';
}

/* -------------------------------------------------------------------- plan */

export function renderVerdict(result) {
  const v = result.verdict;
  const vLabel = VERIFY_LABELS[result.verification?.status ?? v.verificationStatus] ?? '';
  const prefix = vLabel ? `[${vLabel}] ` : '';
  return `${prefix}${v.text} ${v.checksPassed} of ${v.checksTotal} checks pass. Built in ${result.meta.ms} ms by the ${result.meta.engine === 'rules+gemini' ? 'rules engine with Gemini' : 'rules engine'}.`;
}

export function renderRisks(result, root) {
  clear(root);
  const notes = result.observations ?? [];
  const assumptions = result.assumptions ?? [];
  if (!result.risks.length && !notes.length && !assumptions.length) {
    root.append(h('p', { class: 'empty' }, 'No open risks. Every check passed.'));
    return;
  }
  if (!result.risks.length && !notes.length) {
    root.append(h('p', { class: 'empty' }, 'No open risks. Every check passed.'));
  } else {
    const list = h('ul', { class: 'risk-list' });
    for (const risk of result.risks) {
      list.append(h('li', { class: 'risk' },
        h('p', { class: 'risk-title' }, h('strong', {}, CODE_LABELS[risk.code] ?? risk.code), risk.accepted ? h('span', { class: 'tag tag-risk' }, 'Needs a human decision') : null),
        h('p', {}, risk.message)));
    }
    for (const note of notes) {
      list.append(h('li', { class: 'risk' }, h('p', { class: 'risk-title' }, h('strong', {}, 'Field note'), h('span', { class: 'tag tag-ai' }, 'Gemini')), h('p', {}, note)));
    }
    root.append(list);
  }
  if (assumptions.length) {
    root.append(h('div', { class: 'assumptions-box' },
      h('h4', {}, 'Planning assumptions'),
      h('ul', { class: 'entry-list' }, assumptions.map((a) => h('li', {}, a)))));
  }
}

export function renderSchedule(result, root) {
  clear(root);
  const rows = result.schedule.blocks.map((b) =>
    h('tr', { class: `kind-row kind-${b.kind}` },
      h('th', { scope: 'row' }, `${b.time}–${b.endTime}`),
      h('td', {}, h('span', { class: 'block-title' }, b.title), b.kind === 'setup' ? h('span', { class: 'tag tag-quiet' }, 'Before doors') : null, b.kind === 'teardown' ? h('span', { class: 'tag tag-quiet' }, 'After') : null),
      h('td', { class: 'num' }, `${b.dur} min`),
      h('td', { class: 'note' }, b.note)));
  root.append(h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Schedule table, scrollable' },
    h('table', {}, h('caption', { class: 'sr-only' }, `Run of show for ${fmtDate(result.input.date)}`),
      h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Time'), h('th', { scope: 'col' }, 'Block'), h('th', { scope: 'col', class: 'num' }, 'Length'), h('th', { scope: 'col' }, 'Note'))),
      h('tbody', {}, rows))));
}

export function renderBudget(result, root) {
  clear(root);
  const { budget } = result;
  const fmt = (n) => money(n, budget.currency);
  const summary = budget.lines.map((l) => `${l.label} ${l.pct}%`).join(', ');
  const bar = h('div', { class: 'stack', role: 'img', 'aria-label': `Budget split: ${summary}` });
  for (const l of budget.lines) {
    const seg = h('span', { class: `seg cat-${l.key}` });
    seg.style.setProperty('--w', String(l.amount));
    bar.append(seg);
  }
  const rows = budget.lines.map((l) => {
    const delta = l.amount - l.draft;
    return h('tr', {},
      h('th', { scope: 'row' }, h('span', { class: `swatch cat-${l.key}`, 'aria-hidden': 'true' }), l.label),
      h('td', { class: 'num' }, fmt(l.amount)),
      h('td', { class: 'num' }, `${l.pct}%`),
      h('td', { class: 'num' }, fmt(l.perHead)),
      h('td', {}, delta === 0 ? '' : h('span', { class: `tag ${delta > 0 ? 'tag-up' : 'tag-down'}` }, `${delta > 0 ? '+' : '−'}${fmt(Math.abs(delta))} after review`)));
  });
  root.append(bar,
    h('div', { class: 'table-wrap', tabindex: '0', role: 'region', 'aria-label': 'Budget table, scrollable' },
      h('table', {}, h('caption', { class: 'sr-only' }, `Budget split of ${fmt(budget.total)}`),
        h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Line'), h('th', { scope: 'col', class: 'num' }, 'Amount'), h('th', { scope: 'col', class: 'num' }, 'Share'), h('th', { scope: 'col', class: 'num' }, 'Per head'), h('th', { scope: 'col' }, 'Changed by Devil’s Advocate'))),
        h('tbody', {}, rows),
        h('tfoot', {}, h('tr', {}, h('th', { scope: 'row' }, 'Total'), h('td', { class: 'num' }, fmt(budget.total)), h('td', { class: 'num' }, '100%'), h('td', { class: 'num' }, fmt(Math.round(budget.total / budget.guests))), h('td', {}))))));
}

export function renderResources(result, root) {
  clear(root);
  const cards = result.resources ?? [];
  if (!cards.length) {
    root.append(h('p', { class: 'empty' }, 'No extra equipment, catering, or facility requirements listed in notes.'));
    return;
  }
  const grid = h('div', { class: 'resource-grid' });
  for (const card of cards) {
    const metrics = (card.metrics ?? []).map((m) =>
      h('div', { class: 'resource-metric' }, h('dt', {}, m.label), h('dd', {}, m.value)),
    );
    grid.append(h('section', { class: `resource-card resource-${card.kind ?? 'facilities'}` },
      h('h4', {}, card.title, card.source === 'gemini' ? h('span', { class: 'tag tag-ai' }, 'Gemini') : null),
      card.summary ? h('p', { class: 'resource-summary' }, card.summary) : null,
      metrics.length ? h('dl', { class: 'resource-metrics' }, metrics) : null,
      card.notes?.length ? h('ul', { class: 'entry-list' }, card.notes.map((n) => h('li', {}, n))) : null));
  }
  root.append(grid);
}

const storageKey = (result) => `ros:v2:${result.input.eventType}:${result.input.date}:${result.input.guests}:${result.input.budget}:${result.input.currency}:${(result.input.notes ?? '').length}`;

function loadChecked(key) {
  try { return new Set(JSON.parse(localStorage.getItem(key) ?? '[]')); } catch { return new Set(); }
}
function saveChecked(key, set) {
  try { localStorage.setItem(key, JSON.stringify([...set])); } catch { /* storage unavailable: in-memory only */ }
}

export function renderChecklist(result, root) {
  clear(root);
  const key = storageKey(result);
  const done = loadChecked(key);
  const total = result.checklist.length;
  const progress = h('p', { class: 'progress', role: 'status', 'aria-live': 'polite' });
  const update = () => { progress.textContent = `${done.size} of ${total} done`; };

  const today = result.input.today;
  const phase = (due) => {
    const days = Math.round((Date.parse(`${due}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000);
    return days <= 7 ? 0 : days <= 30 ? 1 : 2;
  };
  const groups = [['Do this week', []], ['Next 30 days', []], ['Later', []]];
  for (const item of result.checklist) groups[phase(item.due)][1].push(item);

  root.append(progress);
  for (const [title, items] of groups) {
    if (!items.length) continue;
    const list = h('ul', { class: 'tasks' });
    for (const item of items) {
      const id = `task-${item.id}`;
      const box = h('input', { type: 'checkbox', id, checked: done.has(item.id) });
      box.addEventListener('change', () => {
        if (box.checked) done.add(item.id); else done.delete(item.id);
        saveChecked(key, done);
        update();
      });
      list.append(h('li', { class: 'task' }, box,
        h('label', { for: id },
          h('span', { class: 'task-title' }, item.title),
          h('span', { class: 'task-meta' }, `${item.owner} · due ${fmtDate(item.due)}`,
            item.critical ? h('span', { class: 'tag tag-blocker' }, 'Critical') : null,
            item.rush ? h('span', { class: 'tag tag-risk' }, 'Rush') : null,
            item.source === 'gemini' ? h('span', { class: 'tag tag-ai' }, 'Gemini') : null))));
    }
    root.append(h('section', { 'aria-label': title }, h('h4', {}, title), list));
  }
  update();
}

export function renderResilience(result, root) {
  clear(root);
  const lab = result.resilience;
  if (!lab?.scenarios?.length) {
    root.append(h('p', { class: 'empty' }, 'No disruption simulations generated.'));
    return;
  }
  const cur = result.budget?.currency ?? result.input?.currency ?? 'INR';
  root.append(h('p', { class: 'resilience-summary' }, lab.summary));
  const grid = h('div', { class: 'resource-grid' });
  for (const sc of lab.scenarios) {
    const imp = sc.calculatedImpact ?? {};
    const statusTag = sc.feasible
      ? h('span', { class: 'tag tag-up' }, '✓ Feasible')
      : h('span', { class: 'tag tag-blocker' }, '▲ At risk');
    const metrics = [
      h('div', { class: 'resource-metric' }, h('dt', {}, 'Cost impact'), h('dd', {}, imp.budgetDelta ? money(imp.budgetDelta, cur) : 'None')),
      h('div', { class: 'resource-metric' }, h('dt', {}, 'Reserve left'), h('dd', {}, money(imp.contingencyRemaining ?? 0, cur))),
      h('div', { class: 'resource-metric' }, h('dt', {}, 'Time shift'), h('dd', {}, imp.timeShiftMin ? `+${imp.timeShiftMin} min` : '0 min')),
    ];
    if (imp.windowOverflowMin > 0) {
      metrics.push(h('div', { class: 'resource-metric' }, h('dt', {}, 'Window overrun'), h('dd', {}, `+${imp.windowOverflowMin} min`)));
    }
    grid.append(h('section', { class: `resource-card ${sc.feasible ? 'resilience-ok' : 'resilience-warn'}` },
      h('h4', {}, sc.title, ' ', statusTag),
      h('p', { class: 'resource-summary' }, sc.description),
      h('dl', { class: 'resource-metrics' }, metrics),
      sc.recoveryOptions?.length
        ? h('ul', { class: 'entry-list' }, sc.recoveryOptions.map((o) =>
          h('li', {}, o.action, o.source === 'gemini' ? h('span', { class: 'tag tag-ai' }, 'Gemini') : null)))
        : null));
  }
  root.append(grid);
}

/* ------------------------------------------------------------------- export */

export function toPlainText(result) {
  const fmt = (n) => money(n, result.budget.currency);
  const vStatus = VERIFY_LABELS[result.verification?.status ?? result.verdict?.verificationStatus] ?? '';
  const lines = [
    `${result.context.label} · ${fmtDate(result.input.date)} · ${plural(result.input.guests, 'guest')} · ${fmt(result.input.budget)}${vStatus ? ` · ${vStatus}` : ''}`,
    '',
    'RUN OF SHOW',
  ];
  for (const b of result.schedule.blocks) lines.push(`${b.time}-${b.endTime}  ${b.title}`);
  lines.push('', 'BUDGET');
  for (const l of result.budget.lines) lines.push(`${l.label}: ${fmt(l.amount)} (${l.pct}%)`);
  if (result.resources?.length) {
    lines.push('', 'RESOURCE PLAN');
    for (const card of result.resources) {
      lines.push(`* ${card.title}${card.summary ? ` — ${card.summary}` : ''}`);
      for (const m of card.metrics ?? []) lines.push(`  - ${m.label}: ${m.value}`);
      for (const n of card.notes ?? []) lines.push(`  - ${n}`);
    }
  }
  lines.push('', 'CHECKLIST');
  for (const i of result.checklist) lines.push(`[ ] ${i.due}  ${i.title} (${i.owner})${i.rush ? ' RUSH' : ''}`);
  if (result.assumptions?.length) { lines.push('', 'ASSUMPTIONS'); for (const a of result.assumptions) lines.push(`- ${a}`); }
  if (result.risks.length) { lines.push('', 'RISKS'); for (const r of result.risks) lines.push(`- ${r.message}`); }
  if (result.resilience?.scenarios?.length) {
    lines.push('', 'EVENT RESILIENCE LAB', result.resilience.summary);
    for (const sc of result.resilience.scenarios) {
      lines.push(`* ${sc.title} [${sc.feasible ? 'Feasible' : 'At risk'}]`);
      for (const o of sc.recoveryOptions ?? []) lines.push(`  - ${o.action}`);
    }
  }
  return lines.join('\n');
}
