import test from 'node:test';
import assert from 'node:assert/strict';
import { getImageUrl, getAvatarUrl, cleanCards, cleanGroups, cleanUsers } from './api.js';

const PHOTOS = 'https://storage.googleapis.com/anking-globe.firebasestorage.app/cards/';

test('getImageUrl only gives addresses inside the photo folder', () => {
  assert.equal(getImageUrl('a_b-1.png'), `${PHOTOS}a_b-1.png`);
  assert.equal(getImageUrl(`${PHOTOS}x.jpg`), `${PHOTOS}x.jpg`);
  assert.equal(getImageUrl('https://tracker.example/p.gif'), '');
  assert.equal(getImageUrl('../secret'), '');
  assert.equal(getImageUrl({ a: 1 }), '');
  assert.equal(getImageUrl(''), '');
  assert.equal(getImageUrl(`${PHOTOS}../../other-bucket/x.png`), '');
  assert.equal(getImageUrl(`${PHOTOS}%2e%2e/x.png`), '');
  assert.equal(getImageUrl(`${PHOTOS}a/b.png`), '');
  assert.equal(getImageUrl('..'), '');
  assert.equal(getImageUrl('javascript:alert(1)'), '');
});

test('getAvatarUrl allows Google account photos only', () => {
  assert.equal(getAvatarUrl('https://lh3.googleusercontent.com/a/x=s96-c'), 'https://lh3.googleusercontent.com/a/x=s96-c');
  assert.equal(getAvatarUrl('http://lh3.googleusercontent.com/a/x'), '');
  assert.equal(getAvatarUrl('https://tracker.example/p.gif'), '');
  assert.equal(getAvatarUrl('https://googleusercontent.com.evil.example/p.gif'), '');
  assert.equal(getAvatarUrl('javascript:alert(1)'), '');
  assert.equal(getAvatarUrl(null), '');
});

test('cleanUsers keeps only what the admin list shows', () => {
  assert.deepEqual(cleanUsers([{ email: 'a@x.com', username: 'A', picture: 'https://tracker.example/p.gif', actionTokenHash: 'h' }, { email: 5 }]), [
    { email: 'a@x.com', username: 'A', picture: '' },
  ]);
  assert.deepEqual(cleanUsers({ error: 'Admin only' }), []);
});

test('cleanCards drops malformed cards and fixes field types', () => {
  const good = { id: 'a', name: 'Ada', lat: 1, lng: 2, title: 5, image: null };
  const cards = cleanCards([good, { id: 'b', name: { x: 1 }, lat: 1, lng: 2 }, { id: 'c', name: 'C', lat: 'x', lng: 2 }, { id: 'd', name: 'D', lat: 0, lng: 999 }, null]);
  assert.deepEqual(cards, [{ id: 'a', name: 'Ada', lat: 1, lng: 2, title: '', university: '', location: '', image: '' }]);
  assert.deepEqual(cleanCards({ not: 'a list' }), []);
});

test('cleanGroups drops malformed groups and member ids', () => {
  assert.deepEqual(cleanGroups([{ id: 'g', name: 'Team', memberIds: ['a', 3, null] }, { id: 'h', name: 1 }, { id: 'i', name: 'No list', memberIds: 'x' }]), [
    { id: 'g', name: 'Team', memberIds: ['a'] },
    { id: 'i', name: 'No list', memberIds: [] },
  ]);
});
