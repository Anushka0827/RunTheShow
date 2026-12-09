/**
 * Deterministic requirement extraction from free-text event descriptions.
 * Pure, tested, no I/O. Supports English and common Hinglish terms.
 */
import { fromINR } from './money.js';

export const MAX_NOTES_LENGTH = 500;
export const MAX_COUNT = 100_000;

/** Strip control chars and angle brackets, collapse whitespace, cap length. */
export function sanitizeNotes(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f<>]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, MAX_NOTES_LENGTH);
}

const capCount = (n) => {
  const num = Number(n);
  if (!Number.isFinite(num) || num <= 0) return 0;
  return Math.min(MAX_COUNT, Math.floor(num));
};

const EQUIPMENT_ALIASES = {
  pc: 'pc',
  pcs: 'pc',
  computer: 'pc',
  computers: 'pc',
  system: 'pc',
  systems: 'pc',
  setup: 'pc',
  setups: 'pc',
  laptop: 'laptop',
  laptops: 'laptop',
  monitor: 'monitor',
  monitors: 'monitor',
  screen: 'monitor',
  screens: 'monitor',
  chair: 'chair',
  chairs: 'chair',
  table: 'table',
  tables: 'table',
  stall: 'stall',
  stalls: 'stall',
};

const EQUIPMENT_LABELS = {
  pc: 'PC / workstation',
  laptop: 'Laptop',
  monitor: 'Monitor / screen',
  chair: 'Chair',
  table: 'Table',
  stall: 'Stall / booth',
};

const MEAL_MATCHERS = [
  'breakfast',
  'lunch',
  'dinner',
  'brunch',
  'supper',
  'khana',
  'bhojan',
  'dawat',
].map((kw) => [kw, new RegExp(`\\b${kw}\\b`, 'i')]);

const SNACK_MATCHERS = [
  'midnight snacks',
  'midnight snack',
  'snacks',
  'snack',
  'tea',
  'coffee',
  'chai',
  'nashta',
  'refreshments',
  'refreshment',
  'paani',
].map((kw) => [kw, new RegExp(`\\b${kw}\\b`, 'i')]);

const DIET_PATTERNS = [
  ['veg', /(?<!non[-\s])\b(?:veg|vegetarian)\b/i],
  ['non-veg', /\b(?:non-?veg|non\s+veg)\b/i],
  ['jain', /\bjain\b/i],
  ['vegan', /\bvegan\b/i],
  ['halal', /\bhalal\b/i],
];

const NEGATION_PREFIX = /\b(?:no|without|exclude|skip|don'?t\s+need)\s*$/i;

const FLAG_PATTERNS = [
  ['wifi', 'Wi-Fi / internet', /\b(?:wi-?fi|internet|lan|ethernet|network|bandwidth)\b/gi],
  ['power', 'Power & charging', /\b(?:power|charging|electricity|ups|generator|sockets?|extension(?:\s+board)?s?|plugs?|bijli)\b/gi],
  ['parking', 'Parking & traffic', /\b(?:parking|valet|gaadi)\b/gi],
  ['accommodation', 'Accommodation / stay', /\b(?:accommodation|stay|hotel|hostel|lodging|dorm|rooms?|rehna|kamra)\b/gi],
  ['livestream', 'Live stream & recording', /\b(?:live\s*stream(?:ing)?|livestream|streaming|broadcast|recording)\b/gi],
  ['security', 'Security & access control', /\b(?:security|guards?|bouncers?|cctv|access\s+control)\b/gi],
  ['first_aid', 'First-aid & medical', /\b(?:first[-\s]?aid|medical|paramedic|ambulance|doctor|nurse)\b/gi],
  ['outdoor', 'Outdoor / weather backup', /\b(?:outdoor|open[-\s]?air|garden|lawn|terrace|rooftop|beach|courtyard|tent|ground|park)\b/gi],
];

/**
 * Extract structured requirements from untrusted free-text notes.
 * Returns an empty array when nothing matches or input is blank.
 * @param {string} text
 * @param {{guests?: number}} [input]
 * @returns {Array<object>}
 */
export function extractRequirements(text, input = {}) {
  const clean = sanitizeNotes(text);
  if (!clean) return [];

  const requirements = [];
  const guests = capCount(input?.guests) || 1;

  // 1. Duration
  const hourMatches = [];
  let hours = 0;
  let overnight = false;
  for (const m of clean.matchAll(/\b(\d+)\s*-?\s*(?:hours?|hrs?)\b/gi)) {
    const h = capCount(m[1]);
    if (h > 0) hourMatches.push(h);
    hours = Math.max(hours, h);
  }
  for (const m of clean.matchAll(/\b(\d+)\s*h\b/gi)) {
    const h = capCount(m[1]);
    if (h > 0) hourMatches.push(h);
    hours = Math.max(hours, h);
  }
  for (const m of clean.matchAll(/\b(\d+)\s*-?\s*days?\b/gi)) {
    const h = capCount(Number(m[1]) * 24);
    if (h > 0) hourMatches.push(h);
    hours = Math.max(hours, h);
  }
  if (/\b(?:overnight|all[-\s]?night|full[-\s]?night)\b/i.test(clean)) {
    overnight = true;
    hours = Math.max(hours, 14);
  }
  if (hours >= 18) overnight = true;
  const distinctHours = [...new Set(hourMatches)];
  if (hours > 0) {
    requirements.push({ kind: 'duration', hours, overnight, ...(distinctHours.length > 1 ? { conflictingValues: distinctHours } : {}) });
  }

  // 2. Equipment counts
  const equipmentCounts = new Map();
  const addEquip = (rawNoun, count) => {
    const key = EQUIPMENT_ALIASES[rawNoun.toLowerCase()];
    if (!key || count <= 0) return;
    equipmentCounts.set(key, Math.max(equipmentCounts.get(key) ?? 0, count));
  };

  for (const m of clean.matchAll(/\b(\d+)\s*(pcs?|computers?|laptops?|systems?|setups?|monitors?|screens?|chairs?|tables?|stalls?)\b/gi)) {
    addEquip(m[2], capCount(m[1]));
  }
  for (const m of clean.matchAll(/\b(pc|laptop|computer|system|setup)\s+setup\s+for\s+(\d+)\b/gi)) {
    addEquip(m[1], capCount(m[2]));
  }
  for (const m of clean.matchAll(/\b(?:each|every(?:\s+(?:one|participant|guest|attendee|person))?|per\s+(?:person|participant|guest|head|team))\s+(?:needs?|gets?|with|has|requires?)\s+(?:a\s+|an\s+|1\s+)?(pcs?|computers?|laptops?|systems?|setups?|monitors?|screens?|chairs?)\b/gi)) {
    addEquip(m[1], guests);
  }

  for (const [item, count] of equipmentCounts) {
    requirements.push({
      kind: 'equipment',
      item,
      label: EQUIPMENT_LABELS[item],
      count,
      isComputing: item === 'pc' || item === 'laptop' || item === 'monitor',
    });
  }

  // 3. Meals & catering
  let explicitMeals = 0;
  for (const m of clean.matchAll(/\b(\d+)\s*meals?\b/gi)) {
    explicitMeals = Math.max(explicitMeals, capCount(m[1]));
  }
  const matchedMealWords = MEAL_MATCHERS.filter(([, re]) => re.test(clean)).map(([kw]) => kw);
  const matchedSnackWords = SNACK_MATCHERS.filter(([, re]) => re.test(clean)).map(([kw]) => kw);
  const hasPluralMeals = /\bmeals\b/i.test(clean);
  const hasSingularMeal = /\bmeal\b/i.test(clean);
  const diets = DIET_PATTERNS.filter(([, re]) => re.test(clean)).map(([name]) => name);

  if (explicitMeals > 0 || matchedMealWords.length > 0 || matchedSnackWords.length > 0 || hasPluralMeals || hasSingularMeal || diets.length > 0) {
    let meals = explicitMeals;
    if (meals === 0) {
      if (matchedMealWords.length > 0) meals = matchedMealWords.length;
      else if (hasPluralMeals) meals = hours >= 18 ? 3 : 2;
      else if (hasSingularMeal || diets.length > 0) meals = 1;
    }
    requirements.push({
      kind: 'catering',
      meals,
      snacks: matchedSnackWords.length > 0,
      items: [...new Set([...matchedMealWords, ...matchedSnackWords])],
      diets,
    });
  }

  // 4. Facility & logistics flags (ignore explicitly negated phrases like "no wifi" or "without power")
  for (const [flag, label, globalRe] of FLAG_PATTERNS) {
    globalRe.lastIndex = 0;
    let positiveMatch = false;
    for (const m of clean.matchAll(globalRe)) {
      const before = clean.slice(Math.max(0, m.index - 20), m.index);
      if (!NEGATION_PREFIX.test(before)) {
        positiveMatch = true;
        break;
      }
    }
    if (positiveMatch) {
      requirements.push({ kind: 'flag', flag, label });
    }
  }

  return requirements;
}

/**
 * Derive deterministic engineering & catering sizing metrics from extracted requirements.
 * Shared across Mastermind, Workhorse, and Devil's Advocate so rules never drift.
 */
export function summarizeRequirements(requirements, input, tpl) {
  const equipment = requirements.filter((r) => r.kind === 'equipment');
  const pc = equipment.find((e) => e.item === 'pc')?.count ?? 0;
  const laptop = equipment.find((e) => e.item === 'laptop')?.count ?? 0;
  const monitor = equipment.find((e) => e.item === 'monitor')?.count ?? 0;
  const workstationUnits = Math.max(pc, laptop) || monitor;
  const furnitureUnits = equipment.filter((e) => !e.isComputing).reduce((s, e) => s + e.count, 0);

  const flags = requirements.filter((r) => r.kind === 'flag');
  const flagSet = new Set(flags.map((f) => f.flag));
  const duration = requirements.find((r) => r.kind === 'duration') ?? null;
  const cateringReq = requirements.find((r) => r.kind === 'catering') ?? null;

  const wattsPerUnit = pc > 0 ? 180 : laptop > 0 ? 65 : monitor > 0 ? 40 : 0;
  const spareUnits = workstationUnits > 0 ? Math.max(1, Math.ceil(workstationUnits * 0.06)) : 0;
  const totalUnits = workstationUnits + spareUnits;
  const powerKW = workstationUnits > 0 ? Math.round(((workstationUnits * wattsPerUnit) / 1000) * 10) / 10 : 0;
  const accessPoints = workstationUnits > 0
    ? Math.max(1, Math.ceil(workstationUnits / 50))
    : flagSet.has('wifi')
      ? Math.max(1, Math.ceil(input.guests / 50))
      : 0;
  const bandwidthMbps = workstationUnits > 0
    ? workstationUnits * 3
    : flagSet.has('wifi')
      ? input.guests * 2
      : 0;

  const techCrew = workstationUnits > 0 ? Math.max(2, Math.ceil(workstationUnits / 60)) : 0;
  const workstationSetupMin = workstationUnits > 0
    ? Math.min(720, Math.max(60, Math.ceil(workstationUnits / (techCrew * 15)) * 60))
    : 0;
  const furnitureSetupMin = furnitureUnits > 0 ? Math.min(360, Math.max(45, Math.ceil(furnitureUnits / 200) * 30)) : 0;
  const setupMinutesNeeded = Math.max(workstationSetupMin, furnitureSetupMin);

  const cateringPresent = Boolean(cateringReq);
  const meals = cateringReq?.meals ?? 0;
  const snacks = cateringReq?.snacks ?? false;
  const diets = cateringReq?.diets ?? [];
  const stations = Math.max(1, Math.ceil(input.guests / 150));
  const servingsPerMeal = Math.ceil(input.guests * 1.05);
  const recommendedWindowMin = input.guests >= 1000 ? 75 : input.guests >= 400 ? 60 : 45;
  const durationHours = duration?.hours ?? Math.round(tpl.durationMin / 60);
  const mealBlocksNeeded = cateringPresent
    ? Math.min(4, Math.max(meals > 0 ? meals : 1, durationHours >= 18 ? 3 : 1))
    : 0;

  // Indicative INR minimums for requirement-driven budget checks.
  const techTargetINR = workstationUnits * 350 + accessPoints * 2500 + (powerKW > 50 ? 45000 : 0) + (flagSet.has('livestream') ? 25000 : 0);
  const cateringMultiplier = meals > 1 ? Math.min(3, meals * 0.75) : 1;
  const cateringTargetINR = cateringPresent ? Math.round(tpl.cateringFloorINR * input.guests * cateringMultiplier) : 0;

  return {
    equipment,
    workstationUnits,
    furnitureUnits,
    spareUnits,
    totalUnits,
    rows: workstationUnits > 0 ? Math.ceil(workstationUnits / 20) : 0,
    wattsPerUnit,
    powerKW,
    powerStrips: workstationUnits > 0 ? Math.ceil(totalUnits / 4) : 0,
    upsCount: workstationUnits > 0 ? Math.ceil(workstationUnits / 10) : 0,
    powerFlag: flagSet.has('power'),
    wifiFlag: flagSet.has('wifi'),
    accessPoints,
    bandwidthMbps,
    techCrew,
    setupMinutesNeeded,
    setupHours: Math.round((setupMinutesNeeded / 60) * 10) / 10,
    duration,
    overnight: Boolean(duration?.overnight),
    catering: {
      present: cateringPresent,
      meals,
      snacks,
      diets,
      stations,
      servingsPerMeal,
      recommendedWindowMin,
      mealBlocksNeeded,
    },
    flags,
    flagSet,
    techTarget: techTargetINR > 0 ? fromINR(techTargetINR, input.currency) : 0,
    cateringTarget: cateringTargetINR > 0 ? fromINR(cateringTargetINR, input.currency) : 0,
  };
}
