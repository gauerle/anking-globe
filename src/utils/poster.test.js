import test from 'node:test';
import assert from 'node:assert/strict';
import { WIDTH, HEIGHT, LOOKS, project, posterText, cardSize, layoutCards, hiddenLines } from './poster.js';

test('posterText splits a team name into title and thank-you line', () => {
  assert.deepEqual(posterText('AnKing Step Deck Maintainers • 2026 Team'), {
    title: 'AnKing Step Deck Maintainers',
    subtitle: 'We are grateful for your help during the year 2026!',
  });
  assert.equal(posterText('AnKing Illustrators - 2026').title, 'AnKing Illustrators');
  assert.equal(posterText('Reviewers').subtitle, 'We are grateful for your help!');
  assert.equal(posterText(undefined).title, 'The AnKing team');
});

test('layoutCards gives every member its own card, clear of every anchor', () => {
  // 24 members packed into the United States plus a few elsewhere, like the live roster
  const places = [];
  for (let i = 0; i < 24; i++) places.push([-120 + (i % 8) * 6, 30 + Math.floor(i / 8) * 6]);
  places.push([2, 48], [31, 30], [77, 28], [151, -33], [-46, -23], [35, 32]);
  const anchors = places.map(([lng, lat]) => project(lng, lat));

  // Classic cards carry a photo 26 units taller than the card, which must clear the header
  const tall = layoutCards(anchors, LOOKS.classic);
  const scale = tall[0].width / 250;
  assert.equal(tall.filter(Boolean).length, anchors.length);
  assert.ok(tall.every(slot => slot.y - 26 * scale >= 96 && slot.y + slot.height <= HEIGHT));

  const slots = layoutCards(anchors);
  const { width, height } = slots[0];
  assert.ok(width <= cardSize(anchors.length).width);

  assert.equal(slots.filter(Boolean).length, anchors.length);

  // Next to nothing of any leader line may run under another member's card
  assert.ok(hiddenLines(anchors, slots) < 40);
  assert.ok(hiddenLines(anchors, tall, 26 * scale) < 40);
  assert.equal(new Set(slots.map(slot => `${slot.x},${slot.y}`)).size, anchors.length);
  for (const slot of slots) {
    assert.ok(slot.x >= 0 && slot.x + width <= WIDTH && slot.y + height <= HEIGHT);
    for (const [x, y] of anchors) {
      assert.ok(!(x > slot.x && x < slot.x + width && y > slot.y && y < slot.y + height));
    }
  }
});
