import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { closeVite, openAdminPage, picture, signedInUser, signInAs } from '../test/adminPage.js';

after(closeVite);

const grace = { id: 'g1', name: 'Grace', title: 'Editor', university: 'Yale', location: 'New Haven, CT, USA', lat: 41.31, lng: -72.92, image: 'grace.jpg' };

async function fillNewMember(page) {
  await page.type('Name', 'Alan');
  await page.type('Location', 'London, UK');
  await page.type('Latitude', '51.5');
  await page.type('Longitude', '-0.12');
}

test('saving a new member sends the card, lists it and empties the form', async t => {
  const page = await openAdminPage(t, { cards: [grace] });
  await fillNewMember(page);
  await page.click('button', 'Add Member');

  const [request, ...more] = page.api.sent('POST', '/cards');
  assert.equal(more.length, 0);
  assert.equal(request.token, 'Bearer token-ada');
  assert.deepEqual(request.body, { name: 'Alan', title: '', university: '', location: 'London, UK', lat: 51.5, lng: -0.12, image: '' });
  // Both are listed; their order is not this test's concern
  assert.deepEqual(page.names().sort(), ['Alan', 'Grace']);
  assert.equal(page.field('Name').value, '');
  assert.equal(page.field('Latitude').value, '');
  assert.deepEqual(page.alerts, []);
});

test('saving an edited member updates that card and keeps its star colour', async t => {
  const page = await openAdminPage(t, { cards: [{ ...grace, starColor: '#ff0000' }] });
  await page.click('button', 'Edit');
  assert.equal(page.field('Name').value, 'Grace');
  await page.type('Name', 'Grace H.');
  await page.click('button', 'Update');

  const { id, ...fields } = grace;
  const [request] = page.api.sent('PUT', `/cards/${id}`);
  assert.equal(request.token, 'Bearer token-ada');
  assert.deepEqual(request.body, { ...fields, name: 'Grace H.', starColor: '#ff0000' });
  assert.equal(page.api.sent('POST', '/cards').length, 0);
  assert.deepEqual(page.names(), ['Grace H.']);
  page.find('h2', 'Add New Member');
});

test('a refused save shows the reason and keeps what was typed', async t => {
  const page = await openAdminPage(t);
  page.api.refuse['POST /cards'] = [400, { error: 'Name is too long' }];
  await fillNewMember(page);
  await page.click('button', 'Add Member');

  assert.deepEqual(page.alerts, ['Name is too long']);
  assert.equal(page.field('Name').value, 'Alan');
  assert.deepEqual(page.names(), []);
  assert.equal(page.find('button[type=submit]').disabled, false);
});

test('an uploaded photo is shrunk, previewed from the local copy and published with the card', async t => {
  const page = await openAdminPage(t);
  await fillNewMember(page);
  await page.choosePhoto(picture(2000, 1000));

  const shrunk = 'data:image/jpeg;base64,640x320';
  const [upload] = page.api.sent('POST', '/images/upload');
  assert.equal(upload.token, 'Bearer token-ada');
  assert.deepEqual(upload.body, { data: shrunk });
  assert.equal(page.find('.image-preview img').getAttribute('src'), shrunk);
  assert.equal(page.field('Profile Image').value, 'draft:new-photo');

  await page.click('button', 'Add Member');
  assert.equal(page.api.sent('POST', '/cards')[0].body.image, 'draft:new-photo');
  const choices = [...page.field('Profile Image').options].map(option => option.value);
  assert.deepEqual(choices, ['', 'new-photo.jpg']);
});

test('a small photo is not enlarged', async t => {
  const page = await openAdminPage(t);
  await page.choosePhoto(picture(300, 200));
  assert.deepEqual(page.api.sent('POST', '/images/upload')[0].body, { data: 'data:image/jpeg;base64,300x200' });
});

test('a file that is not a PNG, JPG or WebP is not uploaded', async t => {
  const page = await openAdminPage(t);
  await page.choosePhoto(picture(300, 200, 'image/gif'));

  assert.deepEqual(page.alerts, ['Please select a PNG, JPG, or WebP image.']);
  assert.equal(page.api.sent('POST', '/images/upload').length, 0);
});

test('a refused upload shows the reason and keeps the current photo', async t => {
  const page = await openAdminPage(t, { cards: [grace], images: ['grace.jpg'] });
  page.api.refuse['POST /images/upload'] = [429, { error: 'Too many uploads' }];
  await page.click('button', 'Edit');
  await page.choosePhoto(picture(300, 200));

  assert.deepEqual(page.alerts, ['Too many uploads']);
  assert.equal(page.field('Profile Image').value, 'grace.jpg');
  assert.equal(page.find('.image-input-row button', 'Upload').disabled, false);
});

test('signing out returns to the sign-in screen', async t => {
  const page = await openAdminPage(t, { cards: [grace] });
  page.find('h1', 'Member Management');
  await page.click('button', 'Sign Out');

  assert.equal(signedInUser(), null);
  page.find('h1', 'Admin Access');
  assert.doesNotMatch(page.text(), /Grace|ada/);
});

test('the next account to sign in does not see what the last one was editing', async t => {
  const page = await openAdminPage(t, { cards: [grace] });
  await page.click('button', 'Edit');
  await page.choosePhoto(picture(300, 200));
  assert.equal(page.field('Profile Image').value, 'draft:new-photo');
  await page.click('button', 'Sign Out');
  await signInAs('bob');

  page.find('.admin-user span', 'bob');
  page.find('h2', 'Add New Member');
  assert.equal(page.field('Name').value, '');
  assert.equal(page.field('Profile Image').value, '');
  assert.equal(page.api.requests.at(-1).token, 'Bearer token-bob');
});
