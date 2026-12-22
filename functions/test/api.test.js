// Security regression tests for the API. Run with: npm test (in functions/)
const { test, describe, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { createApp, hashToken } = require('../app');
const { FieldValue, createDb, createAuth, createBucket, createMailer, quietLog, timestamp } = require('./fakes');

const SITE_ORIGIN = 'https://gauerle.github.io';
const PNG = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

let server, base, db, auth, bucket, mailer;
let adminToken, editorToken, pendingToken, strangerToken;

async function start(options = {}) {
  db = createDb();
  auth = createAuth();
  bucket = createBucket();
  mailer = createMailer();
  db.put('config/settings', { adminEmails: ['Admin@Example.com'] });
  db.put('users/editor@example.com', { email: 'editor@example.com', status: 'approved' });
  db.put('users/pending@example.com', { email: 'pending@example.com', status: 'pending' });
  adminToken = auth.google('admin@example.com');
  editorToken = auth.google('editor@example.com');
  pendingToken = auth.google('pending@example.com');
  strangerToken = auth.google('stranger@example.com');

  const app = createApp({ auth, db, bucket, FieldValue, mailer, log: quietLog, ...options });
  await new Promise(resolve => {
    server = app.listen(0, '127.0.0.1', resolve);
  });
  base = `http://127.0.0.1:${server.address().port}`;
}

const call = (method, path, { token, body, headers = {}, form } = {}) =>
  fetch(base + path, {
    method,
    redirect: 'manual',
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(form ? { 'Content-Type': 'application/x-www-form-urlencoded' } : {}),
      ...headers,
    },
    body: form ? new URLSearchParams(form).toString() : body !== undefined ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
  });

const card = (extra = {}) => ({ name: 'Ada', title: 'Maintainer', university: 'Uni', location: 'London, UK', lat: 51.5, lng: -0.12, ...extra });

beforeEach(() => start());
afterEach(() => new Promise(resolve => server.close(resolve)));

describe('authentication', () => {
  test('a write without a token is refused', async () => {
    assert.equal((await call('POST', '/cards', { body: card() })).status, 401);
  });

  test('a token that is not "Bearer <token>" is refused', async () => {
    assert.equal((await call('POST', '/cards', { body: card(), headers: { Authorization: editorToken } })).status, 401);
  });

  test('an invalid token is refused with 401, not a server error', async () => {
    for (const path of ['/users/pending', '/users/approved', '/images']) {
      assert.equal((await call('GET', path, { token: 'forged' })).status, 401, path);
    }
  });

  test('tokens are checked for revocation', async () => {
    await call('POST', '/cards', { token: editorToken, body: card() });
    assert.ok(auth.calls.length > 0);
    assert.ok(auth.calls.every(c => c.checkRevoked === true));
  });

  test('a token from a provider other than Google is refused', async () => {
    const token = auth.google('editor@example.com', { firebase: { sign_in_provider: 'password' } });
    assert.equal((await call('POST', '/cards', { token, body: card() })).status, 403);
  });

  test('an unverified email is refused, even an admin address', async () => {
    const token = auth.google('admin@example.com', { email_verified: false });
    assert.equal((await call('GET', '/users/pending', { token })).status, 403);
  });

  test('/auth/check reports "none" for a bad token and the right status otherwise', async () => {
    assert.deepEqual(await (await call('POST', '/auth/check', { token: 'forged' })).json(), { status: 'none' });
    assert.deepEqual(await (await call('POST', '/auth/check', { token: adminToken })).json(), { status: 'approved', isAdmin: true });
    assert.deepEqual(await (await call('POST', '/auth/check', { token: pendingToken })).json(), { status: 'pending', isAdmin: false });
  });
});

describe('authorization', () => {
  test('pending and unknown users cannot change anything', async () => {
    for (const token of [pendingToken, strangerToken]) {
      assert.equal((await call('POST', '/cards', { token, body: card() })).status, 403);
      assert.equal((await call('POST', '/groups', { token, body: { name: 'G' } })).status, 403);
      assert.equal((await call('POST', '/images/upload', { token, body: { filename: 'a.png', data: PNG.toString('base64') } })).status, 403);
      assert.equal((await call('GET', '/geocode?q=London', { token })).status, 403);
    }
  });

  test('approved editors and admins can add a card', async () => {
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card() })).status, 200);
    assert.equal((await call('POST', '/cards', { token: adminToken, body: card() })).status, 200);
  });

  test('approved editors cannot manage users', async () => {
    assert.equal((await call('GET', '/users/pending', { token: editorToken })).status, 403);
    assert.equal((await call('GET', '/users/approved', { token: editorToken })).status, 403);
    assert.equal((await call('POST', '/users/pending%40example.com/approve', { token: editorToken })).status, 403);
    assert.equal((await call('POST', '/users/editor%40example.com/revoke', { token: editorToken })).status, 403);
    assert.equal((await call('DELETE', '/users/pending%40example.com', { token: editorToken })).status, 403);
    assert.equal(db.read('users/pending@example.com').status, 'pending');
  });

  test('a pending user cannot approve themselves', async () => {
    assert.equal((await call('POST', '/users/pending%40example.com/approve', { token: pendingToken })).status, 403);
    assert.equal(db.read('users/pending@example.com').status, 'pending');
  });

  test('an admin approves a user and the change is logged', async () => {
    assert.equal((await call('POST', '/users/pending%40example.com/approve', { token: adminToken })).status, 200);
    assert.equal(db.read('users/pending@example.com').status, 'approved');
    const log = [...db.store.entries()].filter(([k]) => k.startsWith('auditLog/')).map(([, v]) => v);
    assert.ok(log.some(e => e.action === 'user.approve' && e.actor === 'admin@example.com' && e.target === 'pending@example.com'));
  });

  test('admins cannot be removed through the API', async () => {
    db.put('users/admin@example.com', { status: 'approved' });
    assert.equal((await call('POST', '/users/admin%40example.com/revoke', { token: adminToken })).status, 400);
    assert.equal((await call('DELETE', '/users/ADMIN%40example.com', { token: adminToken })).status, 400);
  });

  test('a revoked editor loses access on the next request', async () => {
    assert.equal((await call('POST', '/users/editor%40example.com/revoke', { token: adminToken })).status, 200);
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card() })).status, 403);
  });

  test('the user list never includes the action token hash', async () => {
    db.put('users/pending@example.com', { email: 'pending@example.com', status: 'pending', actionTokenHash: 'abc' });
    const users = await (await call('GET', '/users/pending', { token: adminToken })).json();
    assert.equal(users.length, 1);
    assert.equal('actionTokenHash' in users[0], false);
  });
});

describe('access requests and emailed links', () => {
  const linkFrom = html => {
    const href = html.match(/href="([^"]*action=approve[^"]*)"/)[1].replace(/&amp;/g, '&');
    return new URL(href);
  };

  test('a request stores only the token hash and emails the admins once', async () => {
    const res = await call('POST', '/auth/request', { token: strangerToken });
    assert.deepEqual(await res.json(), { status: 'pending', emailSent: true });
    const stored = db.read('users/stranger@example.com');
    assert.equal(stored.status, 'pending');
    assert.match(stored.actionTokenHash, /^[0-9a-f]{64}$/);

    const token = linkFrom(mailer.sent[0].html).searchParams.get('token');
    assert.equal(hashToken(token), stored.actionTokenHash);
    assert.equal(JSON.stringify(stored).includes(token), false);
    assert.deepEqual(mailer.sent[0].bcc, ['admin@example.com']);
    assert.equal(mailer.sent[0].to, undefined);
    assert.equal(/<img/i.test(mailer.sent[0].html), false);
    assert.equal(stored.uid, 'uid-stranger@example.com');

    await call('POST', '/auth/request', { token: strangerToken });
    assert.equal(mailer.sent.length, 1);
  });

  test('a requester cannot set their own status', async () => {
    await call('POST', '/auth/request', { token: strangerToken, body: { status: 'approved' } });
    assert.equal(db.read('users/stranger@example.com').status, 'pending');
  });

  test('requests are rate limited', async () => {
    let last;
    for (let i = 0; i < 6; i++) last = await call('POST', '/auth/request', { token: strangerToken });
    assert.equal(last.status, 429);
  });

  test('opening the emailed link changes nothing, and the page is locked down', async () => {
    await call('POST', '/auth/request', { token: strangerToken });
    const link = linkFrom(mailer.sent[0].html);
    assert.equal(link.origin + link.pathname, 'https://api-efgn5mw6aq-uc.a.run.app/auth/email-action');
    const res = await call('GET', `/auth/email-action${link.search}`);
    assert.equal(res.status, 200);
    assert.equal(db.read('users/stranger@example.com').status, 'pending');
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(res.headers.get('content-security-policy'), /frame-ancestors 'none'/);
    assert.match(res.headers.get('content-security-policy'), /form-action 'self' https:\/\/gauerle\.github\.io;/);
    assert.equal(res.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.doesNotMatch(await res.text(), /<script/i);
  });

  test('a link opened after an admin approved on the admin page says it was handled', async () => {
    await call('POST', '/auth/request', { token: strangerToken });
    const params = Object.fromEntries(linkFrom(mailer.sent[0].html).searchParams);
    await call('POST', '/users/stranger@example.com/approve', { token: adminToken });
    const res = await call('POST', '/auth/email-action', { form: { ...params, action: 'deny' } });
    assert.match(res.headers.get('location'), /#notification=info$/);
    assert.equal(db.read('users/stranger@example.com').status, 'approved');
  });

  test('tries with other tokens do not use up a link', async () => {
    await call('POST', '/auth/request', { token: strangerToken });
    const params = Object.fromEntries(linkFrom(mailer.sent[0].html).searchParams);
    for (let i = 0; i < 25; i++) await call('POST', '/auth/email-action', { form: { ...params, token: 'b'.repeat(64) } });
    const res = await call('POST', '/auth/email-action', { form: params });
    assert.match(res.headers.get('location'), /#notification=approved$/);
  });

  test('the link page escapes what it shows', async () => {
    const res = await call('GET', `/auth/email-action?action=approve&email=${encodeURIComponent('"><svg onload=alert(1)>@x.com')}&token=${'a'.repeat(64)}`);
    assert.doesNotMatch(await res.text(), /<svg/);
  });

  test('confirming with the right token approves once; a second confirm does nothing more', async () => {
    await call('POST', '/auth/request', { token: strangerToken });
    const params = Object.fromEntries(linkFrom(mailer.sent[0].html).searchParams);

    const first = await call('POST', '/auth/email-action', { form: params });
    assert.equal(first.status, 303);
    assert.match(first.headers.get('location'), /#notification=approved$/);
    assert.equal(db.read('users/stranger@example.com').status, 'approved');
    assert.equal(db.read('users/stranger@example.com').actionTokenHash, undefined);
    assert.equal(mailer.sent.filter(m => m.to === 'stranger@example.com').length, 1);

    const second = await call('POST', '/auth/email-action', { form: params });
    assert.match(second.headers.get('location'), /#notification=info$/);
    assert.equal(mailer.sent.filter(m => m.to === 'stranger@example.com').length, 1);
  });

  test('a wrong, malformed or reused-for-another-user token is refused', async () => {
    await call('POST', '/auth/request', { token: strangerToken });
    const params = Object.fromEntries(linkFrom(mailer.sent[0].html).searchParams);
    for (const form of [
      { ...params, token: 'b'.repeat(64) },
      { ...params, token: 'not-hex' },
      { ...params, email: 'pending@example.com' },
      { ...params, action: 'delete' },
    ]) {
      const res = await call('POST', '/auth/email-action', { form });
      assert.match(res.headers.get('location'), /#notification=error$/, JSON.stringify(form));
    }
    assert.equal(db.read('users/stranger@example.com').status, 'pending');
    assert.equal(db.read('users/pending@example.com').status, 'pending');
  });

  test('a link older than a week, or with no request time, is refused', async () => {
    const token = 'c'.repeat(64);
    for (const requestedAt of [timestamp(Date.now() - 8 * 24 * 3600 * 1000), undefined]) {
      db.put('users/old@example.com', { status: 'pending', actionTokenHash: hashToken(token), ...(requestedAt ? { requestedAt } : {}) });
      const res = await call('POST', '/auth/email-action', { form: { action: 'approve', email: 'old@example.com', token } });
      assert.match(res.headers.get('location'), /#notification=error$/);
      assert.equal(db.read('users/old@example.com').status, 'pending');
    }
  });

  test('deny removes the request', async () => {
    await call('POST', '/auth/request', { token: strangerToken });
    const params = Object.fromEntries(linkFrom(mailer.sent[0].html).searchParams);
    await call('POST', '/auth/email-action', { form: { ...params, action: 'deny' } });
    assert.equal(db.read('users/stranger@example.com'), undefined);
  });

  test('the redirect after an action carries only a fixed notice type', async () => {
    const res = await call('POST', '/auth/email-action', { form: { action: 'approve', email: 'x@example.com', token: 'd'.repeat(64) } });
    assert.equal(res.headers.get('location'), 'https://gauerle.github.io/anking-globe/#notification=error');
  });
});

describe('input validation', () => {
  test('ids that could name a nested document are refused', async () => {
    db.put('cards/a/b/c', { name: 'nested' });
    for (const id of ['a%2Fb%2Fc', 'a%2F..%2Fb', 'x'.repeat(65), 'a.b']) {
      assert.equal((await call('DELETE', `/cards/${id}`, { token: editorToken })).status, 400, id);
      assert.equal((await call('PUT', `/groups/${id}`, { token: editorToken, body: { name: 'G' } })).status, 400, id);
    }
    assert.ok(db.read('cards/a/b/c'));
  });

  test('email paths must be a plain address', async () => {
    for (const email of ['a%2Fb%40c.com', 'not-an-email', '%40x.com']) {
      assert.equal((await call('POST', `/users/${email}/approve`, { token: adminToken })).status, 400, email);
    }
  });

  test('card photos must be a file in the cards folder', async () => {
    for (const image of [
      'https://storage.googleapis.com/test-bucket/cards/../../other-bucket/x.png',
      'https://storage.googleapis.com/test-bucket/cards/%2e%2e/x.png',
      'https://evil.example/x.png',
      'javascript:alert(1)',
      '..',
      '.',
      'a/b.png',
    ]) {
      assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image }) })).status, 400, image);
    }
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image: 'https://storage.googleapis.com/test-bucket/cards/1_a.png' }) })).status, 200);
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image: '1_a.png' }) })).status, 200);
  });

  test('card fields are type and size checked', async () => {
    for (const bad of [
      card({ name: '' }),
      card({ name: 'x'.repeat(121) }),
      card({ name: { $gt: '' } }),
      card({ lat: '' }),
      card({ lat: '12abc' }),
      card({ lat: 91 }),
      card({ lng: null }),
      card({ title: ['a'] }),
      [card()],
    ]) {
      assert.equal((await call('POST', '/cards', { token: editorToken, body: bad })).status, 400, JSON.stringify(bad));
    }
  });

  test('extra card fields are not stored', async () => {
    const res = await call('POST', '/cards', { token: editorToken, body: card({ createdBy: 'someone', __proto__: { admin: true }, status: 'approved' }) });
    const { id } = await res.json();
    const stored = db.read(`cards/${id}`);
    assert.equal(stored.createdBy, undefined);
    assert.equal(stored.status, undefined);
  });

  test('the public card list shows only public fields', async () => {
    db.put('cards/abc', { ...card(), image: '', secretNote: 'hidden', createdAt: 1 });
    const [listed] = await (await call('GET', '/cards')).json();
    assert.deepEqual(Object.keys(listed).sort(), ['id', 'image', 'lat', 'lng', 'location', 'name', 'title', 'university']);
  });

  test('group members must be card ids', async () => {
    for (const memberIds of [['a/b'], ['x'.repeat(65)], 'abc', [1]]) {
      assert.equal((await call('POST', '/groups', { token: editorToken, body: { name: 'G', memberIds } })).status, 400);
    }
    for (const color of ['red', '#12345', 'url(x)']) {
      assert.equal((await call('POST', '/groups', { token: editorToken, body: { name: 'G', color } })).status, 400);
    }
  });

  test('malformed JSON gets a plain 400', async () => {
    const res = await call('POST', '/cards', { token: editorToken, body: '{"name":' });
    assert.equal(res.status, 400);
    assert.deepEqual(await res.json(), { error: 'Bad request' });
  });

  test('an oversized body is refused', async () => {
    const res = await call('POST', '/cards', { token: editorToken, body: card({ name: 'x'.repeat(200 * 1024) }) });
    assert.equal(res.status, 413);
  });
});

describe('photo uploads', () => {
  const upload = (token = editorToken, data = `data:image/png;base64,${PNG.toString('base64')}`) =>
    call('POST', '/images/upload', { token, body: { filename: '../../evil name.svg.png', data } });

  test('a new photo is kept private under drafts/ with a random name and its sniffed type', async () => {
    const res = await upload();
    assert.equal(res.status, 200);
    const { image } = await res.json();
    assert.match(image, /^draft:[0-9a-f]{32}\.png$/);
    const name = image.slice('draft:'.length);
    const file = bucket.files.get(`drafts/${name}`);
    assert.equal(file.public, false);
    assert.equal(file.options.public, undefined);
    assert.equal(file.options.metadata.contentType, 'image/png');
    assert.equal(db.read(`uploads/${name}`).uid, 'uid-editor@example.com');
    assert.deepEqual(await (await call('GET', '/images', { token: editorToken })).json(), []);
  });

  test('saving a card publishes its draft photo', async () => {
    const { image } = await (await upload()).json();
    const name = image.slice('draft:'.length);
    const res = await call('POST', '/cards', { token: editorToken, body: card({ image }) });
    assert.equal(res.status, 200);
    const saved = await res.json();
    assert.equal(saved.image, `https://storage.googleapis.com/test-bucket/cards/${name}`);
    assert.equal(bucket.files.has(`drafts/${name}`), false);
    assert.equal(bucket.files.get(`cards/${name}`).public, true);
    assert.equal(db.read(`uploads/${name}`), undefined);
    assert.deepEqual(await (await call('GET', '/images', { token: editorToken })).json(), [name]);
  });

  test("an editor cannot publish someone else's draft, or one that does not exist", async () => {
    const { image } = await (await upload(adminToken)).json();
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image }) })).status, 400);
    assert.equal(bucket.files.get(`drafts/${image.slice(6)}`).public, false);
    const missing = `draft:${'0'.repeat(32)}.png`;
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image: missing }) })).status, 400);
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image: 'draft:../x.png' }) })).status, 400);
  });

  test('drafts nobody saved are removed after a day', async () => {
    const old = 'a'.repeat(32) + '.png';
    bucket.files.set(`drafts/${old}`, { buffer: PNG, options: {}, public: false });
    db.put(`uploads/${old}`, { uid: 'uid-editor@example.com', at: timestamp(Date.now() - 2 * 24 * 60 * 60 * 1000) });
    await upload();
    assert.equal(bucket.files.has(`drafts/${old}`), false);
    assert.equal(db.read(`uploads/${old}`), undefined);
  });

  test('anything that is not PNG, JPEG or WebP is refused, whatever its name says', async () => {
    for (const data of [Buffer.from('<svg onload=alert(1)>').toString('base64'), Buffer.from('<html>').toString('base64')]) {
      assert.equal((await upload(editorToken, data)).status, 400);
    }
    assert.equal((await upload(editorToken, 'not base64!!')).status, 400);
    assert.equal(bucket.files.size, 0);
  });

  test('a decoded photo over 5 MB is refused', async () => {
    const big = Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]);
    assert.equal((await upload(editorToken, big.toString('base64'))).status, 413);
  });
});

describe('accounts', () => {
  test('a record made by another Google account with the same email gives no access', async () => {
    db.put('users/editor@example.com', { email: 'editor@example.com', status: 'approved', uid: 'someone-else' });
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card() })).status, 403);
    assert.deepEqual(await (await call('POST', '/auth/check', { token: editorToken })).json(), { status: 'none' });
    assert.deepEqual(await (await call('POST', '/auth/request', { token: editorToken })).json(), { status: 'none' });
  });

  test('a record from before accounts were recorded takes the first account that uses it', async () => {
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card() })).status, 200);
    assert.equal(db.read('users/editor@example.com').uid, 'uid-editor@example.com');
  });

  test('when adminUids is set, an admin must match both email and account', async () => {
    db.put('config/settings', { adminEmails: ['admin@example.com'], adminUids: ['another-account'] });
    assert.equal((await call('GET', '/users/pending', { token: adminToken })).status, 403);
    db.put('config/settings', { adminEmails: ['admin@example.com'], adminUids: ['uid-admin@example.com'] });
    assert.equal((await call('GET', '/users/pending', { token: adminToken })).status, 200);
  });

  test('the audit log records the account as well as the email', async () => {
    await call('POST', '/cards', { token: editorToken, body: card() });
    const entry = [...db.store.entries()].find(([key]) => key.startsWith('auditLog/'))[1];
    assert.equal(entry.actor, 'editor@example.com');
    assert.equal(entry.actorUid, 'uid-editor@example.com');
  });
});

describe('geocoding', () => {
  let lookups;
  const fakeFetch = async url => {
    lookups.push({ url, at: Date.now() });
    return { ok: true, json: async () => [{ display_name: 'London', lat: '51.5', lon: '-0.12', address: { city: 'London' } }] };
  };
  beforeEach(async () => {
    lookups = [];
    await new Promise(resolve => server.close(resolve));
    await start({ fetch: fakeFetch, geocodeGapMs: 200 });
  });

  test('repeated searches are answered from the cache', async () => {
    for (const q of ['London', ' london ', 'LONDON']) {
      const res = await call('GET', `/geocode?q=${encodeURIComponent(q)}`, { token: editorToken });
      assert.equal((await res.json())[0].display_name, 'London');
    }
    assert.equal(lookups.length, 1);
  });

  test('lookups to the provider are spaced out, however many arrive at once', async () => {
    await Promise.all(['Paris', 'Rome', 'Oslo'].map(q => call('GET', `/geocode?q=${q}`, { token: editorToken })));
    assert.equal(lookups.length, 3);
    const times = lookups.map(l => l.at).sort((a, b) => a - b);
    assert.ok(times[1] - times[0] >= 190 && times[2] - times[1] >= 190, times.join(','));
  });

  test('queries shorter than three letters are refused', async () => {
    assert.equal((await call('GET', '/geocode?q=ab', { token: editorToken })).status, 400);
    assert.equal(lookups.length, 0);
  });
});

describe('public lists', () => {
  test('anonymous readers get a short-lived copy; a signed-in editor and any write refresh it', async () => {
    db.put('cards/aaa', card());
    assert.equal((await (await call('GET', '/cards')).json()).length, 1);
    db.put('cards/bbb', card());
    assert.equal((await (await call('GET', '/cards')).json()).length, 1);
    assert.equal((await (await call('GET', '/cards', { token: editorToken })).json()).length, 2);

    db.put('groups/g1', { name: 'A', color: '#000000', memberIds: [] });
    assert.equal((await (await call('GET', '/groups')).json()).length, 1);
    db.put('groups/g2', { name: 'B', color: '#000000', memberIds: [] });
    await call('POST', '/groups', { token: editorToken, body: { name: 'C' } });
    assert.equal((await (await call('GET', '/groups')).json()).length, 3);
  });

  test('a bogus token does not bypass the copy', async () => {
    db.put('cards/aaa', card());
    await call('GET', '/cards');
    db.put('cards/bbb', card());
    assert.equal((await (await call('GET', '/cards', { token: 'nonsense' })).json()).length, 1);
  });
});

describe('headers and CORS', () => {
  test('responses carry security headers and no framework banner', async () => {
    const res = await call('GET', '/cards');
    assert.equal(res.headers.get('x-powered-by'), null);
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.match(res.headers.get('content-security-policy'), /default-src 'none'/);
    assert.match(res.headers.get('strict-transport-security'), /max-age=/);
    assert.equal(res.headers.get('cache-control'), 'no-store');
  });

  test('only the site origin is allowed, and never with credentials', async () => {
    const ok = await call('GET', '/cards', { headers: { Origin: SITE_ORIGIN } });
    assert.equal(ok.headers.get('access-control-allow-origin'), SITE_ORIGIN);
    assert.equal(ok.headers.get('access-control-allow-credentials'), null);
    for (const origin of ['https://evil.example', 'http://localhost:5173', 'https://gauerle.github.io.evil.example', 'null']) {
      const res = await call('GET', '/cards', { headers: { Origin: origin } });
      assert.equal(res.headers.get('access-control-allow-origin'), null, origin);
    }
  });

  test('the local dev origins are allowed only in the emulator', async () => {
    await new Promise(resolve => server.close(resolve));
    await start({ emulator: true });
    const res = await call('GET', '/cards', { headers: { Origin: 'http://localhost:5173' } });
    assert.equal(res.headers.get('access-control-allow-origin'), 'http://localhost:5173');
  });

  test('unknown routes get a JSON 404', async () => {
    const res = await call('GET', '/admin');
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'Not found' });
  });
});

describe('limits and failures', () => {
  test('a photo from someone not signed in is refused before its body is read', async () => {
    const res = await call('POST', '/images/upload', { body: '{"data": not json' });
    assert.equal(res.status, 401);
  });

  test('a body the platform already read still has to fit', async () => {
    const outer = require('express')();
    outer.use(require('express').json({ limit: '50mb', verify: (req, _res, buffer) => (req.rawBody = buffer) }));
    outer.use(createApp({ auth, db, bucket, FieldValue, mailer, log: quietLog }));
    const wrapped = await new Promise(resolve => {
      const s = outer.listen(0, '127.0.0.1', () => resolve(s));
    });
    const post = (path, body) =>
      fetch(`http://127.0.0.1:${wrapped.address().port}${path}`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${editorToken}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
    try {
      assert.equal((await post('/cards', card({ pad: 'x'.repeat(200 * 1024) }))).status, 413);
      assert.equal((await post('/cards', card())).status, 200);
      const photo = Buffer.concat([PNG, Buffer.alloc(300 * 1024)]).toString('base64');
      assert.equal((await post('/images/upload', { data: photo })).status, 200);
    } finally {
      await new Promise(resolve => wrapped.close(resolve));
    }
  });

  test('only approved editors skip the short-lived public lists', async () => {
    await call('GET', '/cards');
    db.put('cards/abc', card());
    const count = async token => (await (await call('GET', '/cards', { token })).json()).length;
    assert.equal(await count(strangerToken), 0);
    assert.equal(await count(pendingToken), 0);
    assert.equal(await count(editorToken), 1);
  });

  test('a save that failed after its photo was published can be tried again', async () => {
    const { image } = await (await call('POST', '/images/upload', { token: editorToken, body: { data: PNG.toString('base64') } })).json();
    const collection = db.collection;
    db.collection = name => (name === 'cards' ? { ...collection(name), add: async () => { throw new Error('down'); } } : collection(name));
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image }) })).status, 500);
    db.collection = collection;
    assert.equal((await call('POST', '/cards', { token: editorToken, body: card({ image }) })).status, 200);
    assert.equal(db.read(`uploads/${image.slice(6)}`), undefined);
  });

  test('when the admin list cannot be read, nobody is treated as an admin or a stranger', async () => {
    const collection = db.collection;
    db.collection = name => (name === 'config' ? { doc: () => ({ get: async () => { throw new Error('down'); } }) } : collection(name));
    assert.deepEqual(await (await call('POST', '/auth/check', { token: adminToken })).json(), { status: 'error' });
    assert.equal((await call('POST', '/auth/request', { token: adminToken })).status, 500);
    assert.equal((await call('GET', '/users/pending', { token: adminToken })).status, 500);
    assert.equal((await call('DELETE', '/users/editor@example.com', { token: adminToken })).status, 500);
    assert.equal(db.read('users/admin@example.com'), undefined);
    assert.ok(db.read('users/editor@example.com'));
  });
});
