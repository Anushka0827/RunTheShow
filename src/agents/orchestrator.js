/**
 * Orchestrator: maintains the shared planning state across Mastermind -> Workhorse -> Devil's Advocate,
 * deduplicates deterministic and agent audit findings, dispatches targeted repairs, enforces a bounded
 * correction loop (RULES.maxRounds), runs final independent verification, and executes the Event Resilience Lab.
 */
import { RULES } from '../domain/config.js';
import { formatMoney } from '../domain/money.js';
import { audit, verifyPlan } from './devilsAdvocate.js';
import { buildContext, plan, replan } from './mastermind.js';
import { runResilienceLab } from './resilienceLab.js';
import { buildResources, draftBudget, draftChecklist, draftSchedule, revise } from './workhorse.js';

export const nullAdvisor = {
  enabled: false,
  brief: async () => ({ strategy: '', priorities: [], watchouts: [], dependencies: [] }),
  extras: async () => [],
  resources: async () => [],
  assumptions: async () => [],
  observations: async () => [],
  audit: async () => ({ issues: [], notes: [] }),
  resilience: async () => [],
};

const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

function mergeIssues(detReview, extraIssues = []) {
  if (!extraIssues.length) return detReview;
  const seen = new Set(detReview.issues.map((i) => `${i.affectedSection}:${(i.affectedItem ?? '').toLowerCase()}:${i.code}`));
  const merged = [...detReview.issues];
  let idx = merged.length + 1;
  for (const iss of extraIssues) {
    const deliverable = iss.deliverable ?? (iss.affectedSection === 'resources' ? 'checklist' : iss.affectedSection);
    const code = iss.code ?? (iss.severity === 'blocker' ? 'DEVIL_AGENT_BLOCKER' : 'DEVIL_AGENT_RISK');
    const key = `${iss.affectedSection}:${(iss.affectedItem ?? '').toLowerCase()}:${code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push({ id: `issue-${String(idx++).padStart(3, '0')}`, deliverable, code, ...iss });
  }
  return {
    issues: merged,
    blockers: merged.filter((i) => i.severity === 'blocker'),
    risks: merged.filter((i) => i.severity === 'risk'),
    passed: detReview.passed,
    total: detReview.total,
  };
}

export async function runPlan(input, { advisor = nullAdvisor, clock = () => performance.now() } = {}) {
  const started = clock();
  const runAdvisor = typeof advisor?.forRun === 'function' ? advisor.forRun() : advisor;
  const trace = [];
  const ctx = buildContext(input);

  const brief = await runAdvisor.brief(input, ctx);
  const masterPlan = plan(input, ctx, brief);

  const [extras, extraResources, extraAssumptions] = await Promise.all([
    runAdvisor.extras(input, ctx, masterPlan),
    runAdvisor.resources ? runAdvisor.resources(input, ctx, masterPlan) : Promise.resolve([]),
    runAdvisor.assumptions ? runAdvisor.assumptions(input, ctx, masterPlan) : Promise.resolve([]),
  ]);

  trace.push({
    round: 0,
    agent: 'mastermind',
    kind: 'plan',
    text: masterPlan.summary,
    items: masterPlan.assignments.map((a) => `${a.deliverable} -> ${a.agent}: ${a.brief}`),
    notes: [...masterPlan.priorities, ...masterPlan.watchouts],
    ai: runAdvisor.enabled && Boolean(brief.strategy || brief.priorities?.length || brief.watchouts?.length),
  });

  const state = {
    budget: draftBudget(input, ctx, masterPlan),
    schedule: draftSchedule(input, ctx, masterPlan),
    checklist: draftChecklist(input, extras, ctx, masterPlan),
    resources: [],
  };
  state.resources = buildResources(input, ctx, state, extraResources);
  const assumptions = [...(masterPlan.assumptions ?? []), ...(state.budget.assumptions ?? []), ...extraAssumptions];
  delete state.budget.assumptions;

  trace.push(
    {
      round: 0,
      agent: 'workhorse',
      kind: 'draft',
      deliverable: 'schedule',
      text: `Drafted ${plural(state.schedule.blocks.length, 'block')} from the ${ctx.label.toLowerCase()} template.`,
    },
    {
      round: 0,
      agent: 'workhorse',
      kind: 'draft',
      deliverable: 'budget',
      text: `Split ${formatMoney(input.budget, input.currency)} using ${masterPlan.strategy.avoidSpendInflation ? 'surplus-preserving caps' : 'the template weights'}.`,
    },
    {
      round: 0,
      agent: 'workhorse',
      kind: 'draft',
      deliverable: 'checklist',
      text: `Drafted ${plural(state.checklist.length, 'task')}${extras.length ? ` (${extras.length} suggested by Gemini)` : ''} counting back from ${input.date}.`,
    },
  );
  if (state.resources.length > 0) {
    trace.push({
      round: 0,
      agent: 'workhorse',
      kind: 'draft',
      deliverable: 'resources',
      text: `Sized ${plural(state.resources.length, 'resource plan')} from event notes.`,
    });
  }

  const waived = new Map();
  const corrections = [];
  let llmNotes = [];
  let pendingLlmIssues = [];
  let llmAudited = false;
  let review;
  let lastDetReview = null;
  let revisedSinceAudit = false;
  let rounds = 1;
  let version = 0;

  for (let round = 1; round <= RULES.maxRounds; round += 1) {
    rounds = round;
    const detReview = audit(state, { input, ctx, masterPlan, waived });
    lastDetReview = detReview;
    revisedSinceAudit = false;

    if (!llmAudited) {
      llmAudited = true;
      if (runAdvisor.audit) {
        const llmAudit = await runAdvisor.audit(input, ctx, state, detReview.issues);
        pendingLlmIssues = llmAudit?.issues ?? [];
        llmNotes = llmAudit?.notes ?? [];
      } else {
        llmNotes = await runAdvisor.observations(input, ctx, state, detReview.issues);
      }
    }

    review = mergeIssues(detReview, pendingLlmIssues);
    trace.push({
      round,
      agent: 'devil',
      kind: 'review',
      text: review.blockers.length
        ? `Rejected: ${plural(review.blockers.length, 'blocking issue')}. ${review.passed}/${review.total} checks pass.`
        : `No blocking issues. ${review.passed}/${review.total} checks pass.`,
      issues: review.issues.map(({ id, code, severity, deliverable, affectedItem, message, recommendedFix, accepted }) => ({
        id,
        code,
        severity,
        deliverable,
        affectedItem,
        message,
        recommendedFix,
        accepted: Boolean(accepted),
      })),
      passed: review.passed,
      total: review.total,
    });
    if (review.blockers.length === 0 || round === RULES.maxRounds) break;

    const assignments = replan(review.blockers);
    trace.push({
      round,
      agent: 'mastermind',
      kind: 'reassign',
      text: `Sending ${plural(assignments.length, 'job')} back to the Workhorse.`,
      items: assignments.map((a) => `${a.deliverable}: ${a.issues.map((i) => i.code).join(', ')}`),
    });

    const mitigatedLlmIds = new Set();
    const unresolvedLlmMsgs = new Map();
    for (const job of assignments) {
      const result = revise(job.deliverable, state[job.deliverable], job.issues, input, ctx, masterPlan);
      state[job.deliverable] = result.artifact;
      for (const u of result.unresolved) {
        waived.set(u.code, u.message);
        if (u.code === 'DEVIL_AGENT_BLOCKER') unresolvedLlmMsgs.set(u.affectedItem ?? '', u.message);
      }
      for (const a of result.addressedIssues ?? []) {
        if (a.code === 'DEVIL_AGENT_BLOCKER' && a.id) mitigatedLlmIds.add(a.id);
      }
      corrections.push({
        round,
        deliverable: job.deliverable,
        changes: result.changes,
        addressedIssues: result.addressedIssues ?? [],
        unresolved: result.unresolved,
      });
      trace.push({
        round,
        agent: 'workhorse',
        kind: 'revise',
        deliverable: job.deliverable,
        text: result.changes.length ? `Revised the ${job.deliverable}.` : `Reviewed the ${job.deliverable}; nothing more could be changed.`,
        changes: [...result.changes, ...result.unresolved.map((u) => `Could not fix: ${u.message}`)],
      });
    }
    // Keep only LLM issues that remain unmitigated (as accepted_risk if unfixable) or advisory risks; drop only verified mitigated blockers.
    const matchedOpenIds = new Set(review.issues.filter((i) => i.code === 'DEVIL_AGENT_BLOCKER' && mitigatedLlmIds.has(i.id)).map((i) => `${i.affectedSection}:${(i.affectedItem ?? '').toLowerCase()}`));
    pendingLlmIssues = pendingLlmIssues.flatMap((iss) => {
      if (iss.severity !== 'blocker') return [iss];
      const key = `${iss.affectedSection}:${(iss.affectedItem ?? '').toLowerCase()}`;
      if (matchedOpenIds.has(key)) return [];
      const fallbackMsg = unresolvedLlmMsgs.get(iss.affectedItem ?? '') || iss.reason || iss.message;
      return [{ ...iss, code: iss.code ?? 'DEVIL_AGENT_BLOCKER', severity: 'risk', accepted: true, status: 'accepted_risk', message: fallbackMsg, reason: fallbackMsg }];
    });
    state.resources = buildResources(input, ctx, state, extraResources);
    revisedSinceAudit = true;
    version = round;
  }

  // Final independent verification after all Workhorse corrections.
  const finalDet = verifyPlan(state, { input, ctx, masterPlan, waived }, revisedSinceAudit ? null : lastDetReview);
  const finalMerged = mergeIssues(
    { issues: finalDet.issues, blockers: finalDet.blockers, risks: finalDet.risks, passed: finalDet.checksPassed, total: finalDet.checksTotal },
    pendingLlmIssues,
  );
  const verification = {
    status: !finalDet.schemaValid || finalMerged.blockers.length > 0 ? 'not_verified' : finalMerged.risks.length > 0 ? 'verified_with_warnings' : 'verified',
    legacyStatus: !finalDet.schemaValid || finalMerged.blockers.length > 0 ? 'unresolved' : finalMerged.risks.length > 0 ? 'approved_with_risks' : 'approved',
    schemaValid: finalDet.schemaValid,
    schemaErrors: finalDet.schemaErrors,
    checksPassed: finalMerged.passed,
    checksTotal: finalMerged.total,
    blockersRemaining: finalMerged.blockers.length,
    acceptedRisksCount: finalMerged.risks.filter((r) => r.accepted).length,
    warningsCount: finalMerged.risks.length,
    verifiedAtRound: rounds,
  };

  // Run Event Resilience Lab against the verified baseline plan (never mutates baseline state).
  const resilience = await runResilienceLab({ input, ctx, masterPlan, state, verification, advisor: runAdvisor });

  if (llmNotes.length) {
    trace.push({ round: rounds, agent: 'devil', kind: 'observation', text: 'Gemini-assisted field notes (advisory).', notes: llmNotes, ai: true });
  }

  const status = verification.legacyStatus;
  const verdictText = {
    approved: `Approved after ${plural(rounds, 'round')}. Every check passes.`,
    approved_with_risks: `Approved after ${plural(rounds, 'round')} with ${plural(finalMerged.risks.length, 'risk')} for a human to own.`,
    unresolved: `Stopped after ${plural(rounds, 'round')}. ${plural(finalMerged.blockers.length, 'blocker')} remain.`,
  }[status];
  trace.push({ round: rounds, agent: 'devil', kind: 'verdict', text: verdictText, status });

  const risks = finalMerged.risks.map(({ id, code, deliverable, affectedItem, message, recommendedFix, accepted }) => ({
    id,
    code,
    deliverable,
    affectedItem,
    message,
    recommendedFix,
    accepted: Boolean(accepted),
  }));

  return {
    input,
    context: {
      label: ctx.label,
      daysUntil: ctx.daysUntil,
      leadDays: ctx.leadDays,
      timelineTight: ctx.timelineTight,
      tier: ctx.tier,
      perHead: Math.round(ctx.perHead),
    },
    mastermind: {
      strategy: masterPlan.strategy,
      priorities: masterPlan.priorities,
      dependencies: masterPlan.dependencies,
      constraints: masterPlan.constraints,
      watchouts: masterPlan.watchouts,
      assumptions: masterPlan.assumptions,
    },
    schedule: state.schedule,
    budget: state.budget,
    resources: state.resources,
    checklist: state.checklist,
    assumptions,
    risks,
    issues: finalMerged.issues,
    corrections,
    verification,
    resilience,
    observations: llmNotes,
    verdict: {
      status,
      verificationStatus: verification.status,
      rounds,
      checksPassed: verification.checksPassed,
      checksTotal: verification.checksTotal,
      text: verdictText,
    },
    sharedState: {
      version,
      rounds,
      requirements: ctx.requirements,
      acceptedRisksCount: verification.acceptedRisksCount,
      unresolvedBlockersCount: finalMerged.blockers.length,
      verificationStatus: verification.status,
    },
    trace,
    meta: { engine: runAdvisor.enabled ? 'rules+gemini' : 'rules', ms: Math.round(clock() - started) },
  };
}
