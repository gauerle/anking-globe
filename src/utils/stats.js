// Geocoded locations arrive in local spelling
const COUNTRY_ALIASES = { Brasil: 'Brazil', 'United States of America': 'United States' };

export function countryOf(member) {
  const last = member.location?.split(',').pop()?.trim();
  if (!last) return null;
  return COUNTRY_ALIASES[last] || last;
}

// A member's place with its country in English: "São Paulo, Brasil" -> "São Paulo, Brazil"
export function placeOf(member) {
  const parts = (member.location || '').split(',').map(part => part.trim());
  // Some cities share their region's name ("Berlin, Berlin, Germany"), which is said once
  return [...parts.slice(0, -1), countryOf(member)].filter((part, i, all) => part && part !== all[i - 1]).join(', ');
}

// "Phoenix, Arizona, United States" -> "Arizona"
export function stateOf(member) {
  if (countryOf(member) !== 'United States') return null;
  return member.location.split(',').at(-2)?.trim() || null;
}

export const STAGES = ['Students', 'Residents', 'Graduates', 'Other'];

// Titles are free text ("MS-2", "Internal Medicine PGY-1", "MD '26")
export function stageOf(title = '') {
  if (/\bpg-?y|\b(resident|residency|intern|fellow)\b/i.test(title)) return 'Residents';
  if (/\bo?ms-?\s?\d|\bstudent\b|'\d\d\b/i.test(title)) return 'Students';
  if (/\b(md|do|mbbs|graduate|physician)\b/i.test(title)) return 'Graduates';
  return 'Other';
}

// [[key, count], ...] sorted by count, then name
export function tally(members, keyOf) {
  const counts = new Map();
  for (const member of members) {
    const key = keyOf(member);
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// Mean position on the sphere, so groups that span the antimeridian stay correct
export function centroid(members) {
  let x = 0, y = 0, z = 0;
  for (const { lat, lng } of members) {
    const phi = (lat * Math.PI) / 180;
    const theta = (lng * Math.PI) / 180;
    x += Math.cos(phi) * Math.cos(theta);
    y += Math.cos(phi) * Math.sin(theta);
    z += Math.sin(phi);
  }
  return {
    lat: (Math.atan2(z, Math.hypot(x, y)) * 180) / Math.PI,
    lng: (Math.atan2(y, x) * 180) / Math.PI,
  };
}

export function initials(name) {
  const words = (name || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return '?';
  const last = words.length > 1 ? words[words.length - 1][0] : '';
  return (words[0][0] + last).toUpperCase();
}

// A team's name without a year at its end ("... - 2026", "... \u2022 2026 Team"), so labels stay evergreen
export function teamLabel(name = '') {
  return name.replace(/\s*[-\u2013\u2014\u2022\u00B7|,:]?\s*\(?20\d{2}\)?(\s+team)?\s*$/i, '') || name;
}
