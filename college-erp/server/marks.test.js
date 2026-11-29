import test from 'node:test';
import assert from 'node:assert/strict';
import { marksPercentage } from '../shared/marks.mjs';

test('rounds decimal marks to tenths at the exact midpoint', () => {
  assert.equal(marksPercentage([{ obtained: 201, max: 400 }]), 50.3);
  assert.equal(marksPercentage([{ obtained: 1.1, max: 17.6 }]), 6.3);
  assert.equal(marksPercentage([{ obtained: 7.7, max: 17.6 }]), 43.8);
  assert.equal(marksPercentage([{ obtained: 1.099999999999999, max: 17.6 }]), 6.2);
});

test('sums decimal marks exactly before rounding the combined percentage', () => {
  assert.equal(marksPercentage([
    { obtained: 0.1, max: 1.1 },
    { obtained: 0.7, max: 1.1 },
    { obtained: 0.3, max: 15.4 },
  ]), 6.3);
  assert.equal(marksPercentage([{ obtained: 1e-7, max: 1 }]), 0);
  assert.equal(marksPercentage([]), 0);
});
