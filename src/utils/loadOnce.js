// A new deploy removes the old build's files, so a file that fails to load gets one page reload to
// pick up the new build. If it still fails after that, the error reaches the caller.
const PREFIX = 'anking-globe-reloaded:';

export async function loadOrReload(name, load, { storage, reload }) {
  const key = PREFIX + name;
  try {
    const loaded = await load();
    try {
      storage().removeItem(key);
    } catch {
      // Storage can be blocked, and then nothing was saved either
    }
    return loaded;
  } catch (error) {
    try {
      if (storage().getItem(key)) throw error;
      storage().setItem(key, '1');
    } catch {
      // Already reloaded once, or there is nowhere to note a reload, so a reload could repeat forever
      throw error;
    }
    reload();
    return new Promise(() => {});
  }
}
