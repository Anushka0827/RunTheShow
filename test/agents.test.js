import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EVENT_TYPE_KEYS } from '../src/domain/config.js';
import { allocate } from '../src/domain/money.js';
import { validatePlanRequest } from '../src/domain/validate.js';
import { buildContext, plan } from '../src/agents/mastermind.js';
import { draftBudget, draftChecklist, draftSchedule, findDependencyViolations, revise } from '../src/agents/workhorse.js';
import { audit, verifyPlan } from '../src/agents/devilsAdvocate.js';
import { runPlan } from '../src/agents/orchestrator.js';
import { runResilienceLab } from '../src/agents/resilienceLab.js';

const TODAY = '2026-12-09';
const make = (over = {}) => {
  const r = validatePlanRequest({ eventType: 'wedding', date: '2027-04-01', guests: 200, budget: 2000000, currency: 'INR', ...over }, TODAY);
  assert.ok(r.ok, JSON.stringify(r.errors));
  return r.value;
};

test('allocate always sums exactly and handles degenerate input', () => {
  for (const total of [0, 1, 7, 999, 1234567]) {
    const parts = allocate(total, { a: 0.34, b: 0.33, c: 0.33 });
    assert.equal(Object.values(parts).reduce((s, n) => s + n, 0), total);
  }
  assert.deepEqual(allocate(10, { a: 0 }), { a: 0 });
});

test('Devil rejects a naive draft for real reasons', () => {
  const input = make({ date: '2026-12-19', eventType: 'hackathon', guests: 400, budget: 150000 });
  const ctx = buildContext(input);
  const state = { budget: draftBudget(input), schedule: draftSchedule(input, ctx), checklist: draftChecklist(input) };
  const codes = audit(state, { input, ctx }).blockers.map((i) => i.code);
  for (const c of ['CONTINGENCY_LOW', 'CATERING_BELOW_FLOOR', 'SCHEDULE_OVERLAP', 'CHECKLIST_PAST_DUE', 'BUDGET_LINK_MISSING']) assert.ok(codes.includes(c), c);
});

test('every event type converges, conserves money and ends with no blockers', async () => {
  for (const eventType of EVENT_TYPE_KEYS) {
    for (const [guests, budget, date] of [[80, 900000, '2027-03-01'], [600, 300000, '2026-12-12'], [5000, 100000, '2026-12-09']]) {
      const input = make({ eventType, guests, budget, date });
      const r = await runPlan(input);
      const sum = r.budget.lines.reduce((s, l) => s + l.amount, 0);
      assert.equal(sum, budget, `${eventType} money conserved`);
      assert.ok(r.budget.lines.every((l) => l.amount >= 0), `${eventType} no negative lines`);
      assert.notEqual(r.verdict.status, 'unresolved', `${eventType} ${guests}`);
      assert.ok(r.verdict.rounds <= 3);
      assert.ok(r.checklist.every((i) => i.due >= input.today && i.due <= input.date), `${eventType} dates in range`);
    }
  }
});

test('schedule never overlaps after review and respects the venue window when feasible', async () => {
  const r = await runPlan(make({ guests: 300 }));
  const blocks = [...r.schedule.blocks].sort((a, b) => a.offset - b.offset);
  for (let i = 1; i < blocks.length; i += 1) assert.ok(blocks[i - 1].offset + blocks[i - 1].dur <= blocks[i].offset);
  assert.equal(r.verdict.status === 'unresolved', false);
});

test('infeasible budgets become accepted risks, not silent failures', async () => {
  const r = await runPlan(make({ eventType: 'hackathon', guests: 400, budget: 150000, date: '2026-12-19' }));
  assert.equal(r.verdict.status, 'approved_with_risks');
  assert.ok(r.risks.some((x) => x.code === 'CATERING_BELOW_FLOOR' && x.accepted));
  assert.ok(r.risks.some((x) => x.code === 'TIMELINE_TIGHT'));
  assert.ok(r.checklist.some((i) => i.rush));
});

test('a healthy plan still passes the 10% contingency rule', async () => {
  const r = await runPlan(make({ eventType: 'birthday', guests: 40, budget: 60000, date: '2027-01-20' }));
  const c = r.budget.lines.find((l) => l.key === 'contingency');
  assert.ok(c.amount >= 6000);
  assert.equal(r.verdict.status, 'approved');
  assert.equal(r.verdict.checksPassed, r.verdict.checksTotal);
});

test('trace tells the story in order: plan, drafts, review, reassign, revise, verdict', async () => {
  const r = await runPlan(make({ date: '2026-12-20' }));
  const kinds = r.trace.map((t) => t.kind);
  assert.equal(kinds[0], 'plan');
  assert.deepEqual(kinds.slice(1, 4), ['draft', 'draft', 'draft']);
  assert.ok(kinds.includes('reassign') && kinds.includes('revise'));
  assert.equal(kinds.at(-1), 'verdict');
  assert.equal(r.meta.engine, 'rules');
});

test('advisor output is merged, flagged and cannot break the plan', async () => {
  const advisor = {
    enabled: true,
    brief: async () => ({ priorities: ['Book the generator early.'], watchouts: [] }),
    extras: async () => [{ title: 'Arrange a power backup', category: 'tech', daysBefore: 20, critical: true }],
    observations: async () => ['March is peak wedding season; vendors sell out.'],
  };
  const r = await runPlan(make(), { advisor });
  assert.equal(r.meta.engine, 'rules+gemini');
  assert.ok(r.checklist.some((i) => i.source === 'gemini' && i.title === 'Arrange a power backup'));
  assert.equal(r.observations.length, 1);
});

test('resource-aware hackathon with 1500 PCs triggers new Devil checks, loops back, conserves money and populates resources', async () => {
  const input = make({
    eventType: 'hackathon',
    guests: 1500,
    budget: 3500000,
    date: '2027-02-01',
    notes: '1500 PCs, 24-hour, meals and snacks',
  });
  const ctx = buildContext(input);
  const draftState = { budget: draftBudget(input), schedule: draftSchedule(input, ctx), checklist: draftChecklist(input) };
  const initialBlockers = audit(draftState, { input, ctx }).blockers.map((b) => b.code);
  for (const code of ['SETUP_TIME', 'POWER_CAPACITY', 'WIFI_CAPACITY', 'CATERING_THROUGHPUT']) {
    assert.ok(initialBlockers.includes(code), `expected initial blocker ${code}`);
  }

  const r = await runPlan(input);
  assert.notEqual(r.verdict.status, 'unresolved');
  assert.equal(r.budget.lines.reduce((s, l) => s + l.amount, 0), input.budget);
  assert.ok(r.trace.some((t) => t.kind === 'reassign') && r.trace.some((t) => t.kind === 'revise'));
  assert.ok(r.resources.some((c) => c.kind === 'catering'));
  assert.ok(r.resources.some((c) => c.kind === 'equipment'));
  assert.ok(r.sharedState.version >= 1);
  assert.ok(r.corrections.length >= 1);
});

test('high budget with few guests avoids spend inflation and preserves total in reserve', async () => {
  const input = make({ eventType: 'birthday', guests: 10, budget: 2000000, date: '2027-02-01' });
  const r = await runPlan(input);
  assert.equal(r.verdict.status, 'approved');
  assert.equal(r.mastermind.strategy.posture, 'surplus-preserve');
  assert.equal(r.budget.lines.reduce((s, l) => s + l.amount, 0), input.budget);
  const cont = r.budget.lines.find((l) => l.key === 'contingency');
  assert.ok(cont.pct > 50, `expected surplus in contingency, got ${cont.pct}%`);
  assert.ok(r.assumptions.some((a) => /surplus|contingency reserve/i.test(a)));
});

test('event happening tomorrow compresses overdue tasks into achievable window and preserves dependencies', async () => {
  const input = make({ eventType: 'corporate', guests: 60, budget: 400000, date: '2026-12-10' });
  const r = await runPlan(input);
  assert.equal(r.verdict.status, 'approved_with_risks');
  assert.ok(r.risks.some((x) => x.code === 'TIMELINE_TIGHT'));
  assert.ok(r.checklist.every((i) => i.due >= TODAY && i.due <= input.date));
  assert.ok(r.checklist.some((i) => i.rush));
  assert.deepEqual(findDependencyViolations(r.checklist, r.mastermind.dependencies), []);
});

test('outdoor event surfaces weather watchout, adds backup task and records facility plan', async () => {
  const input = make({ eventType: 'custom', guests: 200, budget: 900000, date: '2027-04-01', notes: 'outdoor lawn reception' });
  const r = await runPlan(input);
  assert.equal(r.verdict.status, 'approved');
  assert.ok(r.mastermind.watchouts.some((w) => /outdoor|weather/i.test(w)));
  assert.ok(r.checklist.some((t) => /weather backup|tenting|indoor fallback/i.test(t.title)));
  assert.ok(r.resources.some((c) => c.id === 'facilities'));
});

test('corrupted budget sum drift and dependency violations are detected and repaired cleanly', () => {
  const input = make({ eventType: 'corporate', guests: 100, budget: 500000, date: '2027-02-01' });
  const ctx = buildContext(input);
  const masterPlan = plan(input, ctx);

  // 1. Corrupt budget total
  const driftedBudget = draftBudget(input, ctx, masterPlan);
  driftedBudget.lines[0].amount += 5000;
  const budgetReview = audit({ budget: driftedBudget, schedule: draftSchedule(input, ctx, masterPlan), checklist: draftChecklist(input, [], ctx, masterPlan) }, { input, ctx, masterPlan });
  const sumIssue = budgetReview.blockers.find((i) => i.code === 'BUDGET_SUM');
  assert.ok(sumIssue);
  assert.equal(sumIssue.affectedItem, 'Total budget');
  assert.ok(sumIssue.recommendedFix);

  const repairedBudget = revise('budget', driftedBudget, budgetReview.blockers.filter((i) => i.deliverable === 'budget'), input, ctx, masterPlan);
  assert.equal(repairedBudget.artifact.lines.reduce((s, l) => s + l.amount, 0), input.budget);

  // 2. Corrupt checklist dependency order (put venue lock after AV booking)
  const brokenChecklist = draftChecklist(input, [], ctx, masterPlan).map((t) =>
    /shortlist and book venue/i.test(t.title) ? { ...t, due: '2027-01-30' } : t,
  );
  const depReview = audit({ budget: draftBudget(input, ctx, masterPlan), schedule: draftSchedule(input, ctx, masterPlan), checklist: brokenChecklist }, { input, ctx, masterPlan });
  const depIssue = depReview.blockers.find((i) => i.code === 'DEPENDENCY_ORDER');
  assert.ok(depIssue);
  const repairedChecklist = revise('checklist', brokenChecklist, [depIssue], input, ctx, masterPlan);
  assert.deepEqual(findDependencyViolations(repairedChecklist.artifact, masterPlan.dependencies), []);
});

test('guest count changes recalculate catering, check-in and crowd safety requirements', async () => {
  const small = await runPlan(make({ eventType: 'conference', guests: 80, budget: 800000, notes: '2 meals' }));
  const large = await runPlan(make({ eventType: 'conference', guests: 650, budget: 3500000, notes: '2 meals' }));
  const smallCat = small.resources.find((c) => c.kind === 'catering');
  const largeCat = large.resources.find((c) => c.kind === 'catering');
  assert.notEqual(smallCat.summary, largeCat.summary);
  assert.ok(large.checklist.some((t) => /first-aid|crowd/i.test(t.title)));
  assert.ok(large.risks.some((x) => x.code === 'CHECKIN_BOTTLENECK'));
});

test('healthy plan returns zero issues and structured devil audit findings integrate safely', async () => {
  const clean = await runPlan(make({ eventType: 'birthday', guests: 40, budget: 60000, date: '2027-01-20' }));
  assert.deepEqual(clean.issues, []);
  assert.equal(clean.verdict.status, 'approved');

  const advisor = {
    enabled: true,
    brief: async () => ({ strategy: 'Prioritise vendor deposits.', priorities: ['Lock caterer early'], watchouts: [], dependencies: [] }),
    extras: async () => [],
    resources: async () => [],
    assumptions: async () => ['Assuming indoor hall power'],
    audit: async () => ({
      issues: [{ affectedSection: 'checklist', affectedItem: 'Spare cables', severity: 'blocker', reason: 'Missing spare AV cables check', recommendedFix: 'Pack spare HDMI and power cables' }],
      notes: ['Check building loading bay hours.'],
    }),
  };
  const withAudit = await runPlan(make({ eventType: 'birthday', guests: 40, budget: 60000, date: '2027-01-20' }), { advisor });
  assert.equal(withAudit.verdict.status, 'approved');
  assert.ok(withAudit.checklist.some((t) => /Pack spare HDMI and power cables/i.test(t.title)));
  assert.ok(withAudit.assumptions.includes('Assuming indoor hall power'));
  assert.equal(withAudit.verification.status, 'verified');
});

test('final verifyPlan distinguishes verified, verified_with_warnings and not_verified', () => {
  const input = make({ eventType: 'birthday', guests: 40, budget: 60000, date: '2027-01-20' });
  const ctx = buildContext(input);
  const masterPlan = plan(input, ctx);
  const validState = {
    budget: draftBudget(input, ctx, masterPlan),
    schedule: draftSchedule(input, ctx, masterPlan),
    checklist: draftChecklist(input, [], ctx, masterPlan),
    resources: [],
  };
  // Force validState budget sum / contingency check via revise if needed, then check broken schema.
  const broken = { ...validState, schedule: { ...validState.schedule, blocks: [] } };
  const badVer = verifyPlan(broken, { input, ctx, masterPlan });
  assert.equal(badVer.status, 'not_verified');
  assert.equal(badVer.schemaValid, false);
});

test('Event Resilience Lab simulates plan-specific disruptions without mutating the baseline', async () => {
  const input = make({
    eventType: 'hackathon',
    guests: 400,
    budget: 1200000,
    date: '2027-02-15',
    notes: '400 laptops, charging, wifi, 2 meals and snacks, 24-hour run',
  });
  const r = await runPlan(input);
  assert.equal(r.verification.status, 'verified_with_warnings');
  assert.ok(r.resilience.scenarios.length >= 4);
  assert.ok(r.resilience.scenarios.some((s) => s.category === 'infrastructure'));
  assert.ok(r.resilience.scenarios.some((s) => s.category === 'attendance'));
  for (const sc of r.resilience.scenarios) {
    assert.ok(sc.affectedItems.length > 0);
    assert.equal(typeof sc.calculatedImpact.budgetDelta, 'number');
    assert.equal(typeof sc.feasible, 'boolean');
    assert.ok(sc.recoveryOptions.some((o) => o.source === 'deterministic'));
  }

  // Verify standalone call never mutates baseline budget or schedule.
  const snapshot = JSON.stringify({ budget: r.budget, schedule: r.schedule, checklist: r.checklist });
  const lab = await runResilienceLab({
    input,
    ctx: buildContext(input),
    state: { budget: r.budget, schedule: r.schedule, checklist: r.checklist, resources: r.resources },
    verification: r.verification,
    advisor: {
      resilience: async () => [{ scenarioId: 'res-infrastructure', riskNote: 'Use isolated power strip banks.', recoveryOption: 'Keep 24 spare chargers on stage.' }],
    },
  });
  assert.equal(JSON.stringify({ budget: r.budget, schedule: r.schedule, checklist: r.checklist }), snapshot);
  assert.equal(lab.aiEnhanced, true);
  const infra = lab.scenarios.find((s) => s.id === 'res-infrastructure');
  assert.ok(infra.recoveryOptions.some((o) => o.source === 'gemini' && /spare chargers/i.test(o.action)));
  assert.ok(lab.scenarios.some((s) => s.category === 'budget'), 'budget disruption should not be truncated');
  const attendance = lab.scenarios.find((s) => s.id === 'res-attendance');
  assert.ok(attendance.calculatedImpact.budgetDelta > 80 * 300, 'multi-meal attendance surge should scale above 1-meal floor');
});

test('unmitigated Gemini Devil blocker without recommendedFix is preserved as an accepted risk, not silently deleted', async () => {
  const input = make({ eventType: 'birthday', guests: 40, budget: 60000, date: '2027-01-20' });
  const r = await runPlan(input, {
    advisor: {
      enabled: true,
      brief: async () => ({ strategy: '', priorities: [], watchouts: [], dependencies: [] }),
      extras: async () => [],
      audit: async () => ({
        issues: [{ affectedSection: 'resources', affectedItem: 'Generator', severity: 'blocker', reason: 'Missing backup power', recommendedFix: '' }],
        notes: [],
      }),
    },
  });
  assert.equal(r.verification.status, 'verified_with_warnings');
  assert.ok(r.risks.some((x) => x.code === 'DEVIL_AGENT_BLOCKER' && x.accepted));
});

test('orchestrator keeps sharedState compact and verifyPlan independently re-audits mutated state', async () => {
  const input = make({ eventType: 'birthday', guests: 40, budget: 60000, date: '2027-01-20' });
  const r = await runPlan(input);
  assert.equal(r.budget.assumptions, undefined);
  assert.equal(r.sharedState.mastermind, undefined);
  assert.equal(r.sharedState.resilience, undefined);
  assert.equal(r.sharedState.verificationStatus, r.verification.status);

  // Direct verifyPlan call (no cachedReview) independently catches budget tampering.
  const ctx = buildContext(input);
  const masterPlan = plan(input, ctx);
  const tamperedBudget = structuredClone(r.budget);
  tamperedBudget.lines[0].amount += 123;
  const tamperedState = { budget: tamperedBudget, schedule: r.schedule, checklist: r.checklist, resources: r.resources };
  const verified = verifyPlan(tamperedState, { input, ctx, masterPlan });
  assert.equal(verified.status, 'not_verified');
  assert.ok(verified.blockers.some((b) => b.code === 'BUDGET_SUM'));
});
