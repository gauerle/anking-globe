// The last team the API returned, kept so a repeat visit shows it at once while a fresh copy loads.
// Storage can be blocked (for example inside an embed), so every step is optional.

const PREFIX = 'anking-globe-cache:';

export function readCache(key, clean) {
  try {
    const saved = localStorage.getItem(PREFIX + key);
    return saved ? clean(JSON.parse(saved)) : null;
  } catch {
    return null;
  }
}

export function writeCache(key, value) {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
  } catch {
    // Kept for this visit only
  }
}
