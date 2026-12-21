import test from 'node:test';
import assert from 'node:assert/strict';
import { groupNearby } from './group.js';

// A point on the equator, `degrees` east of the start
const at = (id, degrees, country = 'United States') => {
  const angle = (degrees * Math.PI) / 180;
  return { id, country, home: { x: Math.cos(angle), y: 0, z: Math.sin(angle) } };
};
const ids = groups => groups.map(group => group.members.map(point => point.id).sort().join('')).sort();

test('crowded points become one group around their middle', () => {
  const groups = groupNearby([at('a', 0), at('b', 2), at('c', 4), at('d', 60)], 0.1);
  assert.deepEqual(ids(groups), ['abc', 'd']);
  const { center } = groups.find(group => group.members.length === 3);
  assert.ok(Math.abs(Math.hypot(center.x, center.y, center.z) - 1) < 1e-9);
  assert.ok(Math.abs(Math.atan2(center.z, center.x) - (2 * Math.PI) / 180) < 1e-9);
});

test('two neighbours stay single', () => {
  assert.deepEqual(ids(groupNearby([at('a', 0), at('b', 1)], 0.1)), ['a', 'b']);
});

test('a group never crosses a border', () => {
  const points = [at('a', 0), at('b', 1), at('c', 2, 'Canada')];
  assert.deepEqual(ids(groupNearby(points, 0.1)), ['a', 'b', 'c']);
});

test('the selected point stays out of the group', () => {
  const points = [at('a', 0), at('b', 1), at('c', 2), at('d', 3)];
  assert.deepEqual(ids(groupNearby(points, 0.2, 'b')), ['acd', 'b']);
});

test('every point lands in exactly one group', () => {
  const points = Array.from({ length: 40 }, (_, i) => at(`p${i}`, (i * 7) % 90));
  const members = groupNearby(points, 0.15).flatMap(group => group.members);
  assert.equal(members.length, 40);
  assert.equal(new Set(members).size, 40);
});

test('a member with a photo leads the group', () => {
  const points = [at('a', 0), at('b', 1), { ...at('c', 2), photo: true }];
  assert.equal(groupNearby(points, 0.1)[0].lead.id, 'c');
});
