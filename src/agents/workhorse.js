/**
 * Workhorse: executes Mastermind's strategy and assignments, drafts fast from templates,
 * and applies targeted repairs for Devil's Advocate findings. Pure functions: no I/O, no hidden state.
 */
import { CATEGORIES, EVENT_TYPES, RULES } from '../domain/config.js';
import { allocate, formatMoney } from '../domain/money.js';
import { addDays, formatMinutes } from '../domain/time.js';
import { buildResources, findDependencyViolations, missingRequirementTasks, programEnd } from './resources.js';

export { buildResources, findDependencyViolations, missingRequirementTasks, programEnd };

const DONOR_SHARE = { venue: 0.7, decor: 0.4, tech: 0.4, people: 0.4, print: 0.4, logistics: 0.4 };

const round1 = (n) => Math.round(n * 10) / 10;
const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/* ------------------------------------------------------------------ budget */

function describeBudgetLines(amounts, draft, input) {
  return Object.keys(CATEGORIES).map((key) => ({
    key,
    label: CATEGORIES[key].label,
    amount: amounts[key],
    draft: draft[key],
    pct: round1((amounts[key] / input.budget) * 100),
    perHead: Math.round(amounts[key] / input.guests),
  }));
}

export function draftBudget(input, ctx = null, masterPlan = null) {
  const tpl = EVENT_TYPES[input.eventType];
  const assumptions = [];
  let amounts;

  if (masterPlan?.strategy?.avoidSpendInflation && ctx?.operationalCeiling && input.budget > ctx.operationalCeiling * 1.25) {
    const opPool = Math.min(input.budget - ctx.minContingency, Math.max(ctx.operationalCeiling, ctx.cateringFloor * input.guests * 3));
    const nonContWeights = Object.fromEntries(Object.entries(tpl.weights).filter(([k]) => k !== 'contingency'));
    const opAmounts = allocate(Math.max(0, Math.round(opPool)), nonContWeights);
    const opUsed = Object.values(opAmounts).reduce((s, n) => s + n, 0);
    amounts = { ...opAmounts, contingency: input.budget - opUsed };
    assumptions.push(
      `High per-head budget detected (${formatMoney(Math.round(ctx.perHead), input.currency)}/guest): capped operational allocations at ${formatMoney(opUsed, input.currency)} and held surplus in contingency reserve.`,
    );
  } else {
    amounts = allocate(input.budget, tpl.weights);
  }

  return {
    total: input.budget,
    currency: input.currency,
    guests: input.guests,
    lines: describeBudgetLines(amounts, amounts, input),
    assumptions,
  };
}

/** Move money from donor lines into underfunded targets while preserving exact total budget. */
function rebalance(budget, minimums, input, { repairTotal = false } = {}) {
  const amounts = Object.fromEntries(budget.lines.map((l) => [l.key, Math.max(0, Math.round(l.amount))]));
  const draft = Object.fromEntries(budget.lines.map((l) => [l.key, Math.max(0, Math.round(l.draft))]));
  const changes = [];

  if (repairTotal) {
    const diff = input.budget - Object.values(amounts).reduce((s, n) => s + n, 0);
    if (diff > 0) {
      amounts.contingency += diff;
      changes.push({ from: 'contingency', to: 'contingency', amount: diff, note: `Reconciled budget total (+${diff}) into contingency.` });
    } else if (diff < 0) {
      const taken = allocate(Math.abs(diff), amounts);
      for (const [k, n] of Object.entries(taken)) amounts[k] = Math.max(0, amounts[k] - n);
      if (Object.values(amounts).reduce((s, n) => s + n, 0) !== input.budget) {
        const fresh = allocate(input.budget, EVENT_TYPES[input.eventType].weights);
        for (const k of Object.keys(amounts)) amounts[k] = fresh[k];
      }
      changes.push({ from: 'budget', to: 'contingency', amount: 0, note: 'Re-normalised budget lines to conserve the total exactly.' });
    }
  }

  const targetKeys = new Set(minimums.map((m) => m.key));
  for (const { key: target, minimum } of minimums) {
    const deficit = minimum - amounts[target];
    if (deficit <= 0) continue;
    const available = {};
    for (const [key, share] of Object.entries(DONOR_SHARE)) {
      if (!targetKeys.has(key)) available[key] = Math.max(0, amounts[key] - Math.floor(draft[key] * share));
    }
    const pool = Object.values(available).reduce((s, n) => s + n, 0);
    const take = Math.min(deficit, pool);
    if (take > 0) {
      const taken = allocate(take, available);
      for (const [key, n] of Object.entries(taken)) {
        amounts[key] -= n;
        if (n > 0) changes.push({ from: key, to: target, amount: n });
      }
      amounts[target] += take;
    }
  }

  const shortfalls = [];
  const seenCodes = new Set();
  for (const { code, key, minimum } of minimums) {
    if (amounts[key] < minimum && !seenCodes.has(code)) {
      seenCodes.add(code);
      shortfalls.push({ code, key, short: minimum - amounts[key], minimum });
    }
  }
  return { lines: describeBudgetLines(amounts, draft, input), changes, shortfalls };
}

/* ---------------------------------------------------------------- schedule */

function templateGaps(blocks) {
  const gaps = new Map();
  let prevEnd = null;
  for (const blk of blocks) {
    if (blk.kind === 'setup') continue;
    gaps.set(blk.key, prevEnd === null ? 0 : Math.max(0, blk.start - prevEnd));
    prevEnd = blk.start + blk.dur;
  }
  return gaps;
}

function withClockTimes(blocks, startMin) {
  return blocks.map((blk) => ({
    ...blk,
    time: formatMinutes(startMin + blk.offset),
    endTime: formatMinutes(startMin + blk.offset + blk.dur),
  }));
}

export function draftSchedule(input, ctx, masterPlan = null) {
  const tpl = EVENT_TYPES[input.eventType];
  const gaps = templateGaps(tpl.blocks);
  const staggerHint = masterPlan?.strategy?.staggerCheckIn ? 'Stagger arrival in waves; ' : '';
  const blocks = tpl.blocks.map((blk) => ({
    key: blk.key,
    title: blk.title,
    kind: blk.kind,
    flex: blk.flex,
    offset: blk.start, // fixed template start: fast draft does not yet account for check-in growth
    dur: blk.key === 'checkin' ? Math.max(blk.dur, ctx.checkInMinutes) : blk.dur,
    gap: gaps.get(blk.key) ?? 0,
    note: blk.key === 'checkin' ? `${staggerHint}${input.guests} guests at ~${RULES.guestsPerCheckInMinute}/min across two desks` : '',
  }));
  return { startMin: ctx.startMin, limitOffset: ctx.limitOffset, blocks: withClockTimes(blocks, ctx.startMin) };
}

/** Re-pack setup blocks backwards from 0 and doors-onward blocks sequentially with their gaps. */
function repack(blocks) {
  const setupBlocks = blocks.filter((b) => b.kind === 'setup');
  let nextSetupEnd = 0;
  const packedSetup = new Map();
  for (let i = setupBlocks.length - 1; i >= 0; i -= 1) {
    const blk = setupBlocks[i];
    const offset = nextSetupEnd - blk.dur;
    packedSetup.set(blk.key, { ...blk, offset });
    nextSetupEnd = offset;
  }
  let prevEnd = null;
  return blocks.map((blk) => {
    if (blk.kind === 'setup') return packedSetup.get(blk.key);
    const offset = prevEnd === null ? blk.offset : prevEnd + (blk.gap ?? 5);
    prevEnd = offset + blk.dur;
    return { ...blk, offset };
  });
}

const makeBlock = (key, title, kind, dur, note = '', flex = false) => ({ key, title, kind, flex, offset: 0, dur, gap: 5, note });

function extendSetupForEquipment(blocks, rs, changes) {
  const setupBlocks = blocks.filter((b) => b.kind === 'setup');
  const extra = rs.setupMinutesNeeded - setupBlocks.reduce((s, b) => s + b.dur, 0);
  if (extra <= 0 || !setupBlocks.length) return blocks;
  setupBlocks[0].dur += extra;
  setupBlocks[0].note = rs.workstationUnits > 0
    ? `Extended to ${setupBlocks[0].dur} min for ${rs.workstationUnits} units (${rs.techCrew} technicians)`
    : `Extended to ${setupBlocks[0].dur} min for floor setup`;
  changes.push(`Extended pre-doors setup by ${extra} min to accommodate equipment staging.`);
  return repack(blocks);
}

function expandMealBlocks(blocks, schedule, ctx, changes) {
  const rs = ctx.reqSummary;
  const { recommendedWindowMin, mealBlocksNeeded, stations, servingsPerMeal, snacks } = rs.catering;
  let widened = false;
  for (const blk of blocks) {
    if (blk.kind === 'meal' && blk.dur < recommendedWindowMin) {
      blk.dur = recommendedWindowMin;
      blk.note = `${servingsPerMeal} servings across ${stations} counters (~1 per 150 people)`;
      widened = true;
    }
  }
  if (widened) changes.push(`Expanded meal service window to ${recommendedWindowMin} min across ${stations} counters.`);

  const needed = Math.max(0, mealBlocksNeeded - blocks.filter((b) => b.kind === 'meal').length);
  if (needed > 0) {
    const wrapIdx = blocks.findIndex((b) => b.kind === 'wrap' || b.kind === 'teardown');
    const insertAt = wrapIdx === -1 ? blocks.length : wrapIdx;
    const note = `${servingsPerMeal} servings across ${stations} counters`;
    const added = [makeBlock('dinner-service', 'Dinner & evening meal service', 'meal', recommendedWindowMin, note)];
    if (needed >= 2) {
      added.push(
        makeBlock('overnight-sprint', 'Overnight build & mentor rounds', 'program', 240, snacks ? 'Includes midnight snack & tea/coffee run' : '', true),
        makeBlock('breakfast-service', 'Midnight snacks & morning meal', 'meal', Math.max(45, recommendedWindowMin - 15), note),
      );
    }
    if (needed >= 3) added.push(makeBlock('extra-meal', 'Additional refreshment & meal service', 'meal', 45, note));
    blocks.splice(insertAt, 0, ...added);
    blocks = repack(blocks);
    changes.push(`Added ${needed} meal/service block${needed === 1 ? '' : 's'} for multi-meal demand.`);
  }

  const headroom = schedule.limitOffset - programEnd({ blocks });
  if (headroom > 60) {
    const target = [...blocks].reverse().find((b) => b.kind === 'program' && b.flex);
    if (target) {
      target.dur += headroom;
      target.note = target.note ? `${target.note} (extended to match ${ctx.durationHours}h run)` : `Extended to match ${ctx.durationHours}h run`;
      blocks = repack(blocks);
      changes.push(`Extended "${target.title}" by ${headroom} min to fill the ${ctx.durationHours}-hour schedule.`);
    }
  }
  return blocks;
}

function fitProgramToWindow(blocks, limitOffset, changes, unresolved) {
  let remaining = Math.max(0, programEnd({ blocks }) - limitOffset);
  for (const blk of blocks.filter((b) => b.flex).sort((a, b) => b.dur - a.dur)) {
    if (remaining <= 0) break;
    const cut = Math.min(Math.floor(blk.dur / 2), remaining);
    if (cut <= 0) continue;
    blk.dur -= cut;
    blk.note = `Trimmed by ${cut} min to fit the venue window.`;
    remaining -= cut;
    changes.push(`Trimmed "${blk.title}" by ${cut} min to finish inside the venue window.`);
  }
  const repacked = repack(blocks);
  const still = programEnd({ blocks: repacked }) - limitOffset;
  if (still > 0) {
    unresolved.push({
      code: 'SCHEDULE_OVERRUN',
      affectedItem: 'Program end',
      message: `Program still runs ${still} min past the venue window after trimming every flexible block. Book the venue longer or cut a session.`,
    });
  }
  return { blocks: repacked, trimmed: still <= 0 };
}

function reviseSchedule(schedule, issues, _input, ctx) {
  const changes = [];
  const addressedIssues = [];
  const unresolved = [];
  let blocks = schedule.blocks.map((b) => ({ ...b }));
  const hasCode = (code) => issues.some((i) => i.code === code);
  const markAddressed = (code, action) => {
    for (const iss of issues) {
      if (iss.code === code) addressedIssues.push({ id: iss.id ?? null, code, affectedItem: iss.affectedItem ?? null, action });
    }
  };

  if (hasCode('SCHEDULE_VALIDITY')) {
    for (const blk of blocks) {
      if (!Number.isFinite(blk.dur) || blk.dur <= 0) blk.dur = 30;
      if (!Number.isFinite(blk.offset)) blk.offset = 0;
    }
    blocks = repack(blocks);
    const msg = 'Normalised invalid block durations/offsets and repacked schedule.';
    changes.push(msg);
    markAddressed('SCHEDULE_VALIDITY', msg);
  }
  if (hasCode('SETUP_TIME') && ctx?.reqSummary?.setupMinutesNeeded > 0) {
    blocks = extendSetupForEquipment(blocks, ctx.reqSummary, changes);
    markAddressed('SETUP_TIME', 'Extended pre-doors setup window.');
  }
  if (hasCode('CATERING_THROUGHPUT') && ctx?.reqSummary?.catering?.present) {
    blocks = expandMealBlocks(blocks, schedule, ctx, changes);
    markAddressed('CATERING_THROUGHPUT', 'Adjusted meal blocks and counter windows for headcount.');
  }
  if (hasCode('SCHEDULE_OVERLAP')) {
    blocks = repack(blocks);
    const msg = 'Re-sequenced the day so every block starts when the previous one ends.';
    changes.push(msg);
    markAddressed('SCHEDULE_OVERLAP', msg);
  }
  if (hasCode('SCHEDULE_OVERRUN') || programEnd({ blocks }) > schedule.limitOffset) {
    const fitted = fitProgramToWindow(blocks, schedule.limitOffset, changes, unresolved);
    blocks = fitted.blocks;
    if (fitted.trimmed) markAddressed('SCHEDULE_OVERRUN', 'Trimmed flexible blocks to fit inside the venue window.');
  }
  return { schedule: { ...schedule, blocks: withClockTimes(blocks, schedule.startMin) }, changes, addressedIssues, unresolved };
}

/* --------------------------------------------------------------- checklist */

const GENERIC_TASKS = {
  venue: ['Confirm venue access, power and permits', 0.3],
  catering: ['Confirm menu, headcount and dietary needs', 0.2],
  decor: ['Plan decor, branding and signage look', 0.25],
  tech: ['Book and test sound, lights and screens', 0.2],
  people: ['Assign and brief staff and volunteers', 0.15],
  print: ['Design and print invites, badges and signage', 0.2],
  logistics: ['Plan transport, deliveries and load-in', 0.2],
  contingency: ['Review spend and release reserve decisions', 0.05],
};

function buildItem({ title, category, daysBefore, critical = false, rush = false, source = 'template' }, input) {
  return {
    id: slug(title),
    title,
    category,
    owner: CATEGORIES[category].owner,
    daysBefore,
    due: addDays(input.date, -daysBefore),
    critical,
    rush,
    source,
  };
}

function sortChecklist(items) {
  return [...items].sort((a, b) => a.due.localeCompare(b.due) || Number(b.critical) - Number(a.critical) || a.title.localeCompare(b.title));
}

export function draftChecklist(input, extras = []) {
  const tpl = EVENT_TYPES[input.eventType];
  const known = new Set(tpl.tasks.map((t) => slug(t.title)));
  const extraTasks = extras.filter((x) => !known.has(slug(x.title))).map((x) => ({ ...x, source: 'gemini' }));
  return sortChecklist([...tpl.tasks, ...extraTasks].map((task) => buildItem(task, input)));
}

function reviseChecklist(items, issues, input, ctx, masterPlan = null) {
  const changes = [];
  const addressedIssues = [];
  const unresolved = [];
  let next = items.map((i) => ({ ...i }));
  const hasCode = (code) => issues.some((i) => i.code === code);
  const markAddressed = (code, action) => {
    for (const iss of issues) {
      if (iss.code === code) addressedIssues.push({ id: iss.id ?? null, code, affectedItem: iss.affectedItem ?? null, action });
    }
  };

  if (hasCode('BUDGET_LINK_MISSING')) {
    const covered = new Set(next.map((i) => i.category));
    for (const category of Object.keys(CATEGORIES)) {
      if (covered.has(category)) continue;
      const [title, share] = GENERIC_TASKS[category];
      const daysBefore = Math.max(0, Math.min(ctx.daysUntil, Math.max(2, Math.min(21, Math.round(ctx.leadDays * share)))));
      next.push(buildItem({ title, category, daysBefore, source: 'workhorse' }, input));
      changes.push(`Added "${title}" so the ${CATEGORIES[category].label.toLowerCase()} budget has an owner.`);
    }
    markAddressed('BUDGET_LINK_MISSING', 'Added owner tasks for funded budget categories.');
  }

  const reqCodes = ['POWER_CAPACITY', 'WIFI_CAPACITY', 'CROWD_SAFETY', 'OUTDOOR_WEATHER', 'NOTES_NOT_REFLECTED'];
  if (reqCodes.some(hasCode)) {
    for (const t of missingRequirementTasks(next, ctx)) {
      const daysBefore = Math.max(0, Math.min(ctx.daysUntil, t.idealDays));
      next.push(buildItem({ title: t.title, category: t.category, daysBefore, critical: t.critical, rush: ctx.daysUntil < t.idealDays, source: 'workhorse' }, input));
      changes.push(`Added "${t.title}" (${t.affectedItem}).`);
    }
    for (const code of reqCodes) if (hasCode(code)) markAddressed(code, `Added targeted checklist task for ${code}.`);
  }

  for (const iss of issues) {
    if (iss.code !== 'DEVIL_AGENT_BLOCKER') continue;
    const title = (iss.recommendedFix ?? '').trim().slice(0, 90);
    if (!title) {
      unresolved.push({ code: iss.code, affectedItem: iss.affectedItem ?? 'Audit item', message: `${iss.reason || iss.message} (no automated fix provided; needs human review).` });
      continue;
    }
    if (!next.some((t) => slug(t.title) === slug(title))) {
      next.push(buildItem({ title, category: 'logistics', daysBefore: Math.min(ctx.daysUntil, 7), critical: true, source: 'workhorse' }, input));
      changes.push(`Addressed audit blocker on "${iss.affectedItem}": ${title}`);
    }
    addressedIssues.push({ id: iss.id ?? null, code: iss.code, affectedItem: iss.affectedItem ?? null, mitigatedTitle: title, action: `Added checklist task: ${title}` });
  }

  if (hasCode('CHECKLIST_PAST_DUE') || next.some((i) => i.due < input.today)) {
    const overdue = next.filter((i) => i.due < input.today).sort((a, b) => Number(b.critical) - Number(a.critical) || b.daysBefore - a.daysBefore);
    if (overdue.length > 0) {
      const span = Math.max(1, Math.min(7, ctx.daysUntil));
      overdue.forEach((item, idx) => {
        const spread = ctx.daysUntil === 0 ? 0 : Math.floor((idx * span) / overdue.length);
        item.due = addDays(input.today, Math.min(spread, Math.max(0, ctx.daysUntil - 1)));
        item.rush = true;
      });
      const msg = `Re-dated ${overdue.length} overdue task${overdue.length === 1 ? '' : 's'} into the next ${span} day${span === 1 ? '' : 's'}, critical ones first, and marked them RUSH.`;
      changes.push(msg);
      markAddressed('CHECKLIST_PAST_DUE', msg);
    }
  }

  if (hasCode('CHECKLIST_AFTER_EVENT') || next.some((i) => i.due > input.date)) {
    next = next.map((i) => (i.due > input.date ? { ...i, due: input.date } : i));
    const msg = 'Pulled tasks that were dated after the event back to the event date.';
    changes.push(msg);
    markAddressed('CHECKLIST_AFTER_EVENT', msg);
  }

  const violations = findDependencyViolations(next, masterPlan?.dependencies ?? []);
  if (violations.length > 0 || hasCode('DEPENDENCY_ORDER')) {
    for (const { pred, succ } of violations) {
      if (pred.due > succ.due) {
        pred.due = succ.due >= input.today ? succ.due : input.today;
        pred.rush = true;
        changes.push(`Pulled prerequisite "${pred.title}" to ${pred.due} so it precedes "${succ.title}".`);
      }
    }
    markAddressed('DEPENDENCY_ORDER', 'Aligned prerequisite due dates before dependent tasks.');
  }

  return { items: sortChecklist(next), changes, addressedIssues, unresolved };
}

/* ------------------------------------------------------------------ revise */

function reviseBudget(artifact, issues, input, ctx) {
  const minimums = [];
  const addressedIssues = [];
  const hasCode = (c) => issues.some((i) => i.code === c);
  if (hasCode('CONTINGENCY_LOW')) minimums.push({ code: 'CONTINGENCY_LOW', key: 'contingency', minimum: ctx.minContingency });
  if (hasCode('CATERING_BELOW_FLOOR')) minimums.push({ code: 'CATERING_BELOW_FLOOR', key: 'catering', minimum: ctx.cateringFloor * input.guests });
  if (hasCode('REQUIREMENT_UNFUNDED')) {
    const rs = ctx?.reqSummary;
    if (rs?.catering?.meals > 1 && rs?.cateringTarget > 0) minimums.push({ code: 'REQUIREMENT_UNFUNDED', key: 'catering', minimum: rs.cateringTarget });
    if (rs?.techTarget > 0) minimums.push({ code: 'REQUIREMENT_UNFUNDED', key: 'tech', minimum: rs.techTarget });
  }

  const { lines, changes, shortfalls } = rebalance(artifact, minimums, input, { repairTotal: hasCode('BUDGET_SUM') });
  const total = lines.reduce((s, l) => s + l.amount, 0);
  const money = (n) => formatMoney(n, input.currency);
  const byTarget = new Map();
  const out = [];
  for (const c of changes) {
    if (c.note) { out.push(c.note); continue; }
    if (!byTarget.has(c.to)) byTarget.set(c.to, []);
    byTarget.get(c.to).push(c);
  }
  for (const [to, moves] of byTarget) {
    const gained = moves.reduce((s, m) => s + m.amount, 0);
    out.push(`${CATEGORIES[to].label} +${money(gained)}, taken from: ${moves.map((m) => `${CATEGORIES[m.from].label.toLowerCase()} ${money(m.amount)}`).join(', ')}.`);
  }
  const unresolvedCodes = new Set(shortfalls.map((s) => s.code));
  for (const iss of issues) {
    if (!unresolvedCodes.has(iss.code)) addressedIssues.push({ id: iss.id ?? null, code: iss.code, affectedItem: iss.affectedItem ?? null, action: 'Rebalanced budget lines.' });
  }
  const unresolved = shortfalls.map((s) => ({
    code: s.code,
    affectedItem: CATEGORIES[s.key].label,
    message: `${CATEGORIES[s.key].label} is still ${formatMoney(s.short, input.currency)} short of its minimum (${formatMoney(s.minimum, input.currency)}) after every other line was squeezed to its floor. The budget is the constraint, not the plan.`,
  }));
  if (total !== artifact.total) {
    return { artifact, changes: [], addressedIssues: [], unresolved: [{ code: 'BUDGET_SUM', affectedItem: 'Total budget', message: 'Rebalancing failed to conserve the total.' }] };
  }
  return { artifact: { ...artifact, lines }, changes: out, addressedIssues, unresolved };
}

/** Apply targeted corrections for Devil's Advocate findings on one deliverable. */
export function revise(deliverable, artifact, issues, input, ctx, masterPlan = null) {
  if (deliverable === 'budget') return reviseBudget(artifact, issues, input, ctx);
  if (deliverable === 'schedule') {
    const r = reviseSchedule(artifact, issues, input, ctx);
    return { artifact: r.schedule, changes: r.changes, addressedIssues: r.addressedIssues, unresolved: r.unresolved };
  }
  const r = reviseChecklist(artifact, issues, input, ctx, masterPlan);
  return { artifact: r.items, changes: r.changes, addressedIssues: r.addressedIssues, unresolved: r.unresolved };
}
