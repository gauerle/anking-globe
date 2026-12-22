// The API as an Express app. Firebase, storage and mail are passed in, so tests can run it against fakes.
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const crypto = require('crypto');

const SITE_URL = 'https://gauerle.github.io/anking-globe/';
// This API's public address, the same one the site calls
const API_URL = 'https://api-efgn5mw6aq-uc.a.run.app';
const SITE_ORIGIN = 'https://gauerle.github.io';
const DEV_ORIGINS = ['http://localhost:5173', 'http://localhost:3000'];

const WEEK = 7 * 24 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;
const MAX_PHOTO_BYTES = 5 * 1024 * 1024;
// Public lists are kept this long in each instance's memory, so page views do not each read the database
const LIST_TTL = 30 * 1000;

// Firestore auto ids are 20 letters and digits
const DOC_ID = /^[A-Za-z0-9]{1,64}$/;
// A photo's file name: letters, digits, dot, dash and underscore, but never "." or ".."
const PHOTO_NAME = /^(?!\.{1,2}$)[\w.-]{1,200}$/;
const EMAIL = /^[^\s@/\\]{1,64}@[^\s@/\\]{1,190}\.[^\s@/\\]{1,63}$/;
const TOKEN = /^[0-9a-f]{64}$/;
// An uploaded photo waits under drafts/ with a random name until a saved card uses it
const DRAFT_REF = /^draft:[0-9a-f]{32}\.(png|jpg|webp)$/;
const PHOTO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp' };

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function hashToken(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

const isText = (value, max) => typeof value === 'string' && value.length <= max;

// A coordinate given as a number or a numeric string; anything else is NaN
function toNumber(value) {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim()) return Number(value);
  return NaN;
}

function isEmail(value) {
  return typeof value === 'string' && value.length <= 254 && EMAIL.test(value);
}

function createApp({
  auth,
  db,
  bucket,
  FieldValue,
  mailer,
  emulator = false,
  log = console,
  fetch: fetchImpl = globalThis.fetch,
  geocodeGapMs = 1100,
}) {
  const app = express();
  // The bucket is looked up on first use, since deploy tooling loads this file without one
  const getBucket = typeof bucket === 'function' ? bucket : () => bucket;
  const photosUrl = () => `https://storage.googleapis.com/${getBucket().name}/cards/`;

  app.disable('x-powered-by');

  // The API answers JSON only, so nothing it sends may run as a page, be framed or be cached by a proxy
  app.use(
    helmet({
      contentSecurityPolicy: {
        useDefaults: false,
        directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"], baseUri: ["'none'"], formAction: ["'none'"] },
      },
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      referrerPolicy: { policy: 'no-referrer' },
    })
  );
  app.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Exact origin match only. The API takes a bearer token, never cookies, so credentials stay off.
  app.use(
    cors({
      origin: emulator ? [SITE_ORIGIN, ...DEV_ORIGINS] : [SITE_ORIGIN],
      methods: ['GET', 'POST', 'PUT', 'DELETE'],
      allowedHeaders: ['Content-Type', 'Authorization'],
      maxAge: 600,
    })
  );

  // Only the photo upload needs a large body, and its route reads it after checking who sent it.
  // Cloud Functions may have read the body already (rawBody), so its size is checked here as well.
  const SMALL_BODY = 100 * 1024;
  const PHOTO_BODY = 8 * 1024 * 1024;
  const smallBody = express.json({ limit: SMALL_BODY });
  const photoBody = express.json({ limit: PHOTO_BODY });
  app.use((req, res, next) => {
    const isUpload = /^\/images\/upload\/?$/i.test(req.path);
    const size = Math.max(Number(req.headers['content-length']) || 0, req.rawBody?.length || 0);
    if (size > (isUpload ? PHOTO_BODY : SMALL_BODY)) return res.status(413).json({ error: 'Request too large' });
    return isUpload ? next() : smallBody(req, res, next);
  });

  // ============ RATE LIMITS ============
  // Counted per signed-in user, so a shared address is not penalised and a forged
  // X-Forwarded-For changes nothing. The counts live in each instance's memory.
  const limit = (windowMs, limit, key = req => req.user.uid) =>
    rateLimit({
      windowMs,
      limit,
      keyGenerator: key,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      validate: false,
      handler: (req, res) => res.status(429).json({ error: 'Too many requests' }),
    });
  const requestLimit = limit(60 * 60 * 1000, 5);
  const writeLimit = limit(10 * 60 * 1000, 120);
  const uploadLimit = limit(10 * 60 * 1000, 30);
  const geocodeLimit = limit(60 * 1000, 30);
  // Counted per link, so requests with another token cannot use up the real link's tries
  const emailActionLimit = limit(10 * 60 * 1000, 20, req => hashToken(`${req.body?.email}|${req.body?.token}`.toLowerCase().slice(0, 400)));

  // ============ HELPERS ============

  // config/settings holds adminEmails and, optionally, adminUids. When adminUids is set, an admin
  // must match both, so an email address that later passes to another Google account is not enough.
  // A failed read is an error, never an empty list, so an admin is not mistaken for a stranger.
  async function getSettings() {
    const doc = await db.collection('config').doc('settings').get();
    const data = doc.exists ? doc.data() : {};
    const strings = list => (Array.isArray(list) ? list.filter(e => typeof e === 'string') : []);
    return { emails: strings(data.adminEmails).map(e => e.toLowerCase()), uids: strings(data.adminUids) };
  }

  const getAdmins = async () => (await getSettings()).emails;

  async function isAdmin(user) {
    const { emails, uids } = await getSettings();
    return emails.includes(user.email) && (uids.length === 0 || uids.includes(user.uid));
  }

  // A user's record belongs to the Google account that asked for access. A record made before
  // accounts were recorded takes the first account that uses it.
  async function ownsRecord(userDoc, user) {
    const recorded = userDoc.data().uid;
    if (typeof recorded === 'string' && recorded) return recorded === user.uid;
    try {
      await userDoc.ref.update({ uid: user.uid });
    } catch (error) {
      log.error('Account link error:', error.message);
    }
    return true;
  }

  // Records who did what. A failure here never blocks the request.
  async function audit(who, action, target) {
    const actor = typeof who === 'string' ? { actor: who } : { actor: who.email, actorUid: who.uid };
    try {
      await db.collection('auditLog').add({ ...actor, action, target: String(target ?? ''), at: FieldValue.serverTimestamp() });
    } catch (error) {
      log.error('Audit log error:', error.message);
    }
  }

  // Checks the Firebase ID token and returns who sent it. The site signs in with Google only,
  // so a token from any other provider, or with an unverified email, is refused.
  async function identify(req) {
    const header = req.headers.authorization || '';
    if (!header.startsWith('Bearer ')) throw new HttpError(401, 'Unauthorized');
    const token = header.slice('Bearer '.length).trim();
    if (!token || token.length > 4096) throw new HttpError(401, 'Unauthorized');

    let decoded;
    try {
      // checkRevoked: a disabled account or signed-out session stops working at once, not after the hour
      decoded = await auth.verifyIdToken(token, true);
    } catch {
      throw new HttpError(401, 'Invalid or expired token');
    }
    if (decoded.firebase?.sign_in_provider !== 'google.com') throw new HttpError(403, 'Forbidden');
    if (!decoded.email_verified || !isEmail(decoded.email)) throw new HttpError(403, 'Forbidden');
    return { uid: decoded.uid, email: decoded.email.toLowerCase(), name: decoded.name, picture: decoded.picture };
  }

  const authenticate = async (req, res, next) => {
    try {
      req.user = await identify(req);
      next();
    } catch (error) {
      next(error);
    }
  };

  // Admins, and users an admin approved
  async function isApproved(user) {
    if (await isAdmin(user)) return true;
    const userDoc = await db.collection('users').doc(user.email).get();
    return userDoc.exists && userDoc.data().status === 'approved' && ownsRecord(userDoc, user);
  }

  const requireApproved = async (req, res, next) => {
    try {
      if (await isApproved(req.user)) return next();
      return res.status(403).json({ error: 'Forbidden' });
    } catch (error) {
      next(error);
    }
  };

  const requireAdmin = async (req, res, next) => {
    try {
      if (await isAdmin(req.user)) return next();
      return res.status(403).json({ error: 'Admin only' });
    } catch (error) {
      next(error);
    }
  };

  // A path id must be a plain Firestore id, so it can never name a nested document
  const validId = (req, res, next) => (DOC_ID.test(req.params.id) ? next() : res.status(400).json({ error: 'Invalid id' }));

  const validEmailParam = (req, res, next) => {
    const email = String(req.params.email || '').toLowerCase();
    if (!isEmail(email)) return res.status(400).json({ error: 'Invalid email' });
    req.target = email;
    next();
  };

  // A photo is a file in the bucket's cards folder, given as its name or its full address
  function photoName(image) {
    if (!image) return '';
    const photos = photosUrl();
    const name = image.startsWith(photos) ? image.slice(photos.length) : image;
    return PHOTO_NAME.test(name) ? name : null;
  }

  // A card's fields in their stored form, or null when any of them is malformed
  function cleanCard(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const { name, location } = body;
    const title = body.title ?? '';
    const university = body.university ?? '';
    const image = body.image ?? '';
    const lat = toNumber(body.lat);
    const lng = toNumber(body.lng);

    if (!isText(name, 120) || !name.trim() || !isText(location, 200) || !location.trim()) return null;
    if (!isText(title, 120) || !isText(university, 200)) return null;
    if (!(Number.isFinite(lat) && Number.isFinite(lng) && Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return null;
    if (!isText(image, 300) || (photoName(image) === null && !DRAFT_REF.test(image))) return null;
    return { name: name.trim(), title, university, location, lat, lng, image };
  }

  function cleanGroup(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
    const { name } = body;
    const memberIds = body.memberIds ?? [];
    const color = body.color ?? '#9333ea';

    if (!isText(name, 120) || !name.trim() || typeof color !== 'string' || !/^#[0-9a-f]{6}$/i.test(color)) return null;
    if (!Array.isArray(memberIds) || memberIds.length > 500 || !memberIds.every(id => typeof id === 'string' && DOC_ID.test(id))) return null;
    return { name: name.trim(), memberIds: [...new Set(memberIds)], color };
  }

  // Only these fields ever leave the API, whatever else a document holds
  const publicCard = doc => {
    const d = doc.data();
    return { id: doc.id, name: d.name, title: d.title, university: d.university, location: d.location, lat: d.lat, lng: d.lng, image: d.image };
  };
  const publicGroup = doc => {
    const d = doc.data();
    return { id: doc.id, name: d.name, color: d.color, memberIds: d.memberIds };
  };
  const listedUser = doc => {
    const d = doc.data();
    return { id: doc.id, email: d.email, username: d.username, picture: d.picture, status: d.status, requestedAt: d.requestedAt ?? null, approvedAt: d.approvedAt ?? null };
  };

  // A card that names a draft photo publishes it: the file moves to cards/ and becomes readable.
  // Only the editor who uploaded a draft can use it. Its record stays until the card is saved
  // (forgetDraft), so a save that fails halfway can be tried again.
  async function publishDraft(image, user) {
    if (!DRAFT_REF.test(image)) return image;
    const name = image.slice('draft:'.length);
    const uploadRef = db.collection('uploads').doc(name);
    const upload = await uploadRef.get();
    if (!upload.exists || upload.data().uid !== user.uid) throw new HttpError(400, 'Photo not found, upload it again');
    try {
      await getBucket().file(`drafts/${name}`).move(`cards/${name}`);
    } catch (error) {
      // An earlier try already moved it
      if (error.code !== 404) throw error;
    }
    try {
      await getBucket().file(`cards/${name}`).makePublic();
    } catch (error) {
      if (error.code === 404) throw new HttpError(400, 'Photo not found, upload it again');
      throw error;
    }
    return photosUrl() + name;
  }

  async function forgetDraft(image) {
    if (!DRAFT_REF.test(image)) return;
    try {
      await db.collection('uploads').doc(image.slice('draft:'.length)).delete();
    } catch (error) {
      log.error('Draft record error:', error.message);
    }
  }

  // Drafts nobody saved are removed after a day, a few at a time as new photos arrive
  async function removeStaleDrafts() {
    try {
      const stale = await db.collection('uploads').where('at', '<', new Date(Date.now() - DAY)).limit(10).get();
      for (const doc of stale.docs) {
        await getBucket().file(`drafts/${doc.id}`).delete({ ignoreNotFound: true });
        await deletePhotoIfUnused(doc.id);
        await doc.ref.delete();
      }
    } catch (error) {
      log.error('Draft cleanup error:', error.message);
    }
  }

  // The public card and group lists, kept briefly in memory. An approved editor always reads fresh data.
  const lists = new Map();
  const forget = (...names) => names.forEach(name => lists.delete(name));
  async function readList(req, name, load) {
    let fresh = false;
    if (req.headers.authorization) fresh = await identify(req).then(isApproved).catch(() => false);
    const cached = lists.get(name);
    if (!fresh && cached && Date.now() - cached.at < LIST_TTL) return cached.body;
    const body = await load();
    lists.set(name, { at: Date.now(), body });
    return body;
  }

  // Removes a photo from the bucket once no card shows it
  async function deletePhotoIfUnused(image) {
    try {
      const name = typeof image === 'string' ? photoName(image) : null;
      if (!name) return;
      const inUse = await db.collection('cards').where('image', 'in', [photosUrl() + name, name]).limit(1).get();
      if (inUse.empty) await getBucket().file(`cards/${name}`).delete({ ignoreNotFound: true });
    } catch (error) {
      log.error('Photo cleanup error:', error.message);
    }
  }

  async function sendAccessRequestEmail(actionToken, userEmail, userName) {
    const admins = await getAdmins().catch(error => {
      log.error('Admin list error:', error.message);
      return [];
    });
    if (admins.length === 0) {
      log.log('No admin emails configured');
      return false;
    }

    const actionUrl = action => `${API_URL}/auth/email-action?` + new URLSearchParams({ action, email: userEmail, token: actionToken }).toString();

    // Blind copies, so no admin learns the others' addresses
    return mailer.send({
      bcc: admins,
      subject: `🌍 New Access Request: ${userName || userEmail}`,
      html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background: linear-gradient(135deg, #1e1e2e 0%, #2d2d44 100%); border-radius: 16px; padding: 32px; color: white;">
          <h1 style="margin: 0 0 24px 0; font-size: 24px;">🌍 New Access Request</h1>
          <div style="background: rgba(255,255,255,0.1); border-radius: 12px; padding: 20px; margin-bottom: 24px;">
            <p style="margin: 0 0 8px 0; font-size: 18px; font-weight: 600;">${escapeHtml(userName || 'Unknown User')}</p>
            <p style="margin: 0; color: rgba(255,255,255,0.7);">${escapeHtml(userEmail)}</p>
          </div>
          <p style="color: rgba(255,255,255,0.8); margin-bottom: 24px;">This user is requesting access to the AnKing Globe admin panel.</p>
          <div style="display: flex; gap: 12px;">
            <a href="${escapeHtml(actionUrl('approve'))}" style="display: inline-block; background: #22c55e; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600;">✓ Approve</a>
            <a href="${escapeHtml(actionUrl('deny'))}" style="display: inline-block; background: #ef4444; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600;">✕ Deny</a>
          </div>
        </div>
        <p style="color: #666; font-size: 12px; margin-top: 16px; text-align: center;">AnKing Globe Notification</p>
      </div>`,
    });
  }

  function sendWelcomeEmail(userEmail, userName) {
    return mailer.send({
      to: userEmail,
      subject: '🎉 Welcome to AnKing Globe!',
      html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background: linear-gradient(135deg, #1e1e2e 0%, #2d2d44 100%); border-radius: 16px; padding: 32px; color: white;">
          <h1 style="margin: 0 0 24px 0; font-size: 24px;">🎉 You're Approved!</h1>
          <p style="color: rgba(255,255,255,0.9); font-size: 16px; margin-bottom: 24px;">
            Hi ${escapeHtml(userName || 'there')},<br><br>
            Your request to access the AnKing Globe admin panel has been approved.
          </p>
          <a href="${SITE_URL}#admin" style="display: inline-block; background: #9333ea; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600;">Open AnKing Globe →</a>
          <p style="color: rgba(255,255,255,0.7); font-size: 14px; margin-top: 24px;">You can now add and manage member pins on the globe.</p>
        </div>
      </div>`,
    });
  }

  // ============ AUTHENTICATION ============

  app.post('/auth/check', async (req, res) => {
    let user;
    try {
      user = await identify(req);
    } catch {
      return res.json({ status: 'none' });
    }
    try {
      if (await isAdmin(user)) return res.json({ status: 'approved', isAdmin: true });
      const userDoc = await db.collection('users').doc(user.email).get();
      if (!userDoc.exists || !(await ownsRecord(userDoc, user))) return res.json({ status: 'none' });
      return res.json({ status: userDoc.data().status || 'pending', isAdmin: false });
    } catch (error) {
      log.error('Auth check error:', error.message);
      return res.json({ status: 'error' });
    }
  });

  app.post('/auth/request', authenticate, requestLimit, async (req, res, next) => {
    try {
      const { uid, email, name, picture } = req.user;
      if (await isAdmin(req.user)) return res.json({ status: 'approved', isAdmin: true });

      // Only the token's hash is stored. create() fails when the document exists, so two
      // requests at once make one request and one email.
      const actionToken = crypto.randomBytes(32).toString('hex');
      const userRef = db.collection('users').doc(email);
      try {
        await userRef.create({
          uid,
          email,
          username: typeof name === 'string' && name ? name.slice(0, 120) : email,
          picture: typeof picture === 'string' && picture.length <= 1000 ? picture : '',
          status: 'pending',
          actionTokenHash: hashToken(actionToken),
          requestedAt: FieldValue.serverTimestamp(),
        });
      } catch (error) {
        if (error.code !== 6 && error.code !== 'already-exists') throw error;
        const existing = await userRef.get();
        if (!existing.exists || !(await ownsRecord(existing, req.user))) return res.json({ status: 'none' });
        return res.json({ status: existing.data().status });
      }

      await audit(req.user, 'access.request', email);
      const emailSent = await sendAccessRequestEmail(actionToken, email, name);
      res.json({ status: 'pending', emailSent });
    } catch (error) {
      next(error);
    }
  });

  // ============ USER MANAGEMENT (admins only) ============

  app.get('/users/pending', authenticate, requireAdmin, async (req, res, next) => {
    try {
      const snapshot = await db.collection('users').where('status', '==', 'pending').get();
      res.json(snapshot.docs.map(listedUser));
    } catch (error) {
      next(error);
    }
  });

  app.get('/users/approved', authenticate, requireAdmin, async (req, res, next) => {
    try {
      const snapshot = await db.collection('users').where('status', '==', 'approved').get();
      res.json(snapshot.docs.map(listedUser));
    } catch (error) {
      next(error);
    }
  });

  app.post('/users/:email/approve', authenticate, requireAdmin, validEmailParam, writeLimit, async (req, res, next) => {
    try {
      const email = req.target;
      const userRef = db.collection('users').doc(email);
      const userDoc = await userRef.get();
      if (!userDoc.exists) return res.status(404).json({ error: 'User not found' });

      await userRef.update({
        status: 'approved',
        approvedAt: FieldValue.serverTimestamp(),
        approvedBy: req.user.email,
        approvedByUid: req.user.uid,
        actionTokenHash: FieldValue.delete(),
        usedTokenHash: userDoc.data().actionTokenHash ?? userDoc.data().usedTokenHash ?? '',
      });
      await audit(req.user, 'user.approve', email);
      await sendWelcomeEmail(email, userDoc.data().username || email);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  // Deny a request or revoke access: both remove the user's record
  const removeUser = action => async (req, res, next) => {
    try {
      const email = req.target;
      if ((await getAdmins()).includes(email)) return res.status(400).json({ error: 'Cannot remove an admin' });
      await db.collection('users').doc(email).delete();
      await audit(req.user, action, email);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  };
  app.delete('/users/:email', authenticate, requireAdmin, validEmailParam, writeLimit, removeUser('user.delete'));
  app.post('/users/:email/revoke', authenticate, requireAdmin, validEmailParam, writeLimit, removeUser('user.revoke'));

  // ============ EMAILED APPROVE / DENY LINKS ============

  // The page an emailed link opens may show a form and its own inline styles, nothing else
  const actionPageHeaders = (req, res, next) => {
    res.set(
      'Content-Security-Policy',
      // Chrome applies form-action to the redirect that follows the form too, and that goes to the site
      `default-src 'none'; style-src 'unsafe-inline'; form-action 'self' ${SITE_ORIGIN}; frame-ancestors 'none'; base-uri 'none'`
    );
    next();
  };

  // Where the browser goes once the action is done. Only a fixed notice type travels in the URL.
  const finish = (res, type, status = 303) => res.redirect(status, `${SITE_URL}#notification=${type}`);

  // The emailed link opens a confirmation page. Only the POST from its button
  // changes anything, so opening the link alone approves or denies nobody.
  app.get('/auth/email-action', actionPageHeaders, (req, res) => {
    const action = String(req.query.action || '');
    const email = String(req.query.email || '');
    const token = String(req.query.token || '');

    if (!isEmail(email) || !TOKEN.test(token) || !['approve', 'deny'].includes(action)) return finish(res, 'error', 302);

    res.type('html').send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>AnKing Globe</title>
</head>
<body style="font-family: system-ui, sans-serif; color: #111827; max-width: 420px; margin: 96px auto; padding: 0 24px; text-align: center;">
  <p style="font-size: 18px;">${action === 'approve' ? 'Approve' : 'Deny'} access for <strong>${escapeHtml(email)}</strong>?</p>
  <form method="post">
    <input type="hidden" name="action" value="${escapeHtml(action)}">
    <input type="hidden" name="email" value="${escapeHtml(email)}">
    <input type="hidden" name="token" value="${escapeHtml(token)}">
    <button type="submit" style="margin-top: 16px; padding: 12px 28px; border: 0; border-radius: 999px; background: #111827; color: #fff; font-size: 16px; cursor: pointer;">Confirm</button>
  </form>
</body>
</html>`);
  });

  app.post(
    '/auth/email-action',
    express.urlencoded({ extended: false, limit: '4kb', parameterLimit: 10 }),
    emailActionLimit,
    async (req, res) => {
      const { action, email, token } = req.body || {};
      if (!isEmail(email) || typeof token !== 'string' || !TOKEN.test(token) || !['approve', 'deny'].includes(action)) {
        return finish(res, 'error');
      }
      const userEmail = email.toLowerCase();
      const userRef = db.collection('users').doc(userEmail);

      try {
        // Read, check and write in one transaction, so a double click acts once
        const outcome = await db.runTransaction(async tx => {
          const userDoc = await tx.get(userRef);
          if (!userDoc.exists) return { type: 'error' };
          const userData = userDoc.data();

          const given = Buffer.from(hashToken(token), 'hex');
          const matches = hash => {
            const expected = Buffer.from(typeof hash === 'string' ? hash : '', 'hex');
            return expected.length === given.length && crypto.timingSafeEqual(expected, given);
          };
          // A link whose request was already approved changes nothing, but says so
          if (matches(userData.usedTokenHash)) return { type: 'info' };
          if (!matches(userData.actionTokenHash)) return { type: 'error' };

          // Emailed links stop working after a week; admins can still decide on the admin page
          const requestedAt = userData.requestedAt?.toMillis?.();
          if (!requestedAt || Date.now() - requestedAt > WEEK) return { type: 'error' };

          if (userData.status !== 'pending') return { type: 'info' };

          if (action === 'approve') {
            tx.update(userRef, {
              status: 'approved',
              approvedAt: FieldValue.serverTimestamp(),
              approvedBy: 'email-action',
              actionTokenHash: FieldValue.delete(),
              usedTokenHash: userData.actionTokenHash,
            });
          } else {
            tx.delete(userRef);
          }
          return { type: action === 'approve' ? 'approved' : 'denied', username: userData.username };
        });

        if (['approved', 'denied'].includes(outcome.type)) {
          await audit('email-action', action === 'approve' ? 'user.approve' : 'user.deny', userEmail);
          if (action === 'approve') await sendWelcomeEmail(userEmail, outcome.username || userEmail);
        }
        return finish(res, outcome.type);
      } catch (error) {
        log.error('Email action error:', error.message);
        return finish(res, 'error');
      }
    }
  );

  // ============ GEOCODING ============

  // OpenStreetMap's Nominatim allows one request a second per application and no type-ahead
  // (operations.osmfoundation.org/policies/nominatim). The site searches only when asked; here every
  // lookup waits its turn and repeated searches come from a cache.
  const geocodeCache = new Map();
  const GEOCODE_CACHE_SIZE = 500;
  let nextLookup = 0;

  async function lookUp(query) {
    const wait = Math.max(0, nextLookup - Date.now());
    if (wait > 5000) throw new HttpError(503, 'Search is busy, try again shortly');
    nextLookup = Math.max(Date.now(), nextLookup) + geocodeGapMs;
    if (wait) await new Promise(resolve => setTimeout(resolve, wait));

    const response = await fetchImpl(
      `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(query)}&limit=5&addressdetails=1&accept-language=en`,
      { headers: { 'User-Agent': `AnKingGlobe/1.0 (+${SITE_URL})`, Referer: SITE_URL }, signal: AbortSignal.timeout(8000) }
    );
    if (!response.ok) return null;
    const data = await response.json();
    return (Array.isArray(data) ? data : []).slice(0, 5).map(item => ({
      display_name: String(item.display_name ?? ''),
      lat: parseFloat(item.lat),
      lng: parseFloat(item.lon),
      type: item.type,
      class: item.class,
      address: item.address && typeof item.address === 'object' ? item.address : {},
    }));
  }

  app.get('/geocode', authenticate, requireApproved, geocodeLimit, async (req, res, next) => {
    const { q } = req.query;
    if (typeof q !== 'string' || q.trim().length < 3 || q.length > 200) return res.status(400).json({ error: 'Query required' });
    const key = q.trim().toLowerCase().replace(/\s+/g, ' ');

    const cached = geocodeCache.get(key);
    if (cached && Date.now() - cached.at < DAY) return res.json(cached.results);
    try {
      const results = await lookUp(key);
      if (!results) return res.json([]);
      if (geocodeCache.size >= GEOCODE_CACHE_SIZE) geocodeCache.delete(geocodeCache.keys().next().value);
      geocodeCache.set(key, { at: Date.now(), results });
      res.json(results);
    } catch (error) {
      if (error instanceof HttpError) return next(error);
      res.json([]);
    }
  });

  // ============ CARDS ============

  app.get('/cards', async (req, res, next) => {
    try {
      res.json(await readList(req, 'cards', async () => (await db.collection('cards').get()).docs.map(publicCard)));
    } catch (error) {
      next(error);
    }
  });

  app.post('/cards', authenticate, requireApproved, writeLimit, async (req, res, next) => {
    try {
      const card = cleanCard(req.body);
      if (!card) return res.status(400).json({ error: 'Missing or invalid fields' });
      card.image = await publishDraft(card.image, req.user);
      const docRef = await db.collection('cards').add({ ...card, createdAt: FieldValue.serverTimestamp() });
      forget('cards');
      await audit(req.user, 'card.create', docRef.id);
      await forgetDraft(req.body.image);
      res.json({ id: docRef.id, ...card });
    } catch (error) {
      next(error);
    }
  });

  app.put('/cards/:id', validId, authenticate, requireApproved, writeLimit, async (req, res, next) => {
    try {
      const { id } = req.params;
      const card = cleanCard(req.body);
      if (!card) return res.status(400).json({ error: 'Missing or invalid fields' });

      const cardRef = db.collection('cards').doc(id);
      const existing = await cardRef.get();
      if (!existing.exists) return res.status(404).json({ error: 'Card not found' });

      card.image = await publishDraft(card.image, req.user);
      await cardRef.update({ ...card, updatedAt: FieldValue.serverTimestamp() });
      forget('cards');
      await audit(req.user, 'card.update', id);
      await forgetDraft(req.body.image);
      if (existing.data().image !== card.image) await deletePhotoIfUnused(existing.data().image);
      res.json({ id, ...card });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/cards/:id', validId, authenticate, requireApproved, writeLimit, async (req, res, next) => {
    try {
      const { id } = req.params;
      const cardRef = db.collection('cards').doc(id);
      const existing = await cardRef.get();
      if (!existing.exists) return res.status(404).json({ error: 'Card not found' });
      const groups = await db.collection('groups').where('memberIds', 'array-contains', id).get();

      // One batch caps at 500 writes, fine while groups stay small
      const batch = db.batch();
      groups.docs.forEach(group => batch.update(group.ref, { memberIds: FieldValue.arrayRemove(id) }));
      batch.delete(cardRef);
      await batch.commit();
      forget('cards', 'groups');
      await audit(req.user, 'card.delete', id);
      await deletePhotoIfUnused(existing.data().image);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  // ============ GROUPS ============

  app.get('/groups', async (req, res, next) => {
    try {
      res.json(await readList(req, 'groups', async () => (await db.collection('groups').orderBy('name').get()).docs.map(publicGroup)));
    } catch (error) {
      next(error);
    }
  });

  app.post('/groups', authenticate, requireApproved, writeLimit, async (req, res, next) => {
    try {
      const group = cleanGroup(req.body);
      if (!group) return res.status(400).json({ error: 'Missing or invalid fields' });
      const docRef = await db.collection('groups').add({ ...group, createdAt: FieldValue.serverTimestamp() });
      forget('groups');
      await audit(req.user, 'group.create', docRef.id);
      res.json({ id: docRef.id, ...group });
    } catch (error) {
      next(error);
    }
  });

  app.put('/groups/:id', validId, authenticate, requireApproved, writeLimit, async (req, res, next) => {
    try {
      const { id } = req.params;
      const group = cleanGroup(req.body);
      if (!group) return res.status(400).json({ error: 'Missing or invalid fields' });

      const groupRef = db.collection('groups').doc(id);
      if (!(await groupRef.get()).exists) return res.status(404).json({ error: 'Group not found' });
      await groupRef.update({ ...group, updatedAt: FieldValue.serverTimestamp() });
      forget('groups');
      await audit(req.user, 'group.update', id);
      res.json({ id, ...group });
    } catch (error) {
      next(error);
    }
  });

  app.delete('/groups/:id', validId, authenticate, requireApproved, writeLimit, async (req, res, next) => {
    try {
      const { id } = req.params;
      await db.collection('groups').doc(id).delete();
      forget('groups');
      await audit(req.user, 'group.delete', id);
      res.json({ success: true });
    } catch (error) {
      next(error);
    }
  });

  // ============ PHOTOS ============

  // A new photo is stored privately under drafts/ with a random name. It becomes public only
  // when a saved card uses it, so a photo picked by mistake is never published.
  app.post('/images/upload', authenticate, requireApproved, uploadLimit, photoBody, async (req, res, next) => {
    try {
      const { data } = req.body || {};
      if (typeof data !== 'string' || !data) return res.status(400).json({ error: 'Image data required' });

      const base64 = data.replace(/^data:image\/[a-z+]+;base64,/i, '');
      if (!/^[A-Za-z0-9+/]+={0,2}$/.test(base64)) return res.status(400).json({ error: 'Invalid image data' });
      const buffer = Buffer.from(base64, 'base64');
      if (buffer.length > MAX_PHOTO_BYTES) return res.status(413).json({ error: 'Request too large' });

      // The file's first bytes decide its type, not its name
      const head = buffer.subarray(0, 12);
      const contentType =
        head.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png'
        : head.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg'
        : head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp'
        : null;
      if (!contentType) return res.status(400).json({ error: 'Only PNG, JPEG or WebP images' });

      const name = `${crypto.randomBytes(16).toString('hex')}.${PHOTO_TYPES[contentType]}`;
      await getBucket().file(`drafts/${name}`).save(buffer, {
        metadata: { contentType, cacheControl: 'public, max-age=31536000', contentDisposition: 'inline' },
        resumable: false,
      });
      await db.collection('uploads').doc(name).set({ uid: req.user.uid, at: FieldValue.serverTimestamp() });
      await audit(req.user, 'photo.upload', name);
      await removeStaleDrafts();

      res.json({ image: `draft:${name}` });
    } catch (error) {
      next(error);
    }
  });

  // Published photos only, and at most one page of them
  app.get('/images', authenticate, requireApproved, async (req, res) => {
    try {
      const [files] = await getBucket().getFiles({ prefix: 'cards/', maxResults: 500, autoPaginate: false });
      res.json(files.map(f => f.name.slice('cards/'.length)).filter(name => PHOTO_NAME.test(name)));
    } catch {
      res.json([]);
    }
  });

  app.get('/health', (req, res) => res.json({ status: 'ok' }));

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // Errors never reveal more than their status
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    const status = err.status || err.statusCode || 500;
    if (status >= 500) log.error('API error:', err.message);
    const message = err instanceof HttpError ? err.message : status === 413 ? 'Request too large' : status >= 500 ? 'Server error' : 'Bad request';
    res.status(status).json({ error: message });
  });

  return app;
}

module.exports = { createApp, escapeHtml, hashToken, isEmail, SITE_URL };
