/**
 * Advisor: the optional Gemini layer. Each agent can ask for AI input; every answer is schema-checked and
 * sanitised, and any failure returns an empty result so the deterministic engine carries on unchanged.
 * Enumerated / numeric brief fields plus sanitised `userNotes` are sent strictly as JSON data.
 */
import { readFileSync } from 'node:fs';
import { CATEGORIES } from '../domain/config.js';

const promptDir = new URL('../../prompts/', import.meta.url);
const loadPrompt = (name) => readFileSync(new URL(name, promptDir), 'utf8');
const PROMPTS = {
  mastermind: loadPrompt('mastermind.md'),
  workhorse: loadPrompt('workhorse.md'),
  devil: loadPrompt('devils-advocate.md'),
  resilience: loadPrompt('resilience.md'),
};
const SECTIONS = new Set(['schedule', 'budget', 'resources', 'checklist']);

/** Strip control chars and angle brackets, collapse whitespace, cap length. */
export function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f<>`]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

const cleanList = (list, max, count) => (Array.isArray(list) ? list.map((s) => cleanText(s, max)).filter(Boolean).slice(0, count) : []);

export function sanitizeTasks(list, maxDaysBefore) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, 4)) {
    const title = cleanText(raw?.title, 90);
    const daysBefore = Number.isInteger(raw?.daysBefore) ? raw.daysBefore : NaN;
    if (!title || !Object.hasOwn(CATEGORIES, raw?.category) || !(daysBefore >= 1 && daysBefore <= Math.max(1, maxDaysBefore))) continue;
    out.push({ title, category: raw.category, daysBefore, critical: raw.critical === true });
  }
  return out;
}

export function sanitizeResources(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, 2)) {
    const title = cleanText(raw?.title, 70);
    const summary = cleanText(raw?.summary, 140);
    const notes = cleanList(raw?.notes, 140, 3);
    if (!title || (!summary && notes.length === 0)) continue;
    out.push({
      id: `ai-${out.length + 1}`,
      kind: 'ai',
      title,
      summary,
      metrics: [],
      notes,
    });
  }
  return out;
}

export function sanitizeIssues(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, 3)) {
    const affectedSection = typeof raw?.affectedSection === 'string' && SECTIONS.has(raw.affectedSection) ? raw.affectedSection : null;
    const affectedItem = cleanText(raw?.affectedItem, 70);
    const reason = cleanText(raw?.reason, 160);
    const recommendedFix = cleanText(raw?.recommendedFix, 120);
    if (!affectedSection || !affectedItem || !reason) continue;
    // Only checklist/resources items support autonomous LLM blocker mitigation; schedule/budget stay risk-only so deterministic math cannot be overridden.
    const rawSeverity = raw?.severity === 'blocker' ? 'blocker' : 'risk';
    const severity = rawSeverity === 'blocker' && (affectedSection === 'checklist' || affectedSection === 'resources') ? 'blocker' : 'risk';
    const deliverable = affectedSection === 'resources' ? 'checklist' : affectedSection;
    out.push({
      source: 'devil-agent',
      code: severity === 'blocker' ? 'DEVIL_AGENT_BLOCKER' : 'DEVIL_AGENT_RISK',
      severity,
      deliverable,
      affectedSection,
      affectedItem,
      message: reason,
      reason,
      recommendedFix,
      status: 'open',
    });
  }
  return out;
}

export function sanitizeResilienceNotes(list, validIds) {
  if (!Array.isArray(list)) return [];
  const allowed = validIds instanceof Set ? validIds : null;
  const out = [];
  for (const raw of list.slice(0, 5)) {
    const scenarioId = cleanText(raw?.scenarioId, 40);
    if (!scenarioId || (allowed && !allowed.has(scenarioId))) continue;
    const riskNote = cleanText(raw?.riskNote, 150);
    const recoveryOption = cleanText(raw?.recoveryOption, 150);
    if (!riskNote && !recoveryOption) continue;
    out.push({ scenarioId, riskNote, recoveryOption });
  }
  return out;
}

const briefOf = (input, ctx) => ({
  eventType: ctx.label,
  guests: input.guests,
  date: input.date,
  daysUntil: ctx.daysUntil,
  currency: input.currency,
  budgetPerHead: Math.round(ctx.perHead),
  spendTier: ctx.tier,
  userNotes: cleanText(input.notes ?? '', 500),
});

export function createAdvisor(llm) {
  if (!llm?.enabled) {
    const noop = {
      enabled: false,
      brief: async () => ({ strategy: '', priorities: [], watchouts: [], dependencies: [] }),
      extras: async () => [],
      resources: async () => [],
      assumptions: async () => [],
      observations: async () => [],
      audit: async () => ({ issues: [], notes: [] }),
      resilience: async () => [],
    };
    noop.forRun = () => noop;
    return noop;
  }

  function buildSession(budgetMs = 0) {
    const workhorseCache = new WeakMap();
    const devilCache = new WeakMap();
    const briefCache = new WeakMap();
    const deadline = budgetMs > 0 ? Date.now() + budgetMs : 0;
    let tripped = false;

    const getBrief = (input, ctx) => {
      if (input && typeof input === 'object') {
        if (!briefCache.has(input)) briefCache.set(input, briefOf(input, ctx));
        return briefCache.get(input);
      }
      return briefOf(input, ctx);
    };

    const callModel = async (prompt, payload, maxOutputTokens) => {
      if (tripped) return null;
      const options = { maxOutputTokens };
      if (deadline > 0) {
        const remaining = deadline - Date.now();
        if (remaining < 150) {
          tripped = true;
          return null;
        }
        options.timeoutMs = remaining;
      }
      try {
        const res = await llm.generateJSON(prompt, payload, options);
        if (res == null) {
          if (budgetMs > 0) tripped = true;
          return null;
        }
        return res;
      } catch {
        if (budgetMs > 0) tripped = true;
        return null;
      }
    };

    const getWorkhorse = (input, ctx, strategy = '') => {
      if (input && typeof input === 'object') {
        if (!workhorseCache.has(input)) {
          const payload = { ...getBrief(input, ctx), strategy: cleanText(strategy, 160) };
          workhorseCache.set(input, callModel(PROMPTS.workhorse, payload, 650));
        }
        return workhorseCache.get(input);
      }
      return callModel(PROMPTS.workhorse, { ...getBrief(input, ctx), strategy: cleanText(strategy, 160) }, 650);
    };

    const buildDevilPayload = (input, ctx, state, deterministicIssues) => ({
      ...getBrief(input, ctx),
      startTime: state.schedule.blocks.find((b) => b.key === 'checkin')?.time,
      scheduleTitles: state.schedule.blocks.map((b) => `${b.time} ${b.title}`),
      budgetPct: Object.fromEntries(state.budget.lines.map((l) => [l.key, l.pct])),
      deterministicIssues: deterministicIssues.slice(0, 8).map((i) => `${i.code}: ${cleanText(i.message ?? i.reason, 100)}`),
    });

    const getDevil = (input, ctx, state, deterministicIssues = []) => {
      if (input && typeof input === 'object') {
        if (!devilCache.has(input)) {
          devilCache.set(input, callModel(PROMPTS.devil, buildDevilPayload(input, ctx, state, deterministicIssues), 650));
        }
        return devilCache.get(input);
      }
      return callModel(PROMPTS.devil, buildDevilPayload(input, ctx, state, deterministicIssues), 650);
    };

    return {
      enabled: true,
      async brief(input, ctx) {
        const r = await callModel(PROMPTS.mastermind, getBrief(input, ctx), 450);
        return {
          strategy: cleanText(r?.strategy, 160),
          priorities: cleanList(r?.priorities, 140, 3),
          watchouts: cleanList(r?.watchouts, 140, 2),
          dependencies: cleanList(r?.dependencies, 140, 2),
        };
      },
      async extras(input, ctx, masterPlan = null) {
        const r = await getWorkhorse(input, ctx, masterPlan?.strategy?.rationale ?? '');
        return sanitizeTasks(r?.tasks, ctx.daysUntil);
      },
      async resources(input, ctx, masterPlan = null) {
        const r = await getWorkhorse(input, ctx, masterPlan?.strategy?.rationale ?? '');
        return sanitizeResources(r?.resources);
      },
      async assumptions(input, ctx, masterPlan = null) {
        const r = await getWorkhorse(input, ctx, masterPlan?.strategy?.rationale ?? '');
        return cleanList(r?.assumptions, 140, 2);
      },
      async audit(input, ctx, state, deterministicIssues = []) {
        const r = await getDevil(input, ctx, state, deterministicIssues);
        return {
          issues: sanitizeIssues(r?.issues),
          notes: cleanList(r?.notes, 160, 3),
        };
      },
      async observations(input, ctx, state, deterministicIssues = []) {
        const r = await getDevil(input, ctx, state, deterministicIssues);
        return cleanList(r?.notes, 160, 3);
      },
      async resilience(input, ctx, _state, scenarios = []) {
        if (!scenarios.length) return [];
        const validIds = new Set(scenarios.map((s) => s.id));
        const base = getBrief(input, ctx);
        const r = await callModel(PROMPTS.resilience, {
          eventType: base.eventType,
          guests: base.guests,
          date: base.date,
          currency: base.currency,
          userNotes: base.userNotes,
          scenarios: scenarios.map((s) => ({ id: s.id, title: s.title, feasible: s.feasible, affectedItems: s.affectedItems })),
        }, 450);
        return sanitizeResilienceNotes(r?.suggestions, validIds);
      },
    };
  }

  const root = buildSession(0);
  root.forRun = (budgetMs = 12000) => buildSession(budgetMs);
  return root;
}
