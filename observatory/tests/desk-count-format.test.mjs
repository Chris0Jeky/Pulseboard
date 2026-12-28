import test from 'node:test';
import assert from 'node:assert/strict';
import { count } from '../public/desk-model.mjs';

test('Desk counts retain UK grouping, signed rounding and explicit missingness', () => {
  for (const [input, expected] of [[0, '0'], [-0, '-0'], [0.49, '0'], [-0.49, '-0'],
    [0.5, '1'], [-0.5, '-1'], [12345.6, '12,346'], [Number.MAX_SAFE_INTEGER, '9,007,199,254,740,991']]) {
    assert.equal(count(input), expected);
  }
  for (const missing of [NaN, Infinity, -Infinity, undefined, null, '0', 0n]) assert.equal(count(missing), '—');
});
