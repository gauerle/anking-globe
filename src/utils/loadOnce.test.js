import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadOrReload } from './loadOnce.js';

function browser() {
  const saved = new Map();
  const page = {
    reloads: 0,
    reload: () => page.reloads++,
    storage: () => ({
      getItem: key => saved.get(key) ?? null,
      setItem: (key, value) => saved.set(key, value),
      removeItem: key => saved.delete(key),
    }),
  };
  return page;
}

const fails = () => Promise.reject(new Error('gone'));
const settle = () => new Promise(resolve => setTimeout(resolve, 0));

test('a file that keeps failing reloads the page once, then reports the error', async () => {
  const page = browser();
  loadOrReload('globe', fails, page);
  await settle();
  assert.equal(page.reloads, 1);
  await assert.rejects(loadOrReload('globe', fails, page), /gone/);
  assert.equal(page.reloads, 1);
});

test('a file that loads again may reload again after a later deploy', async () => {
  const page = browser();
  loadOrReload('globe', fails, page);
  await settle();
  assert.equal(await loadOrReload('globe', async () => 'ok', page), 'ok');
  loadOrReload('globe', fails, page);
  await settle();
  assert.equal(page.reloads, 2);
});

test('with storage blocked the page never reloads', async () => {
  const page = browser();
  page.storage = () => {
    throw new Error('blocked');
  };
  await assert.rejects(loadOrReload('globe', fails, page), /gone/);
  assert.equal(page.reloads, 0);
  assert.equal(await loadOrReload('globe', async () => 'ok', page), 'ok');
});
