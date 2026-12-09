import { CURRENCIES, EVENT_TYPES } from './config.js';
import { daysBetween, parseHHMM, parseISODate, toISODate } from './time.js';

export const LIMITS = Object.freeze({
  minGuests: 1,
  maxGuests: 5000,
  minBudget: 100,
  maxBudget: 10_000_000_000,
  maxDaysAhead: 1095,
});

/**
 * Validate and normalise a plan request. Never trusts types: everything arrives as untrusted JSON.
 * @returns {{ok:true,value:object}|{ok:false,errors:Record<string,string>}}
 */
export function validatePlanRequest(body, serverToday = toISODate(new Date())) {
  const errors = {};
  const src = body && typeof body === 'object' && !Array.isArray(body) ? body : {};

  const eventType = typeof src.eventType === 'string' && Object.hasOwn(EVENT_TYPES, src.eventType) ? src.eventType : null;
  if (!eventType) errors.eventType = 'Pick one of the listed event types.';

  const currency = src.currency === undefined ? 'INR' : src.currency;
  if (typeof currency !== 'string' || !Object.hasOwn(CURRENCIES, currency)) errors.currency = 'Currency must be INR, USD or EUR.';

  // The browser may send its own local "today"; trust it only within one day of the server clock (time zones).
  const today = parseISODate(src.today) && Math.abs(daysBetween(serverToday, src.today)) <= 1 ? src.today : serverToday;

  let date = null;
  if (typeof src.date !== 'string' || !parseISODate(src.date)) {
    errors.date = 'Enter a real date.';
  } else {
    const ahead = daysBetween(today, src.date);
    if (ahead < 0) errors.date = 'The event date is already in the past.';
    else if (ahead > LIMITS.maxDaysAhead) errors.date = 'Pick a date within the next 3 years.';
    else date = src.date;
  }

  const budgetNum = typeof src.budget === 'number' ? src.budget : typeof src.budget === 'string' && src.budget.trim() !== '' ? Number(src.budget) : NaN;
  let budget = null;
  if (!Number.isFinite(budgetNum)) errors.budget = 'Enter the total budget as a number.';
  else if (budgetNum < LIMITS.minBudget) errors.budget = `Budget must be at least ${LIMITS.minBudget}.`;
  else if (budgetNum > LIMITS.maxBudget) errors.budget = 'That budget is out of range.';
  else budget = Math.round(budgetNum);

  const guestsNum = typeof src.guests === 'number' ? src.guests : typeof src.guests === 'string' && src.guests.trim() !== '' ? Number(src.guests) : NaN;
  let guests = null;
  if (!Number.isInteger(guestsNum)) errors.guests = 'Guests must be a whole number.';
  else if (guestsNum < LIMITS.minGuests || guestsNum > LIMITS.maxGuests) errors.guests = `Guests must be between ${LIMITS.minGuests} and ${LIMITS.maxGuests}.`;
  else guests = guestsNum;

  let startTime = null;
  if (src.startTime !== undefined && src.startTime !== '') {
    if (parseHHMM(src.startTime) === null) errors.startTime = 'Use 24-hour HH:MM.';
    else startTime = src.startTime;
  }

  let notes = '';
  if (src.notes !== undefined && src.notes !== null) {
    if (typeof src.notes !== 'string') {
      errors.notes = 'Event notes must be plain text.';
    } else {
      const cleaned = src.notes.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
      if (cleaned.length > 500) errors.notes = 'Keep event notes to 500 characters or fewer.';
      else notes = cleaned;
    }
  }

  if (Object.keys(errors).length > 0) return { ok: false, errors };
  return { ok: true, value: { eventType, date, budget, guests, currency, startTime, today, notes } };
}
