/**
 * Devil's Advocate: independent auditor assuming the plan is wrong until proven otherwise.
 * Every check is deterministic and returns structured issue contracts identifying the affected
 * section, exact item, reason, severity, and recommended fix.
 */
import { CATEGORIES, RULES } from '../domain/config.js';
import { formatMoney } from '../domain/money.js';
import { formatMinutes } from '../domain/time.js';
import { findDependencyViolations, missingRequirementTasks, programEnd } from './resources.js';

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

const issue = (code, severity, deliverable, affectedItem, message, recommendedFix = '') => ({
  source: 'deterministic',
  code,
  severity,
  deliverable,
  affectedSection: deliverable,
  affectedItem,
  message,
  reason: message,
  recommendedFix,
  status: 'open',
});

const CHECKS = [
  {
    id: 'budget-sums',
    run: ({ budget }) => {
      const sum = budget.lines.reduce((s, l) => s + l.amount, 0);
      const negative = budget.lines.some((l) => l.amount < 0);
      return sum !== budget.total || negative
        ? [issue(
          'BUDGET_SUM',
          'blocker',
          'budget',
          'Total budget',
          `Lines add up to ${sum} but the budget is ${budget.total}${negative ? ' and a line is negative' : ''}.`,
          'Re-normalise budget lines so every line is >= 0 and lines sum exactly to total budget.',
        )]
        : [];
    },
  },
  {
    id: 'contingency-reserve',
    run: ({ budget }, { ctx, input }) => {
      const line = budget.lines.find((l) => l.key === 'contingency');
      return line.amount < ctx.minContingency
        ? [issue(
          'CONTINGENCY_LOW',
          'blocker',
          'budget',
          CATEGORIES.contingency.label,
          `Contingency is ${line.pct}% (${formatMoney(line.amount, input.currency)}). Events overrun; the reserve must be at least ${RULES.minContingency * 100}% (${formatMoney(ctx.minContingency, input.currency)}).`,
          `Rebalance donor lines to raise Contingency reserve to at least ${formatMoney(ctx.minContingency, input.currency)}.`,
        )]
        : [];
    },
  },
  {
    id: 'catering-floor',
    run: ({ budget }, { ctx, input }) => {
      const line = budget.lines.find((l) => l.key === 'catering');
      const perHead = line.amount / input.guests;
      return perHead < ctx.cateringFloor
        ? [issue(
          'CATERING_BELOW_FLOOR',
          'blocker',
          'budget',
          CATEGORIES.catering.label,
          `Food works out to ${formatMoney(Math.floor(perHead), input.currency)} per head. Below ${formatMoney(ctx.cateringFloor, input.currency)} a caterer will cut portions or quality.`,
          `Move funds from flexible categories to reach ${formatMoney(ctx.cateringFloor, input.currency)} per head.`,
        )]
        : [];
    },
  },
  {
    id: 'overall-funding',
    run: (_state, { ctx, input }) =>
      ctx.tier === 'underfunded'
        ? [issue(
          'UNDERFUNDED',
          'risk',
          'budget',
          'Overall budget',
          `${formatMoney(Math.round(ctx.perHead), input.currency)} per head is below the realistic minimum for a ${ctx.label.toLowerCase()}. Expect to cut guests, duration or scope.`,
          'Increase total budget or reduce guest count / event duration.',
        )]
        : [],
  },
  {
    id: 'schedule-validity',
    run: ({ schedule }) => {
      const bad = schedule.blocks.find((b) => !Number.isFinite(b.dur) || b.dur <= 0 || !Number.isFinite(b.offset) || !HHMM.test(b.time ?? '') || !HHMM.test(b.endTime ?? ''));
      return bad
        ? [issue(
          'SCHEDULE_VALIDITY',
          'blocker',
          'schedule',
          bad.title || bad.key,
          `Schedule block "${bad.title}" has an invalid duration or clock time.`,
          'Reset invalid duration/offset and recalculate clock times.',
        )]
        : [];
    },
  },
  {
    id: 'schedule-overlap',
    run: ({ schedule }) => {
      const sorted = [...schedule.blocks].sort((a, b) => a.offset - b.offset);
      const clashes = [];
      let firstAffected = null;
      for (let i = 1; i < sorted.length; i += 1) {
        const prev = sorted[i - 1];
        if (prev.offset + prev.dur > sorted[i].offset) {
          if (!firstAffected) firstAffected = prev.title;
          clashes.push(`"${prev.title}" runs into "${sorted[i].title}" by ${prev.offset + prev.dur - sorted[i].offset} min`);
        }
      }
      return clashes.length
        ? [issue(
          'SCHEDULE_OVERLAP',
          'blocker',
          'schedule',
          firstAffected,
          `${clashes[0]}${clashes.length > 1 ? ` (+${clashes.length - 1} more)` : ''}.`,
          'Repack subsequent schedule blocks sequentially after check-in.',
        )]
        : [];
    },
  },
  {
    id: 'schedule-window',
    run: ({ schedule }) => {
      const over = programEnd(schedule) - schedule.limitOffset;
      return over > 0
        ? [issue(
          'SCHEDULE_OVERRUN',
          'blocker',
          'schedule',
          'Program end',
          `The program ends ${over} min after the planned venue window (${formatMinutes(schedule.startMin + schedule.limitOffset)}).`,
          'Trim flexible blocks to fit inside the venue window or extend the booking.',
        )]
        : [];
    },
  },
  {
    id: 'schedule-phases',
    run: ({ schedule }) => {
      const kinds = new Set(schedule.blocks.map((b) => b.kind));
      const missing = ['setup', 'arrival', 'meal', 'teardown'].filter((k) => !kinds.has(k));
      return missing.length
        ? [issue('SCHEDULE_PHASES', 'blocker', 'schedule', missing[0], `Missing phases: ${missing.join(', ')}.`, 'Restore missing event phase blocks.')]
        : [];
    },
  },
  {
    id: 'checkin-bottleneck',
    run: ({ schedule }, { input }) => {
      const checkin = schedule.blocks.find((b) => b.key === 'checkin');
      return checkin && checkin.dur > 60
        ? [issue(
          'CHECKIN_BOTTLENECK',
          'risk',
          'schedule',
          checkin.title,
          `Check-in for ${input.guests} guests takes ~${checkin.dur} min. Add desks or issue staggered arrival slots.`,
          'Open additional registration counters or stagger arrival waves.',
        )]
        : [];
    },
  },
  {
    id: 'noise-curfew',
    run: ({ schedule }) => {
      const late = schedule.blocks.filter((b) => b.kind !== 'teardown' && b.kind !== 'setup' && schedule.startMin + b.offset + b.dur > 23 * 60);
      return late.length
        ? [issue(
          'LATE_FINISH',
          'risk',
          'schedule',
          late[late.length - 1].title,
          `Program finishes after 23:00 ("${late[late.length - 1].title}"). Check local sound curfews and venue overtime rates.`,
          'Confirm venue noise curfew or move high-volume acts earlier.',
        )]
        : [];
    },
  },
  {
    id: 'checklist-not-overdue',
    run: ({ checklist }, { input }) => {
      const overdue = checklist.filter((i) => i.due < input.today);
      return overdue.length
        ? [issue(
          'CHECKLIST_PAST_DUE',
          'blocker',
          'checklist',
          overdue[0].title,
          `${overdue.length} task${overdue.length === 1 ? ' is' : 's are'} dated before today, e.g. "${overdue[0].title}" (due ${overdue[0].due}).`,
          'Compress overdue tasks into the achievable days remaining and mark RUSH.',
        )]
        : [];
    },
  },
  {
    id: 'checklist-before-event',
    run: ({ checklist }, { input }) => {
      const late = checklist.filter((i) => i.due > input.date);
      return late.length
        ? [issue(
          'CHECKLIST_AFTER_EVENT',
          'blocker',
          'checklist',
          late[0].title,
          `${late.length} task(s) are due after the event.`,
          'Move due dates to on or before the event date.',
        )]
        : [];
    },
  },
  {
    id: 'dependency-order',
    run: ({ checklist }, { masterPlan }) => {
      const violations = findDependencyViolations(checklist, masterPlan?.dependencies ?? []);
      if (!violations.length) return [];
      const first = violations[0];
      return [issue(
        'DEPENDENCY_ORDER',
        'blocker',
        'checklist',
        first.pred.title,
        `Prerequisite "${first.pred.title}" (${first.pred.due}) is due after dependent "${first.succ.title}" (${first.succ.due}).`,
        `Pull "${first.pred.title}" on or before ${first.succ.due}.`,
      )];
    },
  },
  {
    id: 'budget-has-owner',
    run: ({ budget, checklist }) => {
      const covered = new Set(checklist.map((i) => i.category));
      const orphans = budget.lines.filter((l) => l.amount > 0 && !covered.has(l.key));
      return orphans.length
        ? [issue(
          'BUDGET_LINK_MISSING',
          'blocker',
          'checklist',
          CATEGORIES[orphans[0].key].label,
          `Money is allocated to ${orphans.map((o) => CATEGORIES[o.key].label.toLowerCase()).join(', ')} but no task owns it.`,
          'Add owned checklist tasks for every funded budget category.',
        )]
        : [];
    },
  },
  {
    id: 'timeline-pressure',
    run: ({ checklist }, { ctx }) => {
      const rushed = checklist.filter((i) => i.rush).length;
      if (ctx.timelineTight) {
        return [issue(
          'TIMELINE_TIGHT',
          'risk',
          'checklist',
          'Event lead time',
          `${ctx.daysUntil} day${ctx.daysUntil === 1 ? '' : 's'} out against a typical ${ctx.leadDays}-day lead time${rushed ? `; ${rushed} tasks were compressed (RUSH)` : ''}. Venue and vendor availability is the real risk.`,
          'Confirm critical vendor availability immediately before locking commitments.',
        )];
      }
      return [];
    },
  },
  {
    id: 'power-capacity',
    run: ({ checklist }, { ctx, missingTasks }) => {
      const rs = ctx?.reqSummary;
      if (!rs || (rs.powerKW <= 50 && !rs.powerFlag)) return [];
      const missing = (missingTasks ?? missingRequirementTasks(checklist, ctx)).filter((t) => t.code === 'POWER_CAPACITY');
      if (!missing.length) return [];
      const loadDesc = rs.powerKW > 50 ? `${rs.powerKW} kW exceeds a typical 50 kW venue circuit` : 'power/charging was requested';
      return [issue(
        'POWER_CAPACITY',
        'blocker',
        'checklist',
        'Power distribution',
        `${loadDesc} with no dedicated generator or UPS distribution task.`,
        missing[0].title,
      )];
    },
  },
  {
    id: 'wifi-capacity',
    run: ({ checklist }, { ctx, missingTasks }) => {
      const rs = ctx?.reqSummary;
      if (!rs || (rs.workstationUnits < 20 && !rs.wifiFlag)) return [];
      const missing = (missingTasks ?? missingRequirementTasks(checklist, ctx)).filter((t) => t.code === 'WIFI_CAPACITY');
      if (!missing.length) return [];
      return [issue(
        'WIFI_CAPACITY',
        'blocker',
        'checklist',
        'Wi-Fi access points',
        `High-density network (${rs.accessPoints} APs, ${rs.bandwidthMbps} Mbps) has no access-point deployment task.`,
        missing[0].title,
      )];
    },
  },
  {
    id: 'crowd-safety',
    run: ({ checklist }, { ctx, input, missingTasks }) => {
      const missing = (missingTasks ?? missingRequirementTasks(checklist, ctx)).filter((t) => t.code === 'CROWD_SAFETY');
      if (!missing.length) return [];
      return [issue(
        'CROWD_SAFETY',
        'blocker',
        'checklist',
        'Crowd & first-aid desk',
        `Large crowd (${input.guests} attendees) has no dedicated crowd-flow marshal or first-aid task.`,
        missing[0].title,
      )];
    },
  },
  {
    id: 'outdoor-weather',
    run: ({ checklist }, { ctx, missingTasks }) => {
      const missing = (missingTasks ?? missingRequirementTasks(checklist, ctx)).filter((t) => t.code === 'OUTDOOR_WEATHER');
      if (!missing.length) return [];
      return [issue(
        'OUTDOOR_WEATHER',
        'blocker',
        'checklist',
        'Weather backup',
        'Outdoor event has no rain/weather backup plan in the checklist.',
        missing[0].title,
      )];
    },
  },
  {
    id: 'catering-throughput',
    run: ({ schedule }, { ctx, input }) => {
      const c = ctx?.reqSummary?.catering;
      if (!c?.present) return [];
      const mealBlocks = schedule.blocks.filter((b) => b.kind === 'meal');
      const maxDur = Math.max(0, ...mealBlocks.map((b) => b.dur));
      const problems = [];
      if (mealBlocks.length < c.mealBlocksNeeded) {
        problems.push(`only ${mealBlocks.length} meal block scheduled for ${c.mealBlocksNeeded} required`);
      }
      if (maxDur < c.recommendedWindowMin) {
        problems.push(`meal window is ${maxDur} min (need ${c.recommendedWindowMin} min for ${input.guests} people across ${c.stations} counters)`);
      }
      return problems.length
        ? [issue(
          'CATERING_THROUGHPUT',
          'blocker',
          'schedule',
          mealBlocks[0]?.title ?? 'Meal service',
          `Catering throughput bottleneck: ${problems.join('; ')}.`,
          `Expand meal blocks to ${c.recommendedWindowMin} min and schedule ${c.mealBlocksNeeded} meal/service windows.`,
        )]
        : [];
    },
  },
  {
    id: 'setup-time',
    run: ({ schedule }, { ctx }) => {
      const needed = ctx?.reqSummary?.setupMinutesNeeded ?? 0;
      if (needed <= 0) return [];
      const setupBlocks = schedule.blocks.filter((b) => b.kind === 'setup');
      const actual = setupBlocks.reduce((s, b) => s + b.dur, 0);
      return actual < needed
        ? [issue(
          'SETUP_TIME',
          'blocker',
          'schedule',
          setupBlocks[0]?.title ?? 'Venue setup',
          `Setup block is ${actual} min, too short for ${ctx.reqSummary.workstationUnits || ctx.reqSummary.furnitureUnits} units (needs ${needed} min).`,
          `Extend pre-doors setup to ${needed} min.`,
        )]
        : [];
    },
  },
  {
    id: 'requirement-unfunded',
    run: ({ budget }, { ctx, input }) => {
      const rs = ctx?.reqSummary;
      if (!rs) return [];
      const short = [];
      let affected = 'Tech / catering';
      const techLine = budget.lines.find((l) => l.key === 'tech');
      if (rs.techTarget > 0 && techLine && techLine.amount < rs.techTarget) {
        affected = CATEGORIES.tech.label;
        short.push(`tech needs ~${formatMoney(rs.techTarget, input.currency)} (has ${formatMoney(techLine.amount, input.currency)})`);
      }
      const catLine = budget.lines.find((l) => l.key === 'catering');
      if (rs.catering.meals > 1 && rs.cateringTarget > 0 && catLine && catLine.amount < rs.cateringTarget) {
        affected = CATEGORIES.catering.label;
        short.push(`multi-meal catering needs ~${formatMoney(rs.cateringTarget, input.currency)} (has ${formatMoney(catLine.amount, input.currency)})`);
      }
      return short.length
        ? [issue(
          'REQUIREMENT_UNFUNDED',
          'blocker',
          'budget',
          affected,
          `Notes require more funding: ${short.join('; ')}.`,
          'Rebalance funds from flexible budget lines toward tech and catering requirements.',
        )]
        : [];
    },
  },
  {
    id: 'notes-not-reflected',
    run: ({ checklist }, { ctx, missingTasks }) => {
      const missing = (missingTasks ?? missingRequirementTasks(checklist, ctx)).filter((t) => t.code === 'NOTES_NOT_REFLECTED');
      if (!missing.length) return [];
      return [issue(
        'NOTES_NOT_REFLECTED',
        'blocker',
        'checklist',
        missing[0].affectedItem ?? missing[0].title,
        `${missing.length} requirement${missing.length === 1 ? '' : 's'} from event notes have no checklist task (e.g. "${missing[0].title}").`,
        missing[0].title,
      )];
    },
  },
];

export const TOTAL_CHECKS = CHECKS.length;

/**
 * @param {{budget:object, schedule:object, checklist:object[]}} state
 * @param {{input:object, ctx:object, masterPlan?:object, waived?:Map<string,string>}} env
 */
export function audit(state, env) {
  const waived = env.waived ?? new Map();
  const missingTasks = env.ctx?.reqSummary ? missingRequirementTasks(state.checklist, env.ctx) : [];
  const checkEnv = { ...env, missingTasks };
  const rawIssues = [];
  let passed = 0;
  for (const check of CHECKS) {
    const found = check.run(state, checkEnv).map((i) =>
      i.severity === 'blocker' && waived.has(i.code)
        ? { ...i, severity: 'risk', accepted: true, status: 'accepted_risk', message: waived.get(i.code), reason: waived.get(i.code) }
        : i,
    );
    if (!found.some((i) => i.severity === 'blocker')) passed += 1;
    rawIssues.push(...found);
  }
  const issues = rawIssues.map((iss, idx) => ({
    id: `issue-${String(idx + 1).padStart(3, '0')}`,
    ...iss,
  }));
  return {
    issues,
    blockers: issues.filter((i) => i.severity === 'blocker'),
    risks: issues.filter((i) => i.severity === 'risk'),
    passed,
    total: CHECKS.length,
  };
}

export function validatePlanSchema(state) {
  const schemaErrors = [];
  if (!state?.budget || !Array.isArray(state.budget.lines)) {
    schemaErrors.push('Missing budget lines.');
  } else {
    const keys = new Set(state.budget.lines.map((l) => l.key));
    for (const reqKey of Object.keys(CATEGORIES)) {
      if (!keys.has(reqKey)) schemaErrors.push(`Missing budget category "${reqKey}".`);
    }
  }
  if (!state?.schedule || !Array.isArray(state.schedule.blocks) || state.schedule.blocks.length === 0) {
    schemaErrors.push('Missing schedule blocks.');
  }
  if (!Array.isArray(state?.checklist) || state.checklist.length === 0) {
    schemaErrors.push('Missing checklist items.');
  } else if (state.checklist.some((i) => !i?.id || !i?.title || !Object.hasOwn(CATEGORIES, i?.category))) {
    schemaErrors.push('Checklist contains invalid item schema.');
  }
  if (!Array.isArray(state?.resources)) {
    schemaErrors.push('Resources must be an array.');
  }
  return schemaErrors;
}

/**
 * Final independent verification after all Workhorse corrections: validates full schema integrity
 * and re-runs deterministic checks (reusing precomputed audit when no revision occurred since the last check).
 */
export function verifyPlan(state, env, cachedReview = null) {
  const schemaErrors = validatePlanSchema(state);
  const review = cachedReview ?? audit(state, env);
  const schemaValid = schemaErrors.length === 0;
  const hasBlockers = !schemaValid || review.blockers.length > 0;
  const status = hasBlockers ? 'not_verified' : review.risks.length > 0 ? 'verified_with_warnings' : 'verified';
  const legacyStatus = hasBlockers ? 'unresolved' : review.risks.length > 0 ? 'approved_with_risks' : 'approved';

  return {
    status,
    legacyStatus,
    schemaValid,
    schemaErrors,
    checksPassed: review.passed,
    checksTotal: review.total,
    issues: review.issues,
    blockers: review.blockers,
    risks: review.risks,
  };
}
