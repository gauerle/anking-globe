import test from 'node:test';
import assert from 'node:assert/strict';
import { byName, matchesSearch } from './search.js';

const ada = { name: 'Ada', title: 'Editor', university: 'Yale', location: 'Dublin, Ireland' };

test('a search looks at name, title, university and location, in any case', () => {
  for (const query of ['ADA', 'edit', 'yale', ' dublin ']) assert.equal(matchesSearch(ada, query), true, query);
  assert.equal(matchesSearch(ada, 'sydney'), false);
});

test('an empty search matches everyone, and missing fields do not break it', () => {
  assert.equal(matchesSearch(ada, '  '), true);
  assert.equal(matchesSearch({ name: 'Bo' }, 'yale'), false);
});

test('members sort by name', () => {
  assert.deepEqual([{ name: 'Bo' }, { name: 'ada' }].sort(byName).map(m => m.name), ['ada', 'Bo']);
});
