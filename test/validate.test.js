import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validatePlanRequest } from '../src/domain/validate.js';

const TODAY = '2026-12-09';
const ok = { eventType: 'wedding', date: '2027-02-01', guests: 100, budget: 500000, currency: 'INR' };

test('accepts a valid request and normalises numbers', () => {
  const r = validatePlanRequest({ ...ok, guests: '100', budget: '500000.4' }, TODAY);
  assert.equal(r.ok, true);
  assert.equal(r.value.guests, 100);
  assert.equal(r.value.budget, 500000);
  assert.equal(r.value.today, TODAY);
});

test('rejects unknown event types, including prototype keys', () => {
  for (const eventType of ['rave', '__proto__', 'constructor', 42, null]) {
    const r = validatePlanRequest({ ...ok, eventType }, TODAY);
    assert.equal(r.ok, false);
    assert.ok(r.errors.eventType);
  }
});

test('rejects past, impossible and far-future dates', () => {
  for (const date of ['2026-12-08', '2027-02-30', 'tomorrow', '2031-01-01', undefined]) {
    assert.ok(validatePlanRequest({ ...ok, date }, TODAY).errors?.date, String(date));
  }
  assert.equal(validatePlanRequest({ ...ok, date: TODAY }, TODAY).ok, true);
});

test('rejects bad guests and budgets', () => {
  for (const guests of [0, -3, 1.5, 5001, 'many', NaN]) assert.ok(validatePlanRequest({ ...ok, guests }, TODAY).errors?.guests);
  for (const budget of [0, 50, -1, 'lots', Infinity, 1e12, '']) assert.ok(validatePlanRequest({ ...ok, budget }, TODAY).errors?.budget);
});

test('rejects unknown currency and bad time, ignores non-object bodies', () => {
  assert.ok(validatePlanRequest({ ...ok, currency: 'JPY' }, TODAY).errors.currency);
  assert.ok(validatePlanRequest({ ...ok, startTime: '25:00' }, TODAY).errors.startTime);
  assert.equal(validatePlanRequest(null, TODAY).ok, false);
  assert.equal(validatePlanRequest([], TODAY).ok, false);
});

test('accepts the client local date only within one day of the server date', () => {
  assert.equal(validatePlanRequest({ ...ok, today: '2026-12-10' }, TODAY).value.today, '2026-12-10');
  assert.equal(validatePlanRequest({ ...ok, today: '2020-01-01' }, TODAY).value.today, TODAY);
});

test('validates optional notes and custom event type', () => {
  const custom = validatePlanRequest({ ...ok, eventType: 'custom', notes: '  100 chairs\u0000 and lunch  ' }, TODAY);
  assert.equal(custom.ok, true);
  assert.equal(custom.value.eventType, 'custom');
  assert.equal(custom.value.notes, '100 chairs and lunch');

  const tooLong = validatePlanRequest({ ...ok, notes: 'x'.repeat(501) }, TODAY);
  assert.equal(tooLong.ok, false);
  assert.ok(tooLong.errors.notes);

  const badType = validatePlanRequest({ ...ok, notes: 123 }, TODAY);
  assert.equal(badType.ok, false);
  assert.ok(badType.errors.notes);
});
