import { test } from 'node:test';
import assert from 'node:assert/strict';
import { extractRequirements, MAX_COUNT } from '../src/domain/requirements.js';

test('extractRequirements parses hackathon equipment, meals, duration and flags', () => {
  const reqs = extractRequirements(
    'Hackathon, 1500 participants, each needs a PC and charging, 2 meals and snacks, 24-hour run',
    { guests: 1500 },
  );
  const pc = reqs.find((r) => r.kind === 'equipment' && r.item === 'pc');
  const cat = reqs.find((r) => r.kind === 'catering');
  const dur = reqs.find((r) => r.kind === 'duration');
  const power = reqs.find((r) => r.kind === 'flag' && r.flag === 'power');

  assert.equal(pc?.count, 1500);
  assert.equal(cat?.meals, 2);
  assert.equal(cat?.snacks, true);
  assert.equal(dur?.hours, 24);
  assert.equal(dur?.overnight, true);
  assert.ok(power);
});

test('extractRequirements supports Hinglish terms and dietary flags', () => {
  const reqs = extractRequirements('100 laptops, wifi, bijli, veg khana aur nashta, overnight stay', { guests: 100 });
  assert.equal(reqs.find((r) => r.item === 'laptop')?.count, 100);
  assert.ok(reqs.some((r) => r.kind === 'flag' && r.flag === 'wifi'));
  assert.ok(reqs.some((r) => r.kind === 'flag' && r.flag === 'power'));
  assert.ok(reqs.some((r) => r.kind === 'flag' && r.flag === 'accommodation'));
  const cat = reqs.find((r) => r.kind === 'catering');
  assert.ok(cat?.snacks);
  assert.deepEqual(cat?.diets, ['veg']);
  assert.equal(reqs.find((r) => r.kind === 'duration')?.overnight, true);
});

test('extractRequirements caps extreme numbers and detects outdoor venue flag', () => {
  assert.deepEqual(extractRequirements('<script>alert(1)</script>\u0000 random text', { guests: 50 }), []);
  assert.deepEqual(extractRequirements('', { guests: 50 }), []);
  const capped = extractRequirements('9999999 laptops and 9999999 meals', { guests: 50 });
  assert.equal(capped.find((r) => r.item === 'laptop')?.count, MAX_COUNT);
  assert.equal(capped.find((r) => r.kind === 'catering')?.meals, MAX_COUNT);

  const outdoor = extractRequirements('Open-air garden lawn setup with 200 chairs', { guests: 200 });
  assert.ok(outdoor.some((r) => r.kind === 'flag' && r.flag === 'outdoor'));
  assert.equal(outdoor.find((r) => r.item === 'chair')?.count, 200);
});

test('extractRequirements ignores negated flags and records conflicting durations', () => {
  assert.deepEqual(extractRequirements('no wifi, without power, skip livestream, no parking', { guests: 50 }), []);
  const conflict = extractRequirements('2 hours kickoff and 24-hour run', { guests: 100 });
  const dur = conflict.find((r) => r.kind === 'duration');
  assert.equal(dur?.hours, 24);
  assert.deepEqual(dur?.conflictingValues, [2, 24]);
});
