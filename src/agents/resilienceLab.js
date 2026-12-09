/**
 * Event Resilience Lab: post-verification stress-testing stage that derives event-specific
 * disruptions from the verified baseline plan, calculates deterministic impact across schedule,
 * budget, resources and dependencies, and optionally augments recovery notes via Gemini.
 *
 * Never mutates the verified baseline plan.
 */
import { CATEGORIES, RULES } from '../domain/config.js';
import { formatMoney, fromINR } from '../domain/money.js';
import { programEnd } from './workhorse.js';

function findDownstreamBlocks(blocks, targetKey) {
  const idx = blocks.findIndex((b) => b.key === targetKey);
  if (idx === -1) return [];
  return blocks.slice(idx + 1).filter((b) => b.kind !== 'setup').map((b) => b.title);
}

function buildAttendanceScenario({ input, ctx, state }) {
  const extraGuests = Math.max(5, Math.ceil(input.guests * 0.2));
  const checkin = state.schedule.blocks.find((b) => b.key === 'checkin');
  const meal = state.schedule.blocks.find((b) => b.kind === 'meal');
  const contingency = state.budget.lines.find((l) => l.key === 'contingency')?.amount ?? 0;

  const meals = ctx.reqSummary.catering.meals ?? 0;
  const mealFactor = meals > 1 ? Math.min(3, meals * 0.75) : 1;
  const extraCheckInMin = Math.ceil(extraGuests / RULES.guestsPerCheckInMinute);
  const extraCateringCost = Math.round(extraGuests * ctx.cateringFloor * mealFactor);
  const contingencyRemaining = contingency - extraCateringCost;
  const endAfterSurge = programEnd(state.schedule) + extraCheckInMin;
  const windowOverflowMin = Math.max(0, endAfterSurge - state.schedule.limitOffset);
  const feasible = contingencyRemaining >= 0 && windowOverflowMin === 0;
  const money = (n) => formatMoney(n, input.currency);

  return {
    id: 'res-attendance',
    category: 'attendance',
    title: `+20% attendance surge (+${extraGuests} guests)`,
    description: `${input.guests + extraGuests} attendees arrive instead of ${input.guests}, straining check-in desks and meal portions.`,
    affectedItems: [
      checkin?.title ?? 'Check-in',
      meal?.title ?? 'Meal service',
      CATEGORIES.catering.label,
    ],
    downstreamDependencies: findDownstreamBlocks(state.schedule.blocks, checkin?.key ?? 'checkin').slice(0, 3),
    calculatedImpact: {
      budgetDelta: extraCateringCost,
      contingencyRemaining,
      timeShiftMin: extraCheckInMin,
      windowOverflowMin,
      capacityShortfall: `${extraGuests} portions above baseline headcount`,
    },
    feasible,
    recoveryOptions: [
      { source: 'deterministic', action: `Open ${Math.max(1, Math.ceil(extraGuests / 60))} overflow check-in desk(s) or pre-scan QR passes to recover ${extraCheckInMin} min.` },
      { source: 'deterministic', action: contingencyRemaining >= 0 ? `Draw ${money(extraCateringCost)} from contingency (${money(contingencyRemaining)} remaining).` : `Approve ${money(Math.abs(contingencyRemaining))} emergency catering top-up or cap walk-ins at ${input.guests}.` },
    ],
    assumptions: [`Assumed ${RULES.guestsPerCheckInMinute} guests/min check-in rate and ${money(ctx.cateringFloor)}/head base catering floor${mealFactor > 1 ? ` (×${mealFactor} multi-meal factor)` : ''}.`],
    unresolvedRisks: feasible ? [] : [`${!contingencyRemaining || contingencyRemaining < 0 ? 'Contingency exhausted by extra portions' : 'Check-in surge pushes program past venue window'}.`],
  };
}

function buildInfrastructureScenario({ input, ctx, state }) {
  const rs = ctx.reqSummary;
  const techLine = state.budget.lines.find((l) => l.key === 'tech');
  const contingency = state.budget.lines.find((l) => l.key === 'contingency')?.amount ?? 0;
  const mainProg = state.schedule.blocks.find((b) => b.kind === 'program');
  const money = (n) => formatMoney(n, input.currency);

  const hasWorkstations = rs.workstationUnits > 0;
  const unitsAffected = hasWorkstations ? Math.max(1, Math.ceil(rs.workstationUnits * 0.25)) : 0;
  const apShortfall = rs.accessPoints > 0 ? Math.max(1, Math.ceil(rs.accessPoints * 0.25)) : 0;
  const backupCost = hasWorkstations
    ? fromINR(unitsAffected * 150 + apShortfall * 3000, input.currency)
    : fromINR(15000, input.currency);
  const contingencyRemaining = contingency - backupCost;
  const timeShiftMin = hasWorkstations ? 45 : 30;
  const feasible = contingencyRemaining >= 0 && (programEnd(state.schedule) + timeShiftMin <= state.schedule.limitOffset);

  return {
    id: 'res-infrastructure',
    category: 'infrastructure',
    title: hasWorkstations
      ? `25% power/Wi-Fi drop (${unitsAffected} workstations, ${apShortfall} APs offline)`
      : 'Primary AV / Wi-Fi drop during main session',
    description: hasWorkstations
      ? `A tripped breaker or AP failure knocks ${unitsAffected} stations and ${apShortfall} access points offline mid-event.`
      : `Primary sound/projection or venue Wi-Fi drops for ${timeShiftMin} min during "${mainProg?.title ?? 'Main session'}".`,
    affectedItems: [
      CATEGORIES.tech.label,
      hasWorkstations ? 'PC & workstation setup' : (mainProg?.title ?? 'Main program'),
      ...state.checklist.filter((t) => t.category === 'tech').slice(0, 2).map((t) => t.title),
    ],
    downstreamDependencies: findDownstreamBlocks(state.schedule.blocks, mainProg?.key ?? 'checkin').slice(0, 3),
    calculatedImpact: {
      budgetDelta: backupCost,
      contingencyRemaining,
      timeShiftMin,
      windowOverflowMin: Math.max(0, programEnd(state.schedule) + timeShiftMin - state.schedule.limitOffset),
      capacityShortfall: hasWorkstations ? `${unitsAffected} stations / ${apShortfall} APs` : 'Primary AV/network circuit',
    },
    feasible,
    recoveryOptions: [
      { source: 'deterministic', action: hasWorkstations ? `Redeploy ${rs.spareUnits} spare units and pre-staged backup APs onto secondary power phase.` : 'Switch to wired backup mic/hotspot kit stored at stage desk.' },
      { source: 'deterministic', action: `Reserve ${money(backupCost)} from contingency for rapid backup hardware/hotspot deployment (${techLine ? `${money(techLine.amount)} tech baseline` : 'tech line'}).` },
    ],
    assumptions: ['Assumed spare hardware/backup circuit can be activated within 30–45 min.'],
    unresolvedRisks: feasible ? [] : ['Emergency hardware rental exceeds remaining contingency or recovery slips past venue window.'],
  };
}

function buildScheduleScenario({ input, state }) {
  const blocks = state.schedule.blocks;
  const pivot = blocks.find((b) => b.kind === 'program') ?? blocks.find((b) => b.kind === 'setup') ?? blocks[0];
  const slipMin = state.schedule.limitOffset >= 720 ? 45 : 30;
  const downstream = findDownstreamBlocks(blocks, pivot?.key);
  const pivotIdx = blocks.findIndex((b) => b.key === pivot?.key);
  const flexBuffer = pivotIdx === -1
    ? 0
    : blocks.slice(pivotIdx + 1).filter((b) => b.flex).reduce((s, b) => s + Math.floor(b.dur / 2), 0);
  const unabsorbedMin = Math.max(0, slipMin - flexBuffer);
  const endAfterSlip = programEnd(state.schedule) + unabsorbedMin;
  const windowOverflowMin = Math.max(0, endAfterSlip - state.schedule.limitOffset);
  const feasible = windowOverflowMin === 0;

  return {
    id: 'res-schedule',
    category: 'schedule',
    title: `${slipMin}-min overrun on "${pivot?.title ?? 'Main program'}"`,
    description: `Speaker/activity overrun pushes "${pivot?.title ?? 'Main program'}" ${slipMin} min late into subsequent blocks.`,
    affectedItems: [pivot?.title ?? 'Main program', ...downstream.slice(0, 2)],
    downstreamDependencies: downstream.slice(0, 4),
    calculatedImpact: {
      budgetDelta: 0,
      contingencyRemaining: state.budget.lines.find((l) => l.key === 'contingency')?.amount ?? 0,
      timeShiftMin: unabsorbedMin,
      windowOverflowMin,
      capacityShortfall: `${flexBuffer} min flexible buffer vs ${slipMin} min slip`,
    },
    feasible,
    recoveryOptions: [
      { source: 'deterministic', action: flexBuffer >= slipMin ? `Compress downstream flexible blocks by ${slipMin} min (total ${flexBuffer} min flex available).` : `Compress flexible blocks (${flexBuffer} min) and negotiate ${windowOverflowMin} min venue overtime.` },
      { source: 'deterministic', action: 'Keep a visible stage timer and 10-min buffer cue before wrap/teardown.' },
    ],
    assumptions: [`Assumed flexible blocks can absorb up to 50% of their duration (${flexBuffer} min).`, `Event duration window is ${Math.round(state.schedule.limitOffset / 60)}h.`],
    unresolvedRisks: feasible ? [] : [`${windowOverflowMin} min overrun cannot be absorbed without cutting fixed sessions or paying venue overtime (event on ${input.date}).`],
  };
}

function buildVendorScenario({ input, state }) {
  const cateringLine = state.budget.lines.find((l) => l.key === 'catering')?.amount ?? 0;
  const contingency = state.budget.lines.find((l) => l.key === 'contingency')?.amount ?? 0;
  const meal = state.schedule.blocks.find((b) => b.kind === 'meal');
  const delayMin = 45;
  const costDelta = Math.round(cateringLine * 0.15);
  const contingencyRemaining = contingency - costDelta;
  const windowOverflowMin = Math.max(0, programEnd(state.schedule) + delayMin - state.schedule.limitOffset);
  const feasible = contingencyRemaining >= 0 && windowOverflowMin === 0;
  const money = (n) => formatMoney(n, input.currency);

  return {
    id: 'res-vendor',
    category: 'vendor',
    title: `Caterer 45-min delay or +15% vendor price spike`,
    description: `Primary food vendor delivers ${delayMin} min late or raises prices by ${money(costDelta)} (+15%).`,
    affectedItems: [meal?.title ?? 'Meal service', CATEGORIES.catering.label],
    downstreamDependencies: findDownstreamBlocks(state.schedule.blocks, meal?.key ?? 'checkin').slice(0, 3),
    calculatedImpact: {
      budgetDelta: costDelta,
      contingencyRemaining,
      timeShiftMin: delayMin,
      windowOverflowMin,
      capacityShortfall: `Delayed food service (${delayMin} min)`,
    },
    feasible,
    recoveryOptions: [
      { source: 'deterministic', action: 'Swap next flexible program block ahead of meal service so attendees stay engaged during setup.' },
      { source: 'deterministic', action: contingencyRemaining >= 0 ? `Cover ${money(costDelta)} escalation from contingency (${money(contingencyRemaining)} left).` : `Freeze menu extras or split secondary snack vendor to cap shortfall of ${money(Math.abs(contingencyRemaining))}.` },
    ],
    assumptions: ['Assumed local backup snack/beverage supplier is reachable within 45 min.'],
    unresolvedRisks: feasible ? [] : ['Vendor spike exceeds contingency or meal delay breaches venue end window.'],
  };
}

function buildStaffingScenario({ input, ctx, state }) {
  const rs = ctx.reqSummary;
  const setupBlock = state.schedule.blocks.find((b) => b.kind === 'setup');
  const checkin = state.schedule.blocks.find((b) => b.key === 'checkin');
  const contingency = state.budget.lines.find((l) => l.key === 'contingency')?.amount ?? 0;

  const reducedRate = Math.max(2, Math.floor(RULES.guestsPerCheckInMinute * 0.7));
  const degradedCheckInMin = Math.ceil(input.guests / reducedRate);
  const extraCheckInMin = Math.max(0, degradedCheckInMin - (checkin?.dur ?? ctx.checkInMinutes));
  const extraSetupMin = rs.setupMinutesNeeded > 0 ? Math.ceil(rs.setupMinutesNeeded * 0.4) : 0;
  const tempStaffCost = fromINR(Math.max(2, Math.ceil(input.guests / 150)) * 1500, input.currency);
  const contingencyRemaining = contingency - tempStaffCost;
  const feasible = contingencyRemaining >= 0 && (programEnd(state.schedule) + extraCheckInMin <= state.schedule.limitOffset);
  const money = (n) => formatMoney(n, input.currency);

  return {
    id: 'res-staffing',
    category: 'staffing',
    title: '30% check-in & setup crew no-show',
    description: `Thirty percent of on-site volunteers/tech crew fail to arrive, slowing check-in to ${reducedRate} guests/min${extraSetupMin ? ` and adding ${extraSetupMin} min to setup` : ''}.`,
    affectedItems: [checkin?.title ?? 'Check-in', setupBlock?.title ?? 'Venue setup', CATEGORIES.people.label],
    downstreamDependencies: findDownstreamBlocks(state.schedule.blocks, checkin?.key ?? 'checkin').slice(0, 3),
    calculatedImpact: {
      budgetDelta: tempStaffCost,
      contingencyRemaining,
      timeShiftMin: extraCheckInMin + extraSetupMin,
      windowOverflowMin: Math.max(0, programEnd(state.schedule) + extraCheckInMin - state.schedule.limitOffset),
      capacityShortfall: `30% staffing loss (${rs.techCrew ? `${Math.ceil(rs.techCrew * 0.3)} techs` : 'desk volunteers'})`,
    },
    feasible,
    recoveryOptions: [
      { source: 'deterministic', action: `Cross-train 2 floor ushers onto check-in desks and enable self-check-in QR queue.` },
      { source: 'deterministic', action: `Hire standby crew from contingency (${money(tempStaffCost)}; ${money(contingencyRemaining)} remaining).` },
    ],
    assumptions: ['Assumed standby staffing agency or reserve volunteers can cover within 60 min.'],
    unresolvedRisks: feasible ? [] : ['Crew shortage causes registration backlog past venue schedule limits.'],
  };
}

function buildEnvironmentalScenario({ input, ctx, state }) {
  const contingency = state.budget.lines.find((l) => l.key === 'contingency')?.amount ?? 0;
  const setupBlock = state.schedule.blocks.find((b) => b.kind === 'setup');
  const firstProg = state.schedule.blocks.find((b) => b.kind === 'program');
  const money = (n) => formatMoney(n, input.currency);

  if (ctx.outdoor) {
    const coverCost = fromINR(25000 + input.guests * 100, input.currency);
    const contingencyRemaining = contingency - coverCost;
    const shiftMin = 60;
    const windowOverflowMin = Math.max(0, programEnd(state.schedule) + shiftMin - state.schedule.limitOffset);
    const feasible = contingencyRemaining >= 0 && windowOverflowMin === 0;
    return {
      id: 'res-environment',
      category: 'environmental',
      title: 'Sudden rain / weather shift on outdoor site',
      description: 'Forecast deteriorates 2 hours before doors, forcing waterproof tenting or indoor hall migration.',
      affectedItems: [setupBlock?.title ?? 'Setup', firstProg?.title ?? 'Main program', CATEGORIES.decor.label, CATEGORIES.tech.label],
      downstreamDependencies: findDownstreamBlocks(state.schedule.blocks, setupBlock?.key ?? 'checkin').slice(0, 4),
      calculatedImpact: {
        budgetDelta: coverCost,
        contingencyRemaining,
        timeShiftMin: shiftMin,
        windowOverflowMin,
        capacityShortfall: `Covered shelter for ${input.guests} guests`,
      },
      feasible,
      recoveryOptions: [
        { source: 'deterministic', action: 'Activate pre-booked indoor fallback hall or waterproof canopy contract 24h prior.' },
        { source: 'deterministic', action: `Allocate ${money(coverCost)} from contingency for waterproofing & power tarps.` },
      ],
      assumptions: ['Assumed indoor fallback or side-walled canopy was optioned during venue booking.'],
      unresolvedRisks: feasible ? [] : ['Weather mitigation cost exceeds contingency reserve or shift pushes past venue end.'],
    };
  }

  const accessDelayMin = 45;
  const setupDur = setupBlock?.dur ?? 60;
  const remainingSetup = Math.max(0, setupDur - accessDelayMin);
  const setupShortfall = Math.max(0, (ctx.reqSummary.setupMinutesNeeded || 45) - remainingSetup);
  const feasible = setupShortfall === 0;

  return {
    id: 'res-environment',
    category: 'environmental',
    title: 'Venue load-in delayed 45 min at gate',
    description: `Previous venue booking or freight lift lock delays "${setupBlock?.title ?? 'Setup'}" by ${accessDelayMin} min.`,
    affectedItems: [setupBlock?.title ?? 'Venue setup', CATEGORIES.venue.label, CATEGORIES.logistics.label],
    downstreamDependencies: [state.schedule.blocks.find((b) => b.kind === 'arrival')?.title ?? 'Arrival', firstProg?.title ?? 'Main program'],
    calculatedImpact: {
      budgetDelta: 0,
      contingencyRemaining: contingency,
      timeShiftMin: setupShortfall,
      windowOverflowMin: Math.max(0, programEnd(state.schedule) + setupShortfall - state.schedule.limitOffset),
      capacityShortfall: setupShortfall > 0 ? `${setupShortfall} min setup shortfall` : 'Absorbed inside setup margin',
    },
    feasible,
    recoveryOptions: [
      { source: 'deterministic', action: 'Pre-stage kits on rolling carts so decor and AV load in simultaneously.' },
      { source: 'deterministic', action: setupShortfall > 0 ? `Delay doors by ${setupShortfall} min or add parallel setup crew.` : 'Existing setup window absorbs the 45-min delay without shifting doors.' },
    ],
    assumptions: ['Assumed dock and freight elevator remain dedicated once access opens.'],
    unresolvedRisks: feasible ? [] : [`Compressed setup (${remainingSetup} min) risks incomplete AV/equipment check before doors.`],
  };
}

function buildBudgetScenario({ input, state }) {
  const nonCont = state.budget.lines.filter((l) => l.key !== 'contingency').sort((a, b) => b.amount - a.amount);
  const top = nonCont[0];
  const contingency = state.budget.lines.find((l) => l.key === 'contingency')?.amount ?? 0;
  const spike = Math.round((top?.amount ?? 0) * 0.2);
  const contingencyRemaining = contingency - spike;
  const feasible = contingencyRemaining >= 0;
  const money = (n) => formatMoney(n, input.currency);

  return {
    id: 'res-budget',
    category: 'budget',
    title: `+20% cost overrun on ${top?.label ?? 'largest line'}`,
    description: `${top?.label ?? 'Primary expense'} rises by ${money(spike)} above estimate due to vendor taxes or overtime.`,
    affectedItems: [top?.label ?? 'Primary line', CATEGORIES.contingency.label],
    downstreamDependencies: state.checklist.filter((t) => t.category === top?.key).slice(0, 2).map((t) => t.title),
    calculatedImpact: {
      budgetDelta: spike,
      contingencyRemaining,
      timeShiftMin: 0,
      windowOverflowMin: 0,
      capacityShortfall: contingencyRemaining < 0 ? `${money(Math.abs(contingencyRemaining))} uncovered` : 'Covered by reserve',
    },
    feasible,
    recoveryOptions: [
      { source: 'deterministic', action: feasible ? `Absorb ${money(spike)} directly from Contingency reserve (${money(contingencyRemaining)} remaining).` : `Cut discretionary decor/print lines or cap ${top?.label?.toLowerCase()} scope by ${money(Math.abs(contingencyRemaining))}.` },
    ],
    assumptions: [`Largest line is ${top?.label} (${money(top?.amount ?? 0)}) against ${money(contingency)} reserve.`],
    unresolvedRisks: feasible ? [] : [`Reserve is ${money(Math.abs(contingencyRemaining))} short; requires sponsor top-up or scope cut.`],
  };
}

/**
 * Run plan-aware disruption simulations against a verified baseline plan.
 * @returns {Promise<{summary:string, overallScore:number, scenarios:Array<object>, aiEnhanced:boolean}>}
 */
export async function runResilienceLab({ input, ctx, state, verification, advisor }) {
  const rs = ctx.reqSummary;
  const scenarios = [];

  scenarios.push(buildAttendanceScenario({ input, ctx, state }));
  if (rs.workstationUnits > 0 || rs.wifiFlag || rs.powerFlag || (state.budget.lines.find((l) => l.key === 'tech')?.amount ?? 0) > 0) {
    scenarios.push(buildInfrastructureScenario({ input, ctx, state }));
  }
  scenarios.push(buildBudgetScenario({ input, state }));
  scenarios.push(buildScheduleScenario({ input, state }));
  if (rs.catering.present || (state.budget.lines.find((l) => l.key === 'catering')?.amount ?? 0) > 0) {
    scenarios.push(buildVendorScenario({ input, state }));
  }
  if (ctx.outdoor || state.schedule.blocks.some((b) => b.kind === 'setup')) {
    scenarios.push(buildEnvironmentalScenario({ input, ctx, state }));
  }
  if (input.guests >= 150 || rs.techCrew > 0) {
    scenarios.push(buildStaffingScenario({ input, ctx, state }));
  }

  // Keep up to 6 most informative scenarios without dropping core budget/schedule/attendance checks.
  const selected = scenarios.slice(0, 6);

  let aiEnhanced = false;
  if (advisor?.resilience) {
    const aiNotes = await advisor.resilience(input, ctx, state, selected);
    if (Array.isArray(aiNotes) && aiNotes.length > 0) {
      aiEnhanced = true;
      for (const note of aiNotes) {
        const target = selected.find((s) => s.id === note.scenarioId);
        if (!target) continue;
        if (note.riskNote) target.unresolvedRisks.push(`AI insight: ${note.riskNote}`);
        if (note.recoveryOption) target.recoveryOptions.push({ source: 'gemini', action: note.recoveryOption });
      }
    }
  }

  const passedCount = selected.filter((s) => s.feasible).length;
  const overallScore = Math.round((passedCount / Math.max(1, selected.length)) * 100);
  const summary =
    `Simulated ${selected.length} event-specific disruptions on the ${verification.status} baseline: ` +
    `${passedCount}/${selected.length} remain feasible without exceeding budget reserve or venue window (${overallScore}% resilience score).`;

  return {
    summary,
    overallScore,
    scenarios: selected,
    aiEnhanced,
  };
}
