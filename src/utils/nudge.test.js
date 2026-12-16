import test from 'node:test';
import assert from 'node:assert/strict';
import { nudgeApart } from './nudge.js';

const at = (lat, lng) => {
  const [phi, theta] = [(lat * Math.PI) / 180, (lng * Math.PI) / 180];
  return { x: Math.cos(phi) * Math.cos(theta), y: Math.sin(phi), z: Math.cos(phi) * Math.sin(theta) };
};
const chord = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
const crowd = () => [[40, -75], [40, -75], [41, -74], [39, -77], [-20, 140]].map(([lat, lng]) => ({ home: at(lat, lng), normal: {} }));

test('nudgeApart pulls a crowd apart, keeps it on the sphere and near home', () => {
  const points = crowd();
  nudgeApart(points, 0.15, 0.3);

  assert.deepEqual(points[4].normal, points[4].home);
  for (let i = 0; i < points.length; i++) {
    assert.ok(Math.abs(Math.hypot(points[i].normal.x, points[i].normal.y, points[i].normal.z) - 1) < 1e-9);
    assert.ok(chord(points[i].normal, points[i].home) <= 0.3 + 1e-9);
    for (let j = i + 1; j < points.length; j++) assert.ok(chord(points[i].normal, points[j].normal) > 0.11);
  }
});

test('nudgeApart gives the same places for the same gap, and nearly the same for nearly the same gap', () => {
  const [first, again, close] = [crowd(), crowd(), crowd()];
  nudgeApart(first, 0.15, 0.3);
  nudgeApart(again, 0.15, 0.3);
  nudgeApart(again, 0.15, 0.3);
  nudgeApart(close, 0.1505, 0.301);

  assert.deepEqual(again.map(p => p.normal), first.map(p => p.normal));
  first.forEach((point, i) => assert.ok(chord(point.normal, close[i].normal) < 0.005));
});
