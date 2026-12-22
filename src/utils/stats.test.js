import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { countryName } from './countries.js';
import { countryOf, stageOf, tally, centroid, initials, teamLabel } from './stats.js';

test('countryOf takes the last part of the location', () => {
  assert.equal(countryOf({ location: 'Houston, Texas, United States' }), 'United States');
  assert.equal(countryOf({ location: 'São Paulo, Brasil' }), 'Brazil');
  assert.equal(countryOf({}), null);
  assert.equal(countryOf({ location: 'Boston, MA, ' }), null);
});

test('spellings of one country count as one', () => {
  for (const [location, country] of [
    ['Boston, MA, USA', 'United States'],
    ['Leeds, UK', 'United Kingdom'],
    ['Edinburgh, Scotland', 'United Kingdom'],
    ['München, Deutschland', 'Germany'],
    ['Istanbul, Türkiye', 'Turkey'],
    ['Santo Domingo, Dominican Republic', 'Dominican Republic'],
  ]) {
    assert.equal(countryOf({ location }), country, location);
  }
});

test('every shortened name in the map data is brought to the full one', () => {
  const names = JSON.parse(readFileSync(new URL('../../public/countries.json', import.meta.url))).map(country => countryName(country.name));
  assert.equal(new Set(names).size, names.length);
  for (const name of ['Dominican Republic', 'Democratic Republic of the Congo', 'Bosnia and Herzegovina', 'North Macedonia', 'South Sudan']) {
    assert.ok(names.includes(name), name);
  }
});

test('stageOf sorts the titles in the live roster', () => {
  const expected = {
    'MS-2': 'Students',
    MS1: 'Students',
    'OMS-2': 'Students',
    'OMS-III': 'Students',
    'MS-IV': 'Students',
    M4: 'Students',
    'MD/PhD Candidate': 'Students',
    'MS in Biology': 'Other',
    'M.D.': 'Graduates',
    "MD '26": 'Students',
    'Internal Medicine PGY-1': 'Residents',
    'Internal Medicine PG-Y1': 'Residents',
    'PGY-1 KU-Wichita': 'Residents',
    'Med/Peds Resident': 'Residents',
    'Medical Intern': 'Residents',
    MD: 'Graduates',
    'Medical School Graduate': 'Graduates',
    'Internal Medicine': 'Other',
    G1: 'Other',
    '': 'Other',
  };
  for (const [title, stage] of Object.entries(expected)) {
    assert.equal(stageOf(title), stage, title);
  }
});

test('tally counts and sorts, skipping empty keys', () => {
  const members = [{ c: 'A' }, { c: 'B' }, { c: 'B' }, { c: null }];
  assert.deepEqual(tally(members, m => m.c), [['B', 2], ['A', 1]]);
});

test('centroid handles the antimeridian', () => {
  const { lat, lng } = centroid([{ lat: 0, lng: 179 }, { lat: 0, lng: -179 }]);
  assert.ok(Math.abs(lat) < 1e-9);
  assert.ok(Math.abs(Math.abs(lng) - 180) < 1e-9);
});

test('initials', () => {
  assert.equal(initials('Mujeeb Mohammed'), 'MM');
  assert.equal(initials('Cher'), 'C');
  assert.equal(initials(''), '?');
});

test('teamLabel drops a year at the end of a team name', () => {
  assert.equal(teamLabel('AnKing Illustrators - 2026'), 'AnKing Illustrators');
  assert.equal(teamLabel('AnKing Step Deck Maintainers \u2022 2026 Team'), 'AnKing Step Deck Maintainers');
  assert.equal(teamLabel('ABIM Deck'), 'ABIM Deck');
  assert.equal(teamLabel('2026 Team'), '2026 Team');
});
