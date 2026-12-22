// In-memory stand-ins for the parts of Firebase the API uses, so tests touch no real project.

const SERVER_TIME = Symbol('serverTimestamp');
const DELETE = Symbol('delete');
const ARRAY_REMOVE = Symbol('arrayRemove');

const FieldValue = {
  serverTimestamp: () => ({ [SERVER_TIME]: true }),
  delete: () => ({ [DELETE]: true }),
  arrayRemove: (...items) => ({ [ARRAY_REMOVE]: items }),
};

const timestamp = ms => ({ toMillis: () => ms });

// Deep copy that keeps timestamps as they are
function clone(value) {
  if (Array.isArray(value)) return value.map(clone);
  if (value && typeof value === 'object' && typeof value.toMillis !== 'function') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, clone(v)]));
  }
  return value;
}

function resolve(value, previous) {
  if (value && value[SERVER_TIME]) return timestamp(Date.now());
  if (value && value[ARRAY_REMOVE]) return (Array.isArray(previous) ? previous : []).filter(x => !value[ARRAY_REMOVE].includes(x));
  return value;
}

function createDb() {
  const store = new Map(); // "collection/id" -> data
  let counter = 0;

  const snapshot = (ref, data) => ({
    id: ref.id,
    ref,
    exists: data !== undefined,
    data: () => (data === undefined ? undefined : clone(data)),
  });

  const docRef = (collection, id) => {
    const key = `${collection}/${id}`;
    const ref = {
      id,
      path: key,
      async get() {
        return snapshot(ref, store.get(key));
      },
      async set(data) {
        const out = {};
        for (const [k, v] of Object.entries(data)) out[k] = resolve(v);
        store.set(key, out);
      },
      async create(data) {
        if (store.has(key)) throw Object.assign(new Error('already exists'), { code: 6 });
        await ref.set(data);
      },
      async update(data) {
        const current = store.get(key);
        if (!current) throw Object.assign(new Error('not found'), { code: 5 });
        const next = { ...current };
        for (const [k, v] of Object.entries(data)) {
          if (v && v[DELETE]) delete next[k];
          else next[k] = resolve(v, current[k]);
        }
        store.set(key, next);
      },
      async delete() {
        store.delete(key);
      },
    };
    return ref;
  };

  const query = (collection, filters = [], order = null, max = Infinity) => ({
    where: (field, op, value) => query(collection, [...filters, { field, op, value }], order, max),
    orderBy: field => query(collection, filters, field, max),
    limit: n => query(collection, filters, order, n),
    async get() {
      let docs = [...store.entries()]
        .filter(([key]) => key.startsWith(`${collection}/`) && !key.slice(collection.length + 1).includes('/'))
        .map(([key, data]) => snapshot(docRef(collection, key.slice(collection.length + 1)), data))
        .filter(doc =>
          filters.every(({ field, op, value }) => {
            const v = doc.data()[field];
            if (op === '==') return v === value;
            if (op === 'in') return value.includes(v);
            if (op === 'array-contains') return Array.isArray(v) && v.includes(value);
            if (op === '<') return v?.toMillis?.() < value.getTime();
            throw new Error(`fake: unsupported op ${op}`);
          })
        );
      if (order) docs.sort((a, b) => String(a.data()[order]).localeCompare(String(b.data()[order])));
      docs = docs.slice(0, max);
      return { docs, empty: docs.length === 0, size: docs.length };
    },
  });

  const db = {
    store,
    collection: name => ({
      ...query(name),
      doc: id => docRef(name, id),
      async add(data) {
        const ref = docRef(name, `doc${String(++counter).padStart(17, '0')}`);
        await ref.set(data);
        return ref;
      },
    }),
    batch() {
      const ops = [];
      return {
        update: (ref, data) => ops.push(() => ref.update(data)),
        delete: ref => ops.push(() => ref.delete()),
        async commit() {
          for (const op of ops) await op();
        },
      };
    },
    async runTransaction(fn) {
      const ops = [];
      const result = await fn({
        get: ref => ref.get(),
        update: (ref, data) => ops.push(() => ref.update(data)),
        delete: ref => ops.push(() => ref.delete()),
        set: (ref, data) => ops.push(() => ref.set(data)),
      });
      for (const op of ops) await op();
      return result;
    },
    // Test helpers
    put: (path, data) => store.set(path, clone(data)),
    read: path => (store.has(path) ? clone(store.get(path)) : undefined),
  };
  return db;
}

// Tokens map to the claims verifyIdToken would return
function createAuth() {
  const tokens = new Map();
  return {
    tokens,
    calls: [],
    async verifyIdToken(token, checkRevoked) {
      this.calls.push({ token, checkRevoked });
      const claims = tokens.get(token);
      if (!claims) throw new Error('invalid token');
      return claims;
    },
    // Registers a Google user and returns their bearer token
    google(email, extra = {}) {
      const token = `tok-${tokens.size + 1}-${email}`;
      tokens.set(token, {
        uid: `uid-${email}`,
        email,
        email_verified: true,
        name: extra.name ?? email.split('@')[0],
        picture: extra.picture ?? 'https://lh3.googleusercontent.com/a/photo',
        firebase: { sign_in_provider: 'google.com' },
        ...extra,
      });
      return token;
    },
  };
}

function createBucket() {
  const files = new Map();
  return {
    name: 'test-bucket',
    files,
    file: name => ({
      name,
      async save(buffer, options) {
        files.set(name, { buffer, options, public: false });
      },
      async makePublic() {
        if (!files.has(name)) throw Object.assign(new Error('No such object'), { code: 404 });
        files.get(name).public = true;
      },
      async delete(options = {}) {
        if (!files.has(name) && !options.ignoreNotFound) throw Object.assign(new Error('No such object'), { code: 404 });
        files.delete(name);
      },
      async move(destination) {
        if (!files.has(name)) throw Object.assign(new Error('No such object'), { code: 404 });
        files.set(destination, files.get(name));
        files.delete(name);
      },
    }),
    async getFiles({ prefix }) {
      return [[...files.keys()].filter(n => n.startsWith(prefix)).map(name => ({ name }))];
    },
  };
}

function createMailer() {
  return {
    sent: [],
    async send(message) {
      this.sent.push(message);
      return true;
    },
  };
}

const quietLog = { log() {}, error() {} };

module.exports = { FieldValue, createDb, createAuth, createBucket, createMailer, quietLog, timestamp };
