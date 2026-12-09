/**
 * Workhorse: executes Mastermind's strategy and assignments, drafts fast from templates,
 * sizes practical resource plans, and applies targeted repairs for Devil's Advocate findings.
 * Pure functions: no I/O, no hidden state.
 */
import { CATEGORIES, EVENT_TYPES, RULES } from '../domain/config.js';
import { allocate, formatMoney } from '../domain/money.js';
import { addDays, formatMinutes } from '../domain/time.js';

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

/**
 * Move money from "donor" lines into target lines that are below their minimum.
 * Targets are served in order; target keys never donate, and donors never drop below a share of their draft amount.
 */
function rebalance(budget, minimums, input, { repairTotal = false } = {}) {
  const amounts = Object.fromEntries(budget.lines.map((l) => [l.key, Math.max(0, Math.round(l.amount))]));
  const draft = Object.fromEntries(budget.lines.map((l) => [l.key, Math.max(0, Math.round(l.draft))]));
  const changes = [];

  if (repairTotal) {
    const currentSum = Object.values(amounts).reduce((s, n) => s + n, 0);
    const diff = input.budget - currentSum;
    if (diff > 0) {
      amounts.contingency += diff;
      changes.push({ from: 'contingency', to: 'contingency', amount: diff, note: `Reconciled budget total (+${diff}) into contingency.` });
    } else if (diff < 0) {
      const surplus = Math.abs(diff);
      const taken = allocate(surplus, amounts);
      for (const [k, n] of Object.entries(taken)) {
        amounts[k] = Math.max(0, amounts[k] - n);
      }
      const postSum = Object.values(amounts).reduce((s, n) => s + n, 0);
      if (postSum !== input.budget) {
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
      if (targetKeys.has(key)) continue;
      available[key] = Math.max(0, amounts[key] - Math.floor(draft[key] * share));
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
  for (const blk of blocks.filter((x) => x.kind !== 'setup')) {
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
  const blocks = tpl.blocks.map((blk) => {
    const dur = blk.key === 'checkin' ? Math.max(blk.dur, ctx.checkInMinutes) : blk.dur;
    return {
      key: blk.key,
      title: blk.title,
      kind: blk.kind,
      flex: blk.flex,
      offset: blk.start, // fixed template start: fast draft does not yet account for check-in growth
      dur,
      gap: gaps.get(blk.key) ?? 0,
      note: blk.key === 'checkin' ? `${staggerHint}${input.guests} guests at ~${RULES.guestsPerCheckInMinute}/min across two desks` : '',
    };
  });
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

export function programEnd(schedule) {
  return Math.max(0, ...schedule.blocks.filter((b) => b.kind !== 'teardown' && b.kind !== 'setup').map((b) => b.offset + b.dur));
}

function reviseSchedule(schedule, issues, input, ctx) {
  const changes = [];
  const addressedIssues = [];
  let blocks = schedule.blocks.map((b) => ({ ...b }));
  const unresolved = [];
  const rs = ctx?.reqSummary;

  const markAddressed = (code, action) => {
    for (const iss of issues.filter((i) => i.code === code)) {
      addressedIssues.push({ id: iss.id ?? null, code, affectedItem: iss.affectedItem ?? null, action });
    }
  };

  if (issues.some((i) => i.code === 'SCHEDULE_VALIDITY')) {
    for (const blk of blocks) {
      if (!Number.isFinite(blk.dur) || blk.dur <= 0) blk.dur = 30;
      if (!Number.isFinite(blk.offset)) blk.offset = 0;
    }
    blocks = repack(blocks);
    const msg = 'Normalised invalid block durations/offsets and repacked schedule.';
    changes.push(msg);
    markAddressed('SCHEDULE_VALIDITY', msg);
  }

  if (issues.some((i) => i.code === 'SETUP_TIME') && rs?.setupMinutesNeeded > 0) {
    const setupBlocks = blocks.filter((b) => b.kind === 'setup');
    const currentSetup = setupBlocks.reduce((s, b) => s + b.dur, 0);
    const extra = rs.setupMinutesNeeded - currentSetup;
    if (extra > 0 && setupBlocks.length > 0) {
      setupBlocks[0].dur += extra;
      setupBlocks[0].note = rs.workstationUnits > 0
        ? `Extended to ${setupBlocks[0].dur} min for ${rs.workstationUnits} units (${rs.techCrew} technicians)`
        : `Extended to ${setupBlocks[0].dur} min for floor setup`;
      blocks = repack(blocks);
      const msg = `Extended pre-doors setup by ${extra} min to accommodate equipment staging.`;
      changes.push(msg);
      markAddressed('SETUP_TIME', msg);
    }
  }

  if (issues.some((i) => i.code === 'CATERING_THROUGHPUT') && rs?.catering?.present) {
    const { recommendedWindowMin, mealBlocksNeeded, stations, servingsPerMeal } = rs.catering;
    let mealWidened = false;
    for (const blk of blocks) {
      if (blk.kind === 'meal' && blk.dur < recommendedWindowMin) {
        blk.dur = recommendedWindowMin;
        blk.note = `${servingsPerMeal} servings across ${stations} counters (~1 per 150 people)`;
        mealWidened = true;
      }
    }
    if (mealWidened) changes.push(`Expanded meal service window to ${recommendedWindowMin} min across ${stations} counters.`);

    const existingMeals = blocks.filter((b) => b.kind === 'meal').length;
    const needed = Math.max(0, mealBlocksNeeded - existingMeals);
    if (needed > 0) {
      const insertAt = (() => {
        const wrapIdx = blocks.findIndex((b) => b.kind === 'wrap' || b.kind === 'teardown');
        return wrapIdx === -1 ? blocks.length : wrapIdx;
      })();
      const addedBlocks = [];
      if (needed >= 1) {
        addedBlocks.push({
          key: 'dinner-service',
          title: 'Dinner & evening meal service',
          kind: 'meal',
          flex: false,
          offset: 0,
          dur: recommendedWindowMin,
          gap: 5,
          note: `${servingsPerMeal} servings across ${stations} counters`,
        });
      }
      if (needed >= 2) {
        addedBlocks.push(
          {
            key: 'overnight-sprint',
            title: 'Overnight build & mentor rounds',
            kind: 'program',
            flex: true,
            offset: 0,
            dur: 240,
            gap: 5,
            note: rs.catering.snacks ? 'Includes midnight snack & tea/coffee run' : '',
          },
          {
            key: 'breakfast-service',
            title: 'Midnight snacks & morning meal',
            kind: 'meal',
            flex: false,
            offset: 0,
            dur: Math.max(45, recommendedWindowMin - 15),
            gap: 5,
            note: `${servingsPerMeal} servings across ${stations} counters`,
          },
        );
      }
      if (needed >= 3) {
        addedBlocks.push({
          key: 'extra-meal',
          title: 'Additional refreshment & meal service',
          kind: 'meal',
          flex: false,
          offset: 0,
          dur: 45,
          gap: 5,
          note: `${servingsPerMeal} servings across ${stations} counters`,
        });
      }
      blocks.splice(insertAt, 0, ...addedBlocks);
      blocks = repack(blocks);
      changes.push(`Added ${needed} meal/service block${needed === 1 ? '' : 's'} for multi-meal demand.`);
    }

    // If the event window was extended (e.g. 24-hour hackathon), stretch the main flexible sprint so the run spans the window.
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
    markAddressed('CATERING_THROUGHPUT', 'Adjusted meal blocks and counter windows for headcount.');
  }

  if (issues.some((i) => i.code === 'SCHEDULE_OVERLAP')) {
    blocks = repack(blocks);
    const msg = 'Re-sequenced the day so every block starts when the previous one ends.';
    changes.push(msg);
    markAddressed('SCHEDULE_OVERLAP', msg);
  }

  const overrun = programEnd({ blocks }) - schedule.limitOffset;
  if (issues.some((i) => i.code === 'SCHEDULE_OVERRUN') || overrun > 0) {
    let remaining = Math.max(0, overrun);
    const flexible = blocks.filter((b) => b.flex).sort((a, b) => b.dur - a.dur);
    for (const blk of flexible) {
      if (remaining <= 0) break;
      const cut = Math.min(Math.floor(blk.dur / 2), remaining);
      if (cut <= 0) continue;
      const target = blocks.find((x) => x.key === blk.key);
      target.dur -= cut;
      target.note = `Trimmed by ${cut} min to fit the venue window.`;
      remaining -= cut;
      changes.push(`Trimmed "${blk.title}" by ${cut} min to finish inside the venue window.`);
    }
    blocks = repack(blocks);
    const still = programEnd({ blocks }) - schedule.limitOffset;
    if (still > 0) {
      unresolved.push({
        code: 'SCHEDULE_OVERRUN',
        affectedItem: 'Program end',
        message: `Program still runs ${still} min past the venue window after trimming every flexible block. Book the venue longer or cut a session.`,
      });
    } else {
      markAddressed('SCHEDULE_OVERRUN', 'Trimmed flexible blocks to fit inside the venue window.');
    }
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

/** Return missing requirement-driven checklist tasks using the same predicates Devil's Advocate audits. */
export function missingRequirementTasks(items, ctx) {
  const rs = ctx?.reqSummary;
  if (!rs) return [];
  const added = [];
  const hasMatch = (re) => items.some((i) => re.test(i.title)) || added.some((i) => re.test(i.title));

  if ((rs.powerKW > 50 || rs.powerFlag) && !hasMatch(/\b(generator|ups|power distribution|power load|electrical)\b/i)) {
    const load = rs.powerKW > 0 ? `${rs.powerKW} kW load, ${rs.upsCount} UPS circuits` : 'backup generator & power strips';
    added.push({ code: 'POWER_CAPACITY', affectedItem: 'Power distribution', title: `Arrange generator, UPS & power distribution (${load})`, category: 'tech', idealDays: 14, critical: true });
  }
  if (rs.workstationUnits >= 20 && !hasMatch(/\b(access points?|uplink|bandwidth|network capacity)\b/i)) {
    added.push({ code: 'WIFI_CAPACITY', affectedItem: 'Wi-Fi access points', title: `Deploy ${rs.accessPoints} Wi-Fi access points & ${rs.bandwidthMbps} Mbps uplink`, category: 'tech', idealDays: 10, critical: true });
  } else if (rs.wifiFlag && rs.workstationUnits < 20 && !hasMatch(/\b(access points?|uplink|bandwidth|wi-?fi|network)\b/i)) {
    added.push({ code: 'WIFI_CAPACITY', affectedItem: 'Wi-Fi coverage', title: `Verify Wi-Fi coverage (${rs.accessPoints} APs, ${rs.bandwidthMbps} Mbps uplink)`, category: 'tech', idealDays: 10, critical: true });
  }
  if (ctx.largeCrowd && !hasMatch(/\b(first[-\s]?aid|medical|crowd|marshal|security)\b/i)) {
    added.push({ code: 'CROWD_SAFETY', affectedItem: 'Crowd & first-aid desk', title: 'Set crowd flow lanes, marshals & first-aid desk', category: 'people', idealDays: 10, critical: true });
  }
  if (rs.flagSet.has('outdoor') && !hasMatch(/\b(weather|rain|tent|canopy|indoor fallback)\b/i)) {
    added.push({ code: 'OUTDOOR_WEATHER', affectedItem: 'Weather backup', title: 'Arrange outdoor weather backup (tenting / indoor fallback)', category: 'venue', idealDays: 14, critical: true });
  }
  if (rs.workstationUnits > 0 && !hasMatch(/\b(stage|workstation|spare|load test|day-before)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Workstation staging', title: `Stage ${rs.totalUnits} workstations (${rs.spareUnits} spares) & run day-before load test`, category: 'logistics', idealDays: 7, critical: true });
  }
  if (rs.furnitureUnits > 0 && !hasMatch(/\b(chair|table|stall|seating|layout)\b/i)) {
    const summary = rs.equipment.filter((e) => !e.isComputing).map((e) => `${e.count} ${e.item}s`).join(', ');
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Floor equipment', title: `Confirm floor layout and delivery for ${summary}`, category: 'logistics', idealDays: 10, critical: false });
  }
  if (rs.catering.present && (rs.catering.snacks || rs.catering.meals > 1) && !hasMatch(/\b(counters|staggered|snack|tea|coffee|meal service)\b/i)) {
    const label = rs.catering.meals > 0 ? `${rs.catering.meals} meal service(s)` : 'refreshment service';
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Meal service logistics', title: `Organise ${label} across ${rs.catering.stations} counters${rs.catering.snacks ? ' + snack/tea runs' : ''}`, category: 'catering', idealDays: 10, critical: true });
  }
  if (rs.catering.diets.length > 0 && !hasMatch(/\b(dietary|veg|jain|vegan|halal)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Dietary tracks', title: `Confirm dietary menus (${rs.catering.diets.join(', ')}) with caterer`, category: 'catering', idealDays: 7, critical: true });
  }
  if (rs.overnight && !hasMatch(/\b(overnight|shift roster|night)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Overnight shifts', title: 'Set overnight volunteer shift roster & night-ops lead', category: 'people', idealDays: 7, critical: true });
  }
  if (rs.flagSet.has('parking') && !hasMatch(/\b(parking|valet|traffic)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Parking', title: 'Coordinate parking zones, valet & traffic marshals', category: 'logistics', idealDays: 10, critical: false });
  }
  if (rs.flagSet.has('accommodation') && !hasMatch(/\b(accommodation|stay|hotel|rooms)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Accommodation', title: 'Block accommodation / stay rooms and publish check-in list', category: 'logistics', idealDays: 21, critical: false });
  }
  if (rs.flagSet.has('livestream') && !hasMatch(/\b(livestream|live stream|streaming|recording)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Livestream', title: 'Book livestream & recording crew and test broadcast uplink', category: 'tech', idealDays: 14, critical: false });
  }
  if (rs.flagSet.has('security') && !hasMatch(/\b(security|guard)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Security', title: 'Arrange venue security, ID checks and overnight guards', category: 'people', idealDays: 10, critical: true });
  }
  if (rs.flagSet.has('first_aid') && !hasMatch(/\b(first-aid|medical|paramedic)\b/i)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'First-aid desk', title: 'Set up first-aid desk and on-call medical support', category: 'people', idealDays: 7, critical: true });
  }
  return added;
}

export function findDependencyViolations(items, dependencies = []) {
  const violations = [];
  for (const dep of dependencies) {
    const fromRe = new RegExp(dep.fromMatch, 'i');
    const toRe = new RegExp(dep.toMatch, 'i');
    const preds = items.filter((i) => fromRe.test(i.title));
    const succs = items.filter((i) => toRe.test(i.title));
    for (const p of preds) {
      for (const s of succs) {
        if (p.id !== s.id && p.due > s.due) {
          violations.push({ dep, pred: p, succ: s });
        }
      }
    }
  }
  return violations;
}

function reviseChecklist(items, issues, input, ctx, masterPlan = null) {
  const changes = [];
  const addressedIssues = [];
  const unresolved = [];
  let next = items.map((i) => ({ ...i }));

  const markAddressed = (code, action) => {
    for (const iss of issues.filter((i) => i.code === code)) {
      addressedIssues.push({ id: iss.id ?? null, code, affectedItem: iss.affectedItem ?? null, action });
    }
  };

  if (issues.some((i) => i.code === 'BUDGET_LINK_MISSING')) {
    const covered = new Set(next.map((i) => i.category));
    const funded = Object.keys(CATEGORIES).filter((k) => !covered.has(k));
    for (const category of funded) {
      const [title, share] = GENERIC_TASKS[category];
      const daysBefore = Math.max(0, Math.min(ctx.daysUntil, Math.max(2, Math.min(21, Math.round(ctx.leadDays * share)))));
      next.push(buildItem({ title, category, daysBefore, source: 'workhorse' }, input));
      changes.push(`Added "${title}" so the ${CATEGORIES[category].label.toLowerCase()} budget has an owner.`);
    }
    markAddressed('BUDGET_LINK_MISSING', 'Added owner tasks for funded budget categories.');
  }

  const reqCodes = ['POWER_CAPACITY', 'WIFI_CAPACITY', 'CROWD_SAFETY', 'OUTDOOR_WEATHER', 'NOTES_NOT_REFLECTED'];
  if (issues.some((i) => reqCodes.includes(i.code))) {
    const reqTasks = missingRequirementTasks(next, ctx);
    for (const t of reqTasks) {
      const daysBefore = Math.max(0, Math.min(ctx.daysUntil, t.idealDays));
      const rush = ctx.daysUntil < t.idealDays;
      next.push(buildItem({ title: t.title, category: t.category, daysBefore, critical: t.critical, rush, source: 'workhorse' }, input));
      changes.push(`Added "${t.title}" (${t.affectedItem}).`);
    }
    for (const code of reqCodes) {
      if (issues.some((i) => i.code === code)) markAddressed(code, `Added targeted checklist task for ${code}.`);
    }
  }

  // Address any actionable Devil's Advocate LLM blocker on checklist.
  for (const iss of issues.filter((i) => i.code === 'DEVIL_AGENT_BLOCKER')) {
    const rawFix = (iss.recommendedFix ?? '').trim();
    const title = rawFix.slice(0, 90);
    if (!title) {
      unresolved.push({
        code: iss.code,
        affectedItem: iss.affectedItem ?? 'Audit item',
        message: `${iss.reason || iss.message} (no automated fix provided; needs human review).`,
      });
      continue;
    }
    if (!next.some((t) => slug(t.title) === slug(title))) {
      next.push(buildItem({ title, category: 'logistics', daysBefore: Math.min(ctx.daysUntil, 7), critical: true, source: 'workhorse' }, input));
      changes.push(`Addressed audit blocker on "${iss.affectedItem}": ${title}`);
    }
    addressedIssues.push({ id: iss.id ?? null, code: iss.code, affectedItem: iss.affectedItem ?? null, mitigatedTitle: title, action: `Added checklist task: ${title}` });
  }

  if (issues.some((i) => i.code === 'CHECKLIST_PAST_DUE') || next.some((i) => i.due < input.today)) {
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

  if (issues.some((i) => i.code === 'CHECKLIST_AFTER_EVENT') || next.some((i) => i.due > input.date)) {
    next = next.map((i) => (i.due > input.date ? { ...i, due: input.date } : i));
    const msg = 'Pulled tasks that were dated after the event back to the event date.';
    changes.push(msg);
    markAddressed('CHECKLIST_AFTER_EVENT', msg);
  }

  // Enforce task dependency ordering (predecessor due <= dependent due).
  const deps = masterPlan?.dependencies ?? [];
  const violations = findDependencyViolations(next, deps);
  if (violations.length > 0 || issues.some((i) => i.code === 'DEPENDENCY_ORDER')) {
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

/* --------------------------------------------------------------- resources */

/**
 * Build practical resource cards reflecting the current budget, schedule and parsed requirements.
 */
export function buildResources(input, ctx, state, extraCards = []) {
  const rs = ctx?.reqSummary;
  if (!rs) return [];
  const cards = [];
  const money = (n) => formatMoney(n, input.currency);

  if (rs.catering.present) {
    const cateringLine = state.budget.lines.find((l) => l.key === 'catering');
    const mealBlocks = state.schedule.blocks.filter((b) => b.kind === 'meal');
    const windowMin = Math.max(0, ...mealBlocks.map((b) => b.dur)) || rs.catering.recommendedWindowMin;
    const foodPerHead = Math.round((cateringLine?.amount ?? 0) / input.guests);
    const waves = input.guests >= 200 ? Math.max(2, Math.min(6, Math.ceil(input.guests / 400))) : 1;
    const waveSize = Math.ceil(input.guests / waves);
    const mealCount = rs.catering.meals > 0 ? `${rs.catering.meals} main meal${rs.catering.meals === 1 ? '' : 's'}` : 'Snacks & beverages';
    const notes = [];
    if (waves > 1) notes.push(`Staggered slots: ${waves} waves of ~${waveSize} people, 15 min apart.`);
    if (rs.catering.snacks || rs.overnight || input.eventType === 'hackathon') {
      notes.push('Snack & hydration runs: mid-afternoon tea/coffee plus midnight snack & water stations.');
    }
    if (rs.catering.diets.length) notes.push(`Dietary tracks: ${rs.catering.diets.join(', ')}.`);

    cards.push({
      id: 'catering',
      kind: 'catering',
      title: 'Catering plan',
      summary: `${mealCount}${rs.catering.snacks && rs.catering.meals > 0 ? ' + snack/tea runs' : ''} for ${input.guests} participants`,
      metrics: [
        { label: 'Meals & runs', value: mealCount + (rs.catering.snacks && rs.catering.meals > 0 ? ' + snacks' : '') },
        { label: 'Servings / meal', value: `${rs.catering.servingsPerMeal} (+5% buffer)` },
        { label: 'Service stations', value: `${rs.catering.stations} counters (~1 per 150)` },
        { label: 'Serving window', value: `${windowMin} min (${mealBlocks.length} block${mealBlocks.length === 1 ? '' : 's'})` },
        { label: 'Food budget / head', value: `${money(foodPerHead)} vs ${money(ctx.cateringFloor)} floor` },
        { label: 'Wastage buffer', value: '5% contingency portions' },
      ],
      notes,
    });
  }

  if (rs.workstationUnits > 0) {
    const setupMin = state.schedule.blocks.filter((b) => b.kind === 'setup').reduce((s, b) => s + b.dur, 0);
    const setupHrs = round1(setupMin / 60);
    cards.push({
      id: 'equipment-computing',
      kind: 'equipment',
      title: 'PC & workstation setup',
      summary: `${rs.workstationUnits} active units + ${rs.spareUnits} spares across ${rs.rows} rows`,
      metrics: [
        { label: 'Units + spares', value: `${rs.workstationUnits} + ${rs.spareUnits} spares (6%) = ${rs.totalUnits}` },
        { label: 'Floor layout', value: `${rs.rows} rows of 20 stations` },
        { label: 'Power load', value: `${rs.powerKW} kW (${rs.wattsPerUnit} W/unit)` },
        { label: 'Distribution', value: `${rs.powerStrips} power strips · ${rs.upsCount} UPS units` },
        { label: 'Wi-Fi / LAN', value: `${rs.accessPoints} APs (~1 per 50) · ${rs.bandwidthMbps} Mbps` },
        { label: 'Setup crew & time', value: `${rs.techCrew} technicians · ${setupHrs}h (${setupMin} min)` },
      ],
      notes: [
        'Day-before test plan: full power/UPS soak test, DHCP lease pool verification, and spare unit staging 24h prior.',
      ],
    });
  }

  if (rs.furnitureUnits > 0) {
    const items = rs.equipment.filter((e) => !e.isComputing);
    cards.push({
      id: 'equipment-furniture',
      kind: 'equipment',
      title: 'Seating & floor equipment',
      summary: items.map((i) => `${i.count} ${i.label.toLowerCase()}${i.count === 1 ? '' : 's'}`).join(', '),
      metrics: items.map((i) => ({ label: i.label, value: `${i.count} units (+${Math.max(1, Math.ceil(i.count * 0.05))} spares)` })),
      notes: ['Leave 1.8m main aisles for emergency egress and load-in carts.'],
    });
  }

  const extraFlags = rs.flags.filter((f) => !(rs.workstationUnits > 0 && (f.flag === 'wifi' || f.flag === 'power')));
  if (extraFlags.length > 0) {
    cards.push({
      id: 'facilities',
      kind: 'facilities',
      title: 'Site & facility requirements',
      summary: extraFlags.map((f) => f.label).join(' · '),
      metrics: extraFlags.map((f) => ({
        label: f.label,
        value: f.flag === 'wifi'
          ? `${rs.accessPoints} APs · ${rs.bandwidthMbps} Mbps`
          : f.flag === 'power'
            ? 'Dedicated backup circuit & strips'
            : f.flag === 'outdoor'
              ? 'Tenting / indoor rain fallback'
              : 'Assigned in checklist',
      })),
      notes: [
        ...(rs.overnight ? ['Overnight run: schedule 8-hour staff rotation and quiet/rest zone.'] : []),
        ...(rs.flagSet.has('outdoor') ? ['Outdoor venue: monitor forecast 72h out and confirm indoor/tent hold.'] : []),
      ],
    });
  }

  for (const extra of extraCards) {
    cards.push({ ...extra, source: 'gemini' });
  }
  return cards;
}

/* ------------------------------------------------------------------ revise */

/**
 * Apply targeted corrections for Devil's Advocate findings on one deliverable.
 * @returns {{artifact:object, changes:string[], addressedIssues:Array<object>, unresolved:{code:string,message:string}[]}}
 */
export function revise(deliverable, artifact, issues, input, ctx, masterPlan = null) {
  if (deliverable === 'budget') {
    const minimums = [];
    const addressedIssues = [];
    const repairTotal = issues.some((i) => i.code === 'BUDGET_SUM');
    if (issues.some((i) => i.code === 'CONTINGENCY_LOW')) {
      minimums.push({ code: 'CONTINGENCY_LOW', key: 'contingency', minimum: ctx.minContingency });
    }
    if (issues.some((i) => i.code === 'CATERING_BELOW_FLOOR')) {
      minimums.push({ code: 'CATERING_BELOW_FLOOR', key: 'catering', minimum: ctx.cateringFloor * input.guests });
    }
    if (issues.some((i) => i.code === 'REQUIREMENT_UNFUNDED')) {
      const rs = ctx?.reqSummary;
      if (rs?.catering?.meals > 1 && rs?.cateringTarget > 0) {
        minimums.push({ code: 'REQUIREMENT_UNFUNDED', key: 'catering', minimum: rs.cateringTarget });
      }
      if (rs?.techTarget > 0) minimums.push({ code: 'REQUIREMENT_UNFUNDED', key: 'tech', minimum: rs.techTarget });
    }

    const { lines, changes, shortfalls } = rebalance(artifact, minimums, input, { repairTotal });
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
      const from = moves.map((m) => `${CATEGORIES[m.from].label.toLowerCase()} ${money(m.amount)}`).join(', ');
      out.push(`${CATEGORIES[to].label} +${money(gained)}, taken from: ${from}.`);
    }
    const unresolvedCodes = new Set(shortfalls.map((s) => s.code));
    for (const iss of issues) {
      if (!unresolvedCodes.has(iss.code)) {
        addressedIssues.push({ id: iss.id ?? null, code: iss.code, affectedItem: iss.affectedItem ?? null, action: 'Rebalanced budget lines.' });
      }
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
  if (deliverable === 'schedule') {
    const r = reviseSchedule(artifact, issues, input, ctx);
    return { artifact: r.schedule, changes: r.changes, addressedIssues: r.addressedIssues, unresolved: r.unresolved };
  }
  const r = reviseChecklist(artifact, issues, input, ctx, masterPlan);
  return { artifact: r.items, changes: r.changes, addressedIssues: r.addressedIssues, unresolved: r.unresolved };
}
