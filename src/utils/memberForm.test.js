import test from 'node:test';
import assert from 'node:assert/strict';
import { EMPTY_GROUP, EMPTY_MEMBER, changeLocation, hasChanges } from './memberForm.js';

const place = { location: 'Phoenix, Arizona, United States', lat: '33.45', lng: '-112.07' };
const form = { ...EMPTY_MEMBER, name: 'Ada', ...place };

test('a new location clears the coordinates of the old one', () => {
  assert.deepEqual(changeLocation(form, place, 'Tokyo, Japan'), { ...form, location: 'Tokyo, Japan', lat: '', lng: '' });
});

test('typing the old location again brings its coordinates back', () => {
  const changed = changeLocation(form, place, 'Phoenix, Arizona, United State');
  assert.equal(changed.lat, '');
  assert.deepEqual(changeLocation(changed, place, place.location), form);
});

test('coordinates entered by hand stay', () => {
  const byHand = { ...form, lat: '35.68', lng: '139.69' };
  assert.deepEqual(changeLocation(byHand, place, 'Tokyo, Japan'), { ...byHand, location: 'Tokyo, Japan' });
  const added = { ...EMPTY_MEMBER, lat: '35.68', lng: '139.69' };
  assert.equal(changeLocation(added, EMPTY_MEMBER, 'Tokyo, Japan').lat, '35.68');
});

test('a form has changes only while it differs from what was saved', () => {
  assert.equal(hasChanges(form, form), false);
  assert.equal(hasChanges({ ...form, name: 'Ada L.' }, form), true);
  assert.equal(hasChanges({ ...EMPTY_MEMBER }, EMPTY_MEMBER), false);
});

test('the order members were ticked in is not a change', () => {
  const group = { ...EMPTY_GROUP, name: 'Editors', memberIds: ['a', 'b'] };
  assert.equal(hasChanges({ ...group, memberIds: ['b', 'a'] }, group), false);
  assert.equal(hasChanges({ ...group, memberIds: ['a'] }, group), true);
});
