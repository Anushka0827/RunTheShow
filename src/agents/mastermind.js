/**
 * Mastermind: reads the brief, derives planning context, sets strategy/dependencies/constraints,
 * breaks the job into assignments for Workhorse, and re-assigns targeted fixes when Devil's Advocate
 * sends work back.
 */
import { CATEGORIES, EVENT_TYPES, RULES } from '../domain/config.js';
import { formatMoney, fromINR, toINR } from '../domain/money.js';
import { extractRequirements, summarizeRequirements } from '../domain/requirements.js';
import { daysBetween, parseHHMM } from '../domain/time.js';

const TIERS = [
  [1, 'underfunded'],
  [1.5, 'lean'],
  [3, 'standard'],
  [Infinity, 'premium'],
];

export function buildContext(input) {
  const tpl = EVENT_TYPES[input.eventType];
  const daysUntil = daysBetween(input.today, input.date);
  const perHead = input.budget / input.guests;
  const ratio = toINR(perHead, input.currency) / tpl.minPerHeadINR;
  const tier = TIERS.find(([limit]) => ratio < limit)[1];
  const requirements = extractRequirements(input.notes ?? '', input);
  const reqSummary = summarizeRequirements(requirements, input, tpl);
  const effectiveDurationMin = reqSummary.duration ? Math.max(tpl.durationMin, reqSummary.duration.hours * 60) : tpl.durationMin;
  return {
    label: tpl.label,
    daysUntil,
    leadDays: tpl.leadDays,
    timelineTight: daysUntil < tpl.leadDays,
    perHead,
    ratio,
    tier,
    surplusBudget: ratio >= 5 && reqSummary.workstationUnits === 0 && (reqSummary.catering.meals ?? 0) <= 1,
    outdoor: reqSummary.flagSet.has('outdoor'),
    largeCrowd: input.guests >= 500,
    startMin: parseHHMM(input.startTime) ?? parseHHMM(tpl.startTime),
    limitOffset: effectiveDurationMin + RULES.endGraceMinutes,
    durationHours: Math.round((effectiveDurationMin / 60) * 10) / 10,
    checkInMinutes: Math.max(1, Math.ceil(input.guests / RULES.guestsPerCheckInMinute)),
    cateringFloor: fromINR(tpl.cateringFloorINR, input.currency),
    operationalCeiling: fromINR(tpl.minPerHeadINR * 4, input.currency) * input.guests,
    minContingency: Math.ceil(input.budget * RULES.minContingency),
    minPerHeadINR: tpl.minPerHeadINR,
    requirements,
    reqSummary,
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function deriveStrategy(ctx, brief) {
  let posture = 'balanced';
  let rationale = 'Standard timeline and funding: follow template baseline with 10% reserve.';
  if (ctx.tier === 'underfunded') {
    posture = 'budget-constrained';
    rationale = 'Underfunded brief: protect mandatory catering and 10% contingency floors before discretionary lines.';
  } else if (ctx.timelineTight) {
    posture = 'compressed-timeline';
    rationale = `Short lead time (${ctx.daysUntil}d vs ${ctx.leadDays}d): compress critical bookings into the next week.`;
  } else if (ctx.largeCrowd || ctx.reqSummary.workstationUnits > 0) {
    posture = 'high-throughput';
    rationale = 'High headcount/hardware load: size check-in waves, power, Wi-Fi APs, and meal counters up front.';
  } else if (ctx.surplusBudget) {
    posture = 'surplus-preserve';
    rationale = 'High per-head budget: hold operational lines at realistic ceilings and park surplus in reserve.';
  }
  return {
    posture,
    rationale: brief.strategy || rationale,
    avoidSpendInflation: ctx.surplusBudget,
    staggerCheckIn: ctx.checkInMinutes > 45 || ctx.largeCrowd,
    weatherBackup: ctx.outdoor,
    crowdSafety: ctx.largeCrowd || ctx.reqSummary.flagSet.has('first_aid') || ctx.reqSummary.flagSet.has('security'),
  };
}

function buildDependencies(ctx) {
  const deps = [
    {
      id: 'dep-venue-tech',
      fromMatch: '(?:lock|book|secure|get).*?(?:venue|hall|campus|permission)',
      toMatch: '(?:sound|av|rehearsal|power|wi-?fi|decor|stage)',
      label: 'Venue lock -> AV, power & stage setup',
      reason: 'Venue contract and electrical specs gate AV, Wi-Fi, and decor sizing.',
    },
    {
      id: 'dep-caterer-headcount',
      fromMatch: '(?:book|choose|finalise).*?(?:cater|menu)',
      toMatch: 'final headcount',
      label: 'Caterer booking -> Final headcount lock',
      reason: 'Caterer agreement and menu must be locked before final headcount confirmation.',
    },
  ];
  if (ctx.reqSummary?.workstationUnits > 0) {
    deps.push({
      id: 'dep-power-loadtest',
      fromMatch: '(?:generator|power distribution|access points)',
      toMatch: '(?:stage|load test|rehearse|tech rehearsal)',
      label: 'Power/Wi-Fi deploy -> Day-before load test',
      reason: 'Power and AP capacity must be staged before running the full load test.',
    });
  }
  return deps;
}

export function plan(input, ctx, brief = { strategy: '', priorities: [], watchouts: [], dependencies: [] }) {
  const money = (n) => formatMoney(n, input.currency);
  const timeline = ctx.daysUntil === 0 ? 'today' : `${plural(ctx.daysUntil, 'day')} away`;
  const lead = ctx.timelineTight ? `tight (typical lead time is ${ctx.leadDays} days)` : 'comfortable';
  const noteCount = ctx.requirements?.length ?? 0;

  const strategy = deriveStrategy(ctx, brief);
  const dependencies = buildDependencies(ctx);
  const constraints = {
    maxBudget: input.budget,
    minContingency: ctx.minContingency,
    cateringFloorTotal: ctx.cateringFloor * input.guests,
    durationMin: ctx.limitOffset,
    guests: input.guests,
    daysUntil: ctx.daysUntil,
    tightLeadTime: ctx.timelineTight,
    underfunded: ctx.tier === 'underfunded',
    surplusBudget: ctx.surplusBudget,
    outdoor: ctx.outdoor,
  };

  const summary =
    `${ctx.label} for ${plural(input.guests, 'guest')} on ${input.date} (${timeline}). ` +
    `Budget ${money(input.budget)} = ${money(Math.round(ctx.perHead))} per head (${ctx.tier} for this event type). ` +
    `Lead time is ${lead}. Strategy: ${strategy.posture}.` +
    (noteCount ? ` Parsed ${plural(noteCount, 'custom requirement')} (${ctx.durationHours}h window).` : '');

  const priorities = [...(brief.priorities ?? [])];
  if (!priorities.length) {
    if (ctx.timelineTight) priorities.push(`Compress critical bookings into ${Math.max(1, ctx.daysUntil)} day(s).`);
    if (ctx.surplusBudget) priorities.push('Keep operational budgets grounded; hold surplus in reserve.');
    if (ctx.outdoor) priorities.push('Secure indoor/tent rain backup before locking decor or AV.');
  }

  const watchouts = [...(brief.watchouts ?? [])];
  if (ctx.outdoor && !watchouts.some((w) => /weather|rain|outdoor/i.test(w))) {
    watchouts.push('Outdoor venue: weather uncertainty requires covered/indoor contingency.');
  }
  if (ctx.largeCrowd && !watchouts.some((w) => /crowd|check-?in|first-aid/i.test(w))) {
    watchouts.push(`${input.guests} attendees need staggered arrival waves and dedicated first-aid.`);
  }

  const assignments = [
    {
      deliverable: 'schedule',
      agent: 'Workhorse',
      brief: `Build the run of show (${ctx.durationHours}h window, posture: ${strategy.posture}). Check-in for ${plural(input.guests, 'guest')} needs ~${ctx.checkInMinutes} min${strategy.staggerCheckIn ? ' (stagger arrival waves)' : ''}.`,
    },
    {
      deliverable: 'budget',
      agent: 'Workhorse',
      brief: `Split ${money(input.budget)} across ${Object.keys(CATEGORIES).length} lines. Keep contingency >= 10% and food >= ${money(ctx.cateringFloor)}/head${strategy.avoidSpendInflation ? '; park surplus in contingency' : ''}.`,
    },
    {
      deliverable: 'checklist',
      agent: 'Workhorse',
      brief: `Create dated, owned tasks working back from ${input.date} respecting ${dependencies.length} task dependencies.`,
    },
  ];

  const rs = ctx.reqSummary;
  const assumptions = [];
  if (!input.startTime) {
    assumptions.push(`Assumed default doors-open time (${EVENT_TYPES[input.eventType].startTime}) because no start time was provided.`);
  }
  assumptions.push(`Assumed 2 check-in desks at ~${RULES.guestsPerCheckInMinute} guests/min (~${ctx.checkInMinutes} min total check-in).`);
  if (!ctx.outdoor) {
    assumptions.push('Assumed covered indoor venue; add outdoor notes if weather exposure applies.');
  }
  if (rs?.workstationUnits > 0) {
    assumptions.push(`Assumed ${rs.wattsPerUnit} W/unit, 6% spare hardware (${rs.spareUnits} units), and 1 Wi-Fi AP per 50 devices.`);
  }
  if (rs?.catering.present) {
    assumptions.push(`Assumed 5% catering buffer (${rs.catering.servingsPerMeal} servings) across ${rs.catering.stations} counters (~150/counter).`);
  }
  if (rs?.duration?.conflictingValues?.length > 1) {
    assumptions.push(`Conflicting durations in notes (${rs.duration.conflictingValues.join('h, ')}h); planned for ${rs.duration.hours}h.`);
  } else if (rs?.duration && rs.duration.hours * 60 < EVENT_TYPES[input.eventType].durationMin) {
    assumptions.push(`Notes mentioned ${rs.duration.hours}h; kept ${ctx.label.toLowerCase()} template baseline of ${ctx.durationHours}h.`);
  }

  if (rs?.workstationUnits > 0) {
    assignments.push({
      deliverable: 'resources',
      agent: 'Workhorse',
      brief: `Resource plan: ${rs.workstationUnits} workstations (+${rs.spareUnits} spares, ${rs.powerKW} kW power, ${rs.accessPoints} APs, ${rs.setupHours}h setup).`,
    });
  }
  if (rs?.furnitureUnits > 0) {
    const items = rs.equipment.filter((e) => !e.isComputing).map((e) => `${e.count} ${e.item}s`).join(', ');
    assignments.push({
      deliverable: 'resources',
      agent: 'Workhorse',
      brief: `Floor setup: ${items}.`,
    });
  }
  if (rs?.catering.present) {
    const mealLabel = rs.catering.meals > 0 ? plural(rs.catering.meals, 'meal') : 'snack & beverage runs';
    assignments.push({
      deliverable: 'resources',
      agent: 'Workhorse',
      brief: `Catering plan: ${mealLabel} × ${input.guests} people (${rs.catering.servingsPerMeal} servings/meal, ${rs.catering.stations} stations).`,
    });
  }
  if (rs?.flags.length > 0) {
    assignments.push({
      deliverable: 'resources',
      agent: 'Workhorse',
      brief: `Facility requirements: ${rs.flags.map((f) => f.label).join(', ')}.`,
    });
  }

  return {
    summary,
    strategy,
    priorities,
    assignments,
    dependencies,
    dependencyNotes: brief.dependencies ?? [],
    constraints,
    watchouts,
    assumptions,
  };
}

/** Group blocker issues by deliverable so each one goes back to Workhorse as a targeted repair job. */
export function replan(blockers) {
  const byDeliverable = new Map();
  for (const issue of blockers) {
    const target = issue.deliverable || issue.affectedSection;
    if (!byDeliverable.has(target)) byDeliverable.set(target, []);
    byDeliverable.get(target).push(issue);
  }
  return [...byDeliverable].map(([deliverable, issues]) => ({
    deliverable,
    agent: 'Workhorse',
    issues,
    issueIds: issues.map((i) => i.id).filter(Boolean),
    brief: `Fix ${plural(issues.length, 'issue')} in ${deliverable}: ${issues.map((i) => `${i.code}${i.affectedItem ? ` (${i.affectedItem})` : ''}`).join(', ')}.`,
  }));
}
