/**
 * Shared resource planning, requirement-to-task mapping, schedule horizon, and task dependency helpers.
 * Separating these from Workhorse prevents Devil's Advocate and Resilience Lab from coupling to worker internals.
 */
import { formatMoney } from '../domain/money.js';

const round1 = (n) => Math.round(n * 10) / 10;

const REGEX_CACHE = new Map();
function cachedRegex(pattern) {
  let re = REGEX_CACHE.get(pattern);
  if (!re) {
    re = new RegExp(pattern, 'i');
    REGEX_CACHE.set(pattern, re);
  }
  return re;
}

export function programEnd(schedule) {
  let max = 0;
  for (const b of schedule.blocks) {
    if (b.kind !== 'teardown' && b.kind !== 'setup') {
      const end = b.offset + b.dur;
      if (end > max) max = end;
    }
  }
  return max;
}

export function findDependencyViolations(items, dependencies = []) {
  const violations = [];
  for (const dep of dependencies) {
    const fromRe = cachedRegex(dep.fromMatch);
    const toRe = cachedRegex(dep.toMatch);
    const preds = items.filter((i) => fromRe.test(i.title));
    if (!preds.length) continue;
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

const FLAG_TASKS = [
  ['parking', /\b(parking|valet|traffic)\b/i, 'Parking', 'Coordinate parking zones, valet & traffic marshals', 'logistics', 10, false],
  ['accommodation', /\b(accommodation|stay|hotel|rooms)\b/i, 'Accommodation', 'Block accommodation / stay rooms and publish check-in list', 'logistics', 21, false],
  ['livestream', /\b(livestream|live stream|streaming|recording)\b/i, 'Livestream', 'Book livestream & recording crew and test broadcast uplink', 'tech', 14, false],
  ['security', /\b(security|guard)\b/i, 'Security', 'Arrange venue security, ID checks and overnight guards', 'people', 10, true],
  ['first_aid', /\b(first-aid|medical|paramedic)\b/i, 'First-aid desk', 'Set up first-aid desk and on-call medical support', 'people', 7, true],
];

const RE_POWER = /\b(generator|ups|power distribution|power load|electrical)\b/i;
const RE_WIFI_DENSE = /\b(access points?|uplink|bandwidth|network capacity)\b/i;
const RE_WIFI_LIGHT = /\b(access points?|uplink|bandwidth|wi-?fi|network)\b/i;
const RE_CROWD = /\b(first[-\s]?aid|medical|crowd|marshal|security)\b/i;
const RE_OUTDOOR = /\b(weather|rain|tent|canopy|indoor fallback)\b/i;
const RE_WORKSTATION = /\b(stage|workstation|spare|load test|day-before)\b/i;
const RE_FURNITURE = /\b(chair|table|stall|seating|layout)\b/i;
const RE_CATERING_MULTI = /\b(counters|staggered|snack|tea|coffee|meal service)\b/i;
const RE_DIET = /\b(dietary|veg|jain|vegan|halal)\b/i;
const RE_OVERNIGHT = /\b(overnight|shift roster|night)\b/i;

/**
 * Identify checklist gaps from parsed requirements and large-crowd/weather policies.
 * Called once per audit pass and by Workhorse checklist revision.
 */
export function missingRequirementTasks(items, ctx) {
  const rs = ctx?.reqSummary;
  if (!rs) return [];
  const added = [];
  const hasMatch = (re) => items.some((i) => re.test(i.title)) || added.some((i) => re.test(i.title));

  if ((rs.powerKW > 50 || rs.powerFlag) && !hasMatch(RE_POWER)) {
    const load = rs.powerKW > 0 ? `${rs.powerKW} kW load, ${rs.upsCount} UPS circuits` : 'backup generator & power strips';
    added.push({ code: 'POWER_CAPACITY', affectedItem: 'Power distribution', title: `Arrange generator, UPS & power distribution (${load})`, category: 'tech', idealDays: 14, critical: true });
  }
  if (rs.workstationUnits >= 20 && !hasMatch(RE_WIFI_DENSE)) {
    added.push({ code: 'WIFI_CAPACITY', affectedItem: 'Wi-Fi access points', title: `Deploy ${rs.accessPoints} Wi-Fi access points & ${rs.bandwidthMbps} Mbps uplink`, category: 'tech', idealDays: 10, critical: true });
  } else if (rs.wifiFlag && rs.workstationUnits < 20 && !hasMatch(RE_WIFI_LIGHT)) {
    added.push({ code: 'WIFI_CAPACITY', affectedItem: 'Wi-Fi coverage', title: `Verify Wi-Fi coverage (${rs.accessPoints} APs, ${rs.bandwidthMbps} Mbps uplink)`, category: 'tech', idealDays: 10, critical: true });
  }
  if (ctx.largeCrowd && !hasMatch(RE_CROWD)) {
    added.push({ code: 'CROWD_SAFETY', affectedItem: 'Crowd & first-aid desk', title: 'Set crowd flow lanes, marshals & first-aid desk', category: 'people', idealDays: 10, critical: true });
  }
  if (rs.flagSet.has('outdoor') && !hasMatch(RE_OUTDOOR)) {
    added.push({ code: 'OUTDOOR_WEATHER', affectedItem: 'Weather backup', title: 'Arrange outdoor weather backup (tenting / indoor fallback)', category: 'venue', idealDays: 14, critical: true });
  }
  if (rs.workstationUnits > 0 && !hasMatch(RE_WORKSTATION)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Workstation staging', title: `Stage ${rs.totalUnits} workstations (${rs.spareUnits} spares) & run day-before load test`, category: 'logistics', idealDays: 7, critical: true });
  }
  if (rs.furnitureUnits > 0 && !hasMatch(RE_FURNITURE)) {
    const summary = rs.equipment.filter((e) => !e.isComputing).map((e) => `${e.count} ${e.item}s`).join(', ');
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Floor equipment', title: `Confirm floor layout and delivery for ${summary}`, category: 'logistics', idealDays: 10, critical: false });
  }
  if (rs.catering.present && (rs.catering.snacks || rs.catering.meals > 1) && !hasMatch(RE_CATERING_MULTI)) {
    const label = rs.catering.meals > 0 ? `${rs.catering.meals} meal service(s)` : 'refreshment service';
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Meal service logistics', title: `Organise ${label} across ${rs.catering.stations} counters${rs.catering.snacks ? ' + snack/tea runs' : ''}`, category: 'catering', idealDays: 10, critical: true });
  }
  if (rs.catering.diets.length > 0 && !hasMatch(RE_DIET)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Dietary tracks', title: `Confirm dietary menus (${rs.catering.diets.join(', ')}) with caterer`, category: 'catering', idealDays: 7, critical: true });
  }
  if (rs.overnight && !hasMatch(RE_OVERNIGHT)) {
    added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem: 'Overnight shifts', title: 'Set overnight volunteer shift roster & night-ops lead', category: 'people', idealDays: 7, critical: true });
  }
  for (const [flag, re, affectedItem, title, category, idealDays, critical] of FLAG_TASKS) {
    if (rs.flagSet.has(flag) && !hasMatch(re)) {
      added.push({ code: 'NOTES_NOT_REFLECTED', affectedItem, title, category, idealDays, critical });
    }
  }
  return added;
}

/**
 * Build practical resource cards reflecting the current budget, schedule, and parsed requirements.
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
    const mealCount = rs.catering.meals > 0 ? `${rs.catering.meals} main meal${rs.catering.meals === 1 ? '' : 's'}` : 'Snacks & beverages';
    const notes = [];
    if (waves > 1) notes.push(`Staggered slots: ${waves} waves of ~${Math.ceil(input.guests / waves)} people, 15 min apart.`);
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
        { label: 'Setup crew & time', value: `${rs.techCrew} technicians · ${round1(setupMin / 60)}h (${setupMin} min)` },
      ],
      notes: ['Day-before test plan: full power/UPS soak test, DHCP lease pool verification, and spare unit staging 24h prior.'],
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

  for (const extra of extraCards) cards.push({ ...extra, source: 'gemini' });
  return cards;
}
