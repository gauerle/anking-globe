// API configuration for Firebase backend

const API_BASE = 'https://api-efgn5mw6aq-uc.a.run.app';
const PHOTOS = 'https://storage.googleapis.com/anking-globe.firebasestorage.app/cards/';

// A photo is a file in the cards folder, given as its name or its full address. Anything else is dropped.
export function getImageUrl(image) {
  if (typeof image !== 'string' || !image) return '';
  if (image.startsWith(PHOTOS)) return image;
  return /^[\w.-]+$/.test(image) ? PHOTOS + image : '';
}

const text = value => (typeof value === 'string' ? value : '');

// What the API returns is public input. Malformed cards are dropped and every field gets its expected type.
export function cleanCards(cards) {
  return (Array.isArray(cards) ? cards : [])
    .filter(card => card && typeof card.id === 'string' && text(card.name).trim())
    .filter(card => Number.isFinite(card.lat) && Number.isFinite(card.lng) && Math.abs(card.lat) <= 90 && Math.abs(card.lng) <= 180)
    .map(card => ({
      ...card,
      title: text(card.title),
      university: text(card.university),
      location: text(card.location),
      image: text(card.image),
    }));
}

export function cleanGroups(groups) {
  return (Array.isArray(groups) ? groups : [])
    .filter(group => group && typeof group.id === 'string' && text(group.name).trim())
    .map(group => ({
      ...group,
      memberIds: (Array.isArray(group.memberIds) ? group.memberIds : []).filter(id => typeof id === 'string'),
    }));
}

export async function fetchCards() {
  const response = await fetch(`${API_BASE}/cards`);
  if (!response.ok) throw new Error('Failed to fetch cards');
  return cleanCards(await response.json());
}

export { API_BASE };
