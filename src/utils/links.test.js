import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readView, viewSearch } from './links.js';

test('a view survives the trip through its link', () => {
  const view = { team: 'abc', country: "Côte d'Ivoire", member: 'xyz' };
  assert.deepEqual(readView(viewSearch(view)), view);
});

test('the whole team needs no query', () => {
  assert.equal(viewSearch({ team: 'all', country: null, member: null }), '');
  assert.deepEqual(readView(''), { team: 'all', country: null, member: null });
});

test('leaving a view removes it from the address and keeps other settings', () => {
  assert.equal(viewSearch({ team: 'all', country: null, member: null }, '?theme=dark&group=abc&member=xyz'), '?theme=dark');
});
