// Runs the real admin page in jsdom, with stand-ins for what it reaches outside itself:
// the Firebase sign-in library, the API behind fetch, and the browser's image tools.
import { JSDOM } from 'jsdom';
import { createServer } from 'vite';

const API = 'https://api-efgn5mw6aq-uc.a.run.app';
const PHOTOS = 'https://storage.googleapis.com/anking-globe.firebasestorage.app/cards/';

const { window } = new JSDOM('<!doctype html><html><body></body></html>', { url: 'https://site.example/anking-globe/' });
const define = (name, value) => Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
define('window', window);
define('document', window.document);
define('navigator', window.navigator);
define('IS_REACT_ACT_ENVIRONMENT', true);

// React looks for the browser as it loads, so it is imported only now
const { createElement, act } = await import('react');
const { createRoot } = await import('react-dom/client');

// ---- Firebase sign-in. src/config/firebase.js itself is the real one. ----

const listeners = new Set();
const auth = { currentUser: null };
const setUser = user => {
  auth.currentUser = user;
  for (const listener of listeners) listener(user);
};

define('__fakeFirebase', {
  initializeApp: () => ({}),
  getAuth: () => auth,
  GoogleAuthProvider: class {},
  signInWithPopup: async () => {
    throw new Error('not faked: signInWithPopup');
  },
  getRedirectResult: async () => null,
  signOut: async () => setUser(null),
  onAuthStateChanged: (_auth, listener) => {
    listeners.add(listener);
    listener(auth.currentUser);
    return () => listeners.delete(listener);
  },
});

const fakeFirebase = {
  name: 'fake-firebase',
  enforce: 'pre',
  resolveId: id => (id === 'firebase/app' || id === 'firebase/auth' ? `\0fake:${id}` : null),
  load(id) {
    if (!id.startsWith('\0fake:')) return null;
    const names = id.endsWith('/app')
      ? ['initializeApp']
      : ['getAuth', 'GoogleAuthProvider', 'signInWithPopup', 'getRedirectResult', 'signOut', 'onAuthStateChanged'];
    return names.map(name => `export const ${name} = globalThis.__fakeFirebase.${name};`).join('\n');
  },
};

export const user = name => ({
  uid: `uid-${name}`,
  email: `${name}@example.com`,
  displayName: name,
  photoURL: null,
  getIdToken: async () => `token-${name}`,
});

// Who Firebase itself has signed in, which is what a reload of the page would find
export const signedInUser = () => auth.currentUser;

export const signInAs = name => settle(() => setUser(user(name)));

// ---- The API. Holds cards in memory and keeps every request for the tests to read. ----

const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function createApi({ cards = [], images = [] } = {}) {
  const api = {
    cards: [...cards],
    images: [...images],
    requests: [],
    refuse: {}, // 'POST /cards': [status, body] answers that request with an error
    sent: (method, path) => api.requests.filter(r => r.method === method && r.path === path),
  };

  api.fetch = async (url, { method = 'GET', headers = {}, body } = {}) => {
    if (method === 'HEAD' && url.startsWith(PHOTOS)) return new Response(null, { headers: { 'content-length': '1000' } });
    const { origin, pathname, search } = new URL(url);
    if (origin !== API) throw new Error(`Unexpected request: ${method} ${url}`);
    const path = pathname + search;
    const data = body && JSON.parse(body);
    api.requests.push({ method, path, body: data, token: headers.Authorization });

    const route = `${method} ${path}`;
    if (api.refuse[route]) return json(api.refuse[route][1], api.refuse[route][0]);
    if (route === 'POST /auth/check') return json({ status: 'approved', isAdmin: false });
    if (route === 'GET /cards') return json(api.cards);
    if (route === 'GET /images') return json(api.images);
    if (route === 'GET /groups') return json([]);
    if (route === 'POST /images/upload') return json({ image: 'draft:new-photo' });
    if (route === 'POST /cards') {
      const card = { id: `card-${api.cards.length + 1}`, ...data, image: publish(data.image) };
      api.cards.push(card);
      return json(card);
    }
    const existing = method === 'PUT' && api.cards.find(card => path === `/cards/${card.id}`);
    if (existing) return json(Object.assign(existing, data, { image: publish(data.image) }));
    throw new Error(`Unexpected request: ${route}`);
  };

  // Saving a card moves its uploaded draft into the public photo folder
  const publish = image => {
    if (!image.startsWith('draft:')) return image;
    const name = `${image.slice('draft:'.length)}.jpg`;
    api.images.push(name);
    return name;
  };
  return api;
}

// ---- The browser's image tools, which jsdom does not have. ----

// A picture file that decodes to the given size
export const picture = (width, height, type = 'image/png') => Object.assign(new window.File(['x'], 'me', { type }), { width, height });

define('createImageBitmap', async ({ width, height }) => ({ width, height, close() {} }));
window.HTMLCanvasElement.prototype.getContext = () => ({ fillRect() {}, drawImage() {} });
// The "photo" a canvas gives names its own size, so tests can see how far it was shrunk
window.HTMLCanvasElement.prototype.toDataURL = function (type) {
  return `data:${type};base64,${this.width}x${this.height}`;
};

// ---- The page. ----

const vite = await createServer({
  logLevel: 'error',
  appType: 'custom',
  server: { middlewareMode: true, hmr: false, ws: false, watch: null },
  optimizeDeps: { noDiscovery: true, include: [] },
  // Without this Vite hands firebase imports straight to Node and the real library loads
  ssr: { noExternal: ['firebase'] },
  plugins: [fakeFirebase],
});
const { default: AdminPage } = await vite.ssrLoadModule('/src/components/AdminPage.jsx');

export const closeVite = () => vite.close();

// Does something, then lets every request and update it set off finish
export async function settle(action = () => {}) {
  await act(async () => action());
  for (let i = 0; i < 5; i++) await act(() => new Promise(resolve => setTimeout(resolve, 0)));
}

// Opens the page signed in as Ada, an approved editor. It is closed again when the test ends.
export async function openAdminPage(t, data) {
  const api = createApi(data);
  const alerts = [];
  define('fetch', api.fetch);
  define('alert', message => alerts.push(message));

  const container = document.body.appendChild(document.createElement('div'));
  const root = createRoot(container);
  t.after(async () => {
    await act(async () => root.unmount());
    container.remove();
    auth.currentUser = null;
  });
  auth.currentUser = user('ada');
  await settle(() => root.render(createElement(AdminPage, { onBack() {} })));

  const find = (selector, text) => {
    const found = [...container.querySelectorAll(selector)].filter(el => text === undefined || el.textContent.trim() === text);
    if (found.length !== 1) throw new Error(`Expected one ${selector} ${text ?? ''}, found ${found.length}`);
    return found[0];
  };
  // The input or list under a form label such as "Name *"
  const field = label => {
    const group = [...container.querySelectorAll('.form-group')].find(el => el.querySelector('label').textContent.startsWith(label));
    if (!group) throw new Error(`No field "${label}"`);
    return group.querySelector('select, input');
  };
  const type = (label, value) =>
    settle(() => {
      const input = field(label);
      // Set as a browser does, past React's own tracking of the value
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set.call(input, value);
      input.dispatchEvent(new window.Event('input', { bubbles: true }));
    });

  return {
    api,
    alerts,
    find,
    field,
    type,
    text: () => container.textContent,
    names: () => [...container.querySelectorAll('td.name-cell')].map(el => el.textContent),
    click: (selector, text) => settle(() => find(selector, text).click()),
    choosePhoto: file =>
      settle(() => {
        const input = find('input[type=file]');
        Object.defineProperty(input, 'files', { value: [file], configurable: true });
        input.dispatchEvent(new window.Event('change', { bubbles: true }));
      }),
  };
}
