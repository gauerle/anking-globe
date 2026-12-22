// The admin page's forms: what an empty one holds, whether one has unsaved changes,
// and how a member's coordinates follow the location text.

export const EMPTY_MEMBER = { name: '', title: '', university: '', location: '', lat: '', lng: '', image: '' };
export const EMPTY_GROUP = { name: '', color: '#9333ea', memberIds: [] };

// Ticking a member off and on again changes the order of the ids, which is not an edit
const comparable = value => (Array.isArray(value) ? [...value].sort().join() : value);

export function hasChanges(form, saved) {
  return Object.keys(saved).some(field => comparable(form[field]) !== comparable(saved[field]));
}

// `place` is the last location known to match its coordinates: the saved one, or a search result.
// Typing a different location clears coordinates that came from it, so a card never names one
// place while its pin stands in another. Typing the old location again brings them back.
// Coordinates entered by hand are left alone.
export function changeLocation(form, place, location) {
  const next = { ...form, location };
  const same = location.trim() === place.location.trim();
  if (same && !form.lat && !form.lng) return { ...next, lat: place.lat, lng: place.lng };
  if (!same && form.lat === place.lat && form.lng === place.lng) return { ...next, lat: '', lng: '' };
  return next;
}
