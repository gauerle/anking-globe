// API configuration for Firebase backend

const API_BASE = 'https://api-efgn5mw6aq-uc.a.run.app';
const PHOTOS = 'https://storage.googleapis.com/anking-globe.firebasestorage.app/cards/';

// A photo's file name: letters, digits, dot, dash and underscore, but never "." or ".."
const PHOTO_NAME = /^(?!\.{1,2}$)[\w.-]{1,200}$/;

// A photo is a file in the cards folder, given as its name or its full address. Anything else is dropped.
export function getImageUrl(image) {
  if (typeof image !== 'string' || !image) return '';
  const name = image.startsWith(PHOTOS) ? image.slice(PHOTOS.length) : image;
  return PHOTO_NAME.test(name) ? PHOTOS + name : '';
}

// A Google account photo, or nothing. Other addresses could log who views them.
export function getAvatarUrl(picture) {
  if (typeof picture !== 'string' || picture.length > 1000) return '';
  try {
    const url = new URL(picture);
    return url.protocol === 'https:' && /(^|\.)googleusercontent\.com$/.test(url.hostname) ? url.href : '';
  } catch {
    return '';
  }
}

// The users an admin sees, with every field in its expected type
export function cleanUsers(users) {
  return (Array.isArray(users) ? users : [])
    .filter(user => user && typeof user.email === 'string')
    .map(user => ({
      email: user.email,
      username: text(user.username),
      picture: getAvatarUrl(user.picture),
    }));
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
