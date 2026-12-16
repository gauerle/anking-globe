const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const admin = require('firebase-admin');
const express = require('express');
const cors = require('cors');
const nodemailer = require('nodemailer');
const crypto = require('crypto');

admin.initializeApp();

// Define secrets for email
const emailUserSecret = defineSecret('EMAIL_USER');
const emailPassSecret = defineSecret('EMAIL_PASS');

const db = admin.firestore();
const storage = admin.storage();
const app = express();

const SITE_URL = 'https://gauerle.github.io/anking-globe/';

// Exact origin match only
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  'https://gauerle.github.io',
];

// req.protocol reads X-Forwarded-Proto from the Google front end
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(cors({ origin: allowedOrigins, credentials: true }));

// Only the photo upload needs a large body
const smallBody = express.json({ limit: '100kb' });
const photoBody = express.json({ limit: '10mb' });
app.use((req, res, next) => (req.path === '/images/upload' ? photoBody : smallBody)(req, res, next));

// ============ HELPER FUNCTIONS ============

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

// Base URL of this API as the caller reached it; cloudfunctions.net URLs carry the function name as a path prefix
function apiBaseUrl(req) {
  const host = req.get('host');
  const prefix = host.endsWith('.cloudfunctions.net') ? '/api' : '';
  return `${req.protocol}://${host}${prefix}`;
}

async function getAdmins() {
  try {
    const doc = await db.collection('config').doc('settings').get();
    if (doc.exists && doc.data().adminEmails) {
      return doc.data().adminEmails.map(e => e.toLowerCase());
    }
    return [];
  } catch {
    return [];
  }
}

// The token's email counts only once its provider has verified it
function verifiedEmail(decoded) {
  return decoded.email_verified ? decoded.email?.toLowerCase() : undefined;
}

// Verifies the Firebase ID token and allows admins and approved users only
async function requireApproved(req, res, next) {
  const authHeader = req.headers.authorization || '';
  if (!authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }

  let email;
  try {
    const decoded = await admin.auth().verifyIdToken(authHeader.slice('Bearer '.length));
    email = verifiedEmail(decoded);
  } catch {
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
  if (!email) return res.status(403).json({ error: 'Forbidden' });

  try {
    req.email = email;
    const admins = await getAdmins();
    if (admins.includes(email)) return next();

    const userDoc = await db.collection('users').doc(email).get();
    if (userDoc.exists && userDoc.data().status === 'approved') return next();

    return res.status(403).json({ error: 'Forbidden' });
  } catch (error) {
    console.error('Auth middleware error:', error.message);
    return res.status(500).json({ error: 'Server error' });
  }
}

const isText = (value, max) => typeof value === 'string' && value.length <= max;

// A card's fields in their stored form, or null when any of them is malformed.
// A photo is a file in the bucket's cards folder, given as its name or its full address.
function cleanCard(body = {}) {
  const { name, location } = body;
  const title = body.title || '';
  const university = body.university || '';
  const image = body.image || '';
  const lat = parseFloat(body.lat);
  const lng = parseFloat(body.lng);
  const photos = `https://storage.googleapis.com/${storage.bucket().name}/cards/`;

  if (!isText(name, 120) || !name.trim() || !isText(location, 200) || !location.trim()) return null;
  if (!isText(title, 120) || !isText(university, 200)) return null;
  if (!(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return null;
  if (!isText(image, 300) || (image && !image.startsWith(photos) && !/^[\w.-]+$/.test(image))) return null;
  return { name: name.trim(), title, university, location, lat, lng, image };
}

function cleanGroup(body = {}) {
  const { name } = body;
  const memberIds = body.memberIds || [];
  const color = body.color || '#9333ea';

  if (!isText(name, 120) || !name.trim() || !/^#[0-9a-f]{6}$/i.test(color)) return null;
  if (!Array.isArray(memberIds) || memberIds.length > 500 || !memberIds.every(id => isText(id, 40))) return null;
  return { name: name.trim(), memberIds, color };
}

// Removes a photo from the bucket once no card shows it
async function deletePhotoIfUnused(image) {
  try {
    if (!image) return;
    const bucket = storage.bucket();
    const path = image.startsWith('http') ? image.split(`/${bucket.name}/`)[1] : `cards/${image}`;
    if (!path || !path.startsWith('cards/') || path.includes('..')) return;

    const url = `https://storage.googleapis.com/${bucket.name}/${path}`;
    const inUse = await db.collection('cards').where('image', 'in', [url, path.slice('cards/'.length)]).limit(1).get();
    if (inUse.empty) await bucket.file(path).delete({ ignoreNotFound: true });
  } catch (error) {
    console.error('Photo cleanup error:', error.message);
  }
}

// Send email notification for new access request
async function sendAccessRequestEmail(baseUrl, actionToken, userEmail, userName, userPicture) {
  // Get secrets at runtime
  const emailUser = emailUserSecret.value();
  const emailPass = emailPassSecret.value();
  
  if (!emailUser || !emailPass) {
    console.log('sendAccessRequestEmail: Email credentials not configured');
    return false;
  }
  
  // Create transporter at runtime with explicit Gmail settings
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: {
      user: emailUser,
      pass: emailPass
    }
  });
  
  console.log('sendAccessRequestEmail: Transporter created, verifying...');
  
  // Verify connection
  try {
    await transporter.verify();
    console.log('sendAccessRequestEmail: SMTP connection verified');
  } catch (verifyError) {
    console.error('sendAccessRequestEmail: SMTP verification failed:', verifyError.message);
    return false;
  }
  
  const admins = await getAdmins();
  
  if (admins.length === 0) {
    console.log('sendAccessRequestEmail: No admin emails configured in Firestore');
    return false;
  }
  
  const actionUrl = (action) => `${baseUrl}/auth/email-action?` +
    new URLSearchParams({ action, email: userEmail, token: actionToken }).toString();
  const approveUrl = actionUrl('approve');
  const denyUrl = actionUrl('deny');
  
  const mailOptions = {
    from: `"AnkiHub Viz" <${emailUser}>`,
    to: admins.join(','),
    subject: `🌍 New Access Request: ${userName || userEmail}`,
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background: linear-gradient(135deg, #1e1e2e 0%, #2d2d44 100%); border-radius: 16px; padding: 32px; color: white;">
          <h1 style="margin: 0 0 24px 0; font-size: 24px;">🌍 New Access Request</h1>
          
          <div style="background: rgba(255,255,255,0.1); border-radius: 12px; padding: 20px; margin-bottom: 24px;">
            ${userPicture ? `<img src="${escapeHtml(userPicture)}" alt="" style="width: 64px; height: 64px; border-radius: 50%; margin-bottom: 12px;">` : ''}
            <p style="margin: 0 0 8px 0; font-size: 18px; font-weight: 600;">${escapeHtml(userName || 'Unknown User')}</p>
            <p style="margin: 0; color: rgba(255,255,255,0.7);">${escapeHtml(userEmail)}</p>
          </div>
          
          <p style="color: rgba(255,255,255,0.8); margin-bottom: 24px;">
            This user is requesting access to the AnkiHub Viz admin panel.
          </p>
          
          <div style="display: flex; gap: 12px;">
            <a href="${escapeHtml(approveUrl)}" style="display: inline-block; background: #22c55e; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600;">
              ✓ Approve
            </a>
            <a href="${escapeHtml(denyUrl)}" style="display: inline-block; background: #ef4444; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600;">
              ✕ Deny
            </a>
          </div>
        </div>
        
        <p style="color: #666; font-size: 12px; margin-top: 16px; text-align: center;">
          AnkiHub Viz Notification
        </p>
      </div>
    `
  };
  
  try {
    console.log('sendAccessRequestEmail: Attempting to send email...');
    const info = await transporter.sendMail(mailOptions);
    console.log('sendAccessRequestEmail: Email sent successfully:', info.messageId);
    return true;
  } catch (error) {
    console.error('sendAccessRequestEmail: Failed to send email:', error.message);
    return false;
  }
}

// Send welcome email to approved user
async function sendWelcomeEmail(userEmail, userName) {
  const emailUser = emailUserSecret.value();
  const emailPass = emailPassSecret.value();
  
  if (!emailUser || !emailPass) return false;
  
  const transporter = nodemailer.createTransport({
    host: 'smtp.gmail.com',
    port: 465,
    secure: true,
    auth: { user: emailUser, pass: emailPass }
  });
  
  const mailOptions = {
    from: `"AnkiHub Viz" <${emailUser}>`,
    to: userEmail,
    subject: '🎉 Welcome to AnkiHub Viz!',
    html: `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">
        <div style="background: linear-gradient(135deg, #1e1e2e 0%, #2d2d44 100%); border-radius: 16px; padding: 32px; color: white;">
          <h1 style="margin: 0 0 24px 0; font-size: 24px;">🎉 You're Approved!</h1>
          
          <p style="color: rgba(255,255,255,0.9); font-size: 16px; margin-bottom: 24px;">
            Hi ${escapeHtml(userName || 'there')},<br><br>
            Great news! Your request to access the AnkiHub Viz admin panel has been approved.
          </p>
          
          <a href="${SITE_URL}" style="display: inline-block; background: #9333ea; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600;">
            Open AnkiHub Viz →
          </a>
          
          <p style="color: rgba(255,255,255,0.7); font-size: 14px; margin-top: 24px;">
            You can now add and manage member pins on the globe.
          </p>
        </div>
      </div>
    `
  };
  
  try {
    await transporter.sendMail(mailOptions);
    return true;
  } catch {
    return false;
  }
}

// ============ AUTHENTICATION ============

// Check auth status
app.post('/auth/check', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.json({ status: 'none' });
  }
  
  try {
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    const email = verifiedEmail(decoded);
    
    if (!email) return res.json({ status: 'none' });
    
    const admins = await getAdmins();
    if (admins.includes(email)) {
      return res.json({ status: 'approved', isAdmin: true });
    }
    
    const userDoc = await db.collection('users').doc(email).get();
    if (!userDoc.exists) {
      return res.json({ status: 'none' });
    }
    
    const userData = userDoc.data();
    return res.json({ 
      status: userData.status || 'pending',
      isAdmin: false
    });
  } catch (error) {
    console.error('Auth check error:', error.message);
    return res.json({ status: 'error' });
  }
});

// Request access
app.post('/auth/request', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Unauthorized' });
  }
  
  try {
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    const email = verifiedEmail(decoded);
    
    if (!email) return res.status(400).json({ error: 'No email' });
    
    const admins = await getAdmins();
    if (admins.includes(email)) {
      return res.json({ status: 'approved', isAdmin: true });
    }
    
    const userDoc = await db.collection('users').doc(email).get();
    if (userDoc.exists) {
      return res.json({ status: userDoc.data().status });
    }
    
    // Create pending request; only the token's hash is stored because users can read their own doc
    const actionToken = crypto.randomBytes(32).toString('hex');
    const userData = {
      email,
      username: decoded.name || email,
      picture: decoded.picture || '',
      status: 'pending',
      actionTokenHash: hashToken(actionToken),
      requestedAt: admin.firestore.FieldValue.serverTimestamp()
    };
    
    await db.collection('users').doc(email).set(userData);
    
    const emailSent = await sendAccessRequestEmail(apiBaseUrl(req), actionToken, email, decoded.name, decoded.picture);
    
    res.json({ status: 'pending', emailSent });
  } catch (error) {
    console.error('Request access error:', error.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Get pending users (admin only)
app.get('/users/pending', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Unauthorized' });
  
  try {
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    const admins = await getAdmins();
    
    if (!admins.includes(verifiedEmail(decoded))) {
      return res.status(403).json({ error: 'Admin only' });
    }
    
    const snapshot = await db.collection('users').where('status', '==', 'pending').get();
    const users = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    res.json(users);
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Get approved users (admin only)
app.get('/users/approved', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Unauthorized' });
  
  try {
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    const admins = await getAdmins();
    
    if (!admins.includes(verifiedEmail(decoded))) {
      return res.status(403).json({ error: 'Admin only' });
    }
    
    const snapshot = await db.collection('users').where('status', '==', 'approved').get();
    const users = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    res.json(users);
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Approve user (admin only)
app.post('/users/:email/approve', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Unauthorized' });
  
  try {
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    const admins = await getAdmins();
    
    if (!admins.includes(verifiedEmail(decoded))) {
      return res.status(403).json({ error: 'Admin only' });
    }
    
    const email = decodeURIComponent(req.params.email).toLowerCase();
    const userDoc = await db.collection('users').doc(email).get();
    
    if (!userDoc.exists) {
      return res.status(404).json({ error: 'User not found' });
    }
    
    const userData = userDoc.data();
    
    await db.collection('users').doc(email).update({
      status: 'approved',
      approvedAt: admin.firestore.FieldValue.serverTimestamp(),
      approvedBy: decoded.email
    });
    
    // Send welcome email
    await sendWelcomeEmail(email, userData.username || email);
    
    res.json({ success: true });
  } catch (error) {
    console.error('Approve error:', error.message);
    res.status(500).json({ error: 'Server error' });
  }
});

// Deny/delete user (admin only)
app.delete('/users/:email', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Unauthorized' });
  
  try {
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    const admins = await getAdmins();
    
    if (!admins.includes(verifiedEmail(decoded))) {
      return res.status(403).json({ error: 'Admin only' });
    }
    
    const email = decodeURIComponent(req.params.email).toLowerCase();
    
    // Prevent deleting admins
    if (admins.includes(email)) {
      return res.status(400).json({ error: 'Cannot delete admin' });
    }
    
    await db.collection('users').doc(email).delete();
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// Revoke user access (admin only)
app.post('/users/:email/revoke', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader) return res.status(401).json({ error: 'Unauthorized' });
  
  try {
    const token = authHeader.split('Bearer ')[1];
    const decoded = await admin.auth().verifyIdToken(token);
    const admins = await getAdmins();
    
    if (!admins.includes(verifiedEmail(decoded))) {
      return res.status(403).json({ error: 'Admin only' });
    }
    
    const email = decodeURIComponent(req.params.email).toLowerCase();
  
    // Prevent revoking admin access
    if (admins.includes(email)) {
      return res.status(400).json({ error: 'Cannot revoke admin access' });
    }
  
    await db.collection('users').doc(email).delete();
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Server error' });
  }
});

// The emailed link opens a confirmation page. Only the POST from its button
// changes anything, so opening the link alone approves or denies nobody.
app.get('/auth/email-action', (req, res) => {
  const action = String(req.query.action || '');
  const email = String(req.query.email || '');
  const token = String(req.query.token || '');

  if (!email || !token || !['approve', 'deny'].includes(action)) {
    return res.status(400).send(generateActionPage('error', 'Invalid request parameters'));
  }

  res.send(`<!DOCTYPE html>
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

app.post('/auth/email-action', express.urlencoded({ extended: false }), async (req, res) => {
  const { action, email, token } = req.body || {};
  
  if (!action || !email || !token || !['approve', 'deny'].includes(action)) {
    return res.status(400).send(generateActionPage('error', 'Invalid request parameters'));
  }
  
  const userEmail = String(email).toLowerCase();
  
  try {
    const userDoc = await db.collection('users').doc(userEmail).get();
    
    if (!userDoc.exists) {
      return res.status(403).send(generateActionPage('error', 'This link is no longer valid'));
    }
    
    const userData = userDoc.data();
    
    const expected = Buffer.from(userData.actionTokenHash || '', 'hex');
    const given = Buffer.from(hashToken(String(token)), 'hex');
    if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) {
      return res.status(403).send(generateActionPage('error', 'This link is no longer valid'));
    }

    // Emailed links stop working after a week; admins can still decide on the admin page
    const requestedAt = userData.requestedAt?.toMillis?.();
    if (requestedAt && Date.now() - requestedAt > 7 * 24 * 60 * 60 * 1000) {
      return res.status(403).send(generateActionPage('error', 'This link is no longer valid'));
    }
    
    if (userData.status !== 'pending') {
      return res.send(generateActionPage('info', `This request has already been ${userData.status}`));
    }
    
    if (action === 'approve') {
      await db.collection('users').doc(userEmail).update({
        status: 'approved',
        approvedAt: admin.firestore.FieldValue.serverTimestamp(),
        approvedBy: 'email-action',
        actionTokenHash: admin.firestore.FieldValue.delete()
      });
      
      // Send welcome email
      await sendWelcomeEmail(userEmail, userData.username || userEmail);
      
      return res.send(generateActionPage('success', `${userData.username || userEmail} has been approved!`));
    } else {
      await db.collection('users').doc(userEmail).delete();
      return res.send(generateActionPage('success', `Request from ${userData.username || userEmail} has been rejected.`));
    }
  } catch (error) {
    console.error('Email action error:', error.message);
    return res.status(500).send(generateActionPage('error', 'An error occurred processing this request'));
  }
});

// Redirect to admin panel with status message
function generateActionPage(type, message) {
  const params = new URLSearchParams({
    notification: type,
    message: message
  });
  const target = `${SITE_URL}#${params.toString()}`;
  
  return `
    <!DOCTYPE html>
    <html>
    <head>
      <meta http-equiv="refresh" content="0;url=${escapeHtml(target)}">
      <script>window.location.href = ${JSON.stringify(target).replace(/</g, '\\u003c')};</script>
    </head>
    <body>Redirecting...</body>
    </html>
  `;
}

// ============ GEOCODING ============

app.get('/geocode', requireApproved, async (req, res) => {
  const { q } = req.query;
  if (typeof q !== 'string' || !q || q.length > 200) return res.status(400).json({ error: 'Query required' });
  
  try {
    const fetch = (await import('node-fetch')).default;
    const response = await fetch(
      `https://nominatim.openstreetmap.org/search?format=json&q=${encodeURIComponent(q)}&limit=5&addressdetails=1`,
      { headers: { 'User-Agent': 'AnKingGlobeApp/1.0' } }
    );
    
    if (response.ok) {
      const data = await response.json();
      const results = data.map(item => ({
        display_name: item.display_name,
        lat: parseFloat(item.lat),
        lng: parseFloat(item.lon),
        type: item.type,
        class: item.class,
        address: item.address
      }));
      res.json(results);
    } else {
      res.json([]);
    }
  } catch {
    res.json([]);
  }
});

// ============ CARDS CRUD ============

// Get all cards (public)
app.get('/cards', async (req, res) => {
  try {
    const snapshot = await db.collection('cards').get();
    const cards = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    res.json(cards);
  } catch {
    res.status(500).json({ error: 'Failed to fetch cards' });
  }
});

// Create card (approved users)
app.post('/cards', requireApproved, async (req, res) => {
  try {
    const card = cleanCard(req.body);
    if (!card) return res.status(400).json({ error: 'Missing or invalid fields' });
    
    const cardData = { ...card, createdAt: admin.firestore.FieldValue.serverTimestamp() };
    
    const docRef = await db.collection('cards').add(cardData);
    console.log('Card created:', docRef.id, 'by', req.email);
    res.json({ id: docRef.id, ...cardData });
  } catch (error) {
    console.error('Create card error:', error);
    res.status(500).json({ error: 'Failed to create card' });
  }
});

// Update card (approved users)
app.put('/cards/:id', requireApproved, async (req, res) => {
  try {
    const { id } = req.params;
    const card = cleanCard(req.body);
    if (!card) return res.status(400).json({ error: 'Missing or invalid fields' });
    
    const cardRef = db.collection('cards').doc(id);
    const existing = await cardRef.get();
    if (!existing.exists) return res.status(404).json({ error: 'Card not found' });
    
    const updateData = { ...card, updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    
    await cardRef.update(updateData);
    console.log('Card updated:', id, 'by', req.email);
    if (existing.data().image !== card.image) await deletePhotoIfUnused(existing.data().image);
    res.json({ id, ...existing.data(), ...updateData });
  } catch (error) {
    console.error('Update card error:', error);
    res.status(500).json({ error: 'Failed to update card' });
  }
});

// Delete card (approved users)
app.delete('/cards/:id', requireApproved, async (req, res) => {
  try {
    const { id } = req.params;
    const cardRef = db.collection('cards').doc(id);
    const existing = await cardRef.get();
    const groups = await db.collection('groups').where('memberIds', 'array-contains', id).get();
    
    // shortcut: one batch caps at 500 writes, fine while groups stay small
    const batch = db.batch();
    groups.docs.forEach(group => batch.update(group.ref, {
      memberIds: admin.firestore.FieldValue.arrayRemove(id)
    }));
    batch.delete(cardRef);
    await batch.commit();
    console.log('Card deleted:', id, 'by', req.email);
    await deletePhotoIfUnused(existing.data()?.image);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to delete card' });
  }
});

// ============ GROUPS CRUD ============

// Get all groups (public)
app.get('/groups', async (req, res) => {
  try {
    const snapshot = await db.collection('groups').orderBy('name').get();
    const groups = snapshot.docs.map(doc => ({ id: doc.id, ...doc.data() }));
    res.json(groups);
  } catch (error) {
    console.error('Get groups error:', error);
    res.status(500).json({ error: 'Failed to fetch groups' });
  }
});

// Create group (approved users)
app.post('/groups', requireApproved, async (req, res) => {
  try {
    const group = cleanGroup(req.body);
    if (!group) return res.status(400).json({ error: 'Missing or invalid fields' });
    
    const groupData = { ...group, createdAt: admin.firestore.FieldValue.serverTimestamp() };
    
    const docRef = await db.collection('groups').add(groupData);
    console.log('Group created:', docRef.id, 'by', req.email);
    res.json({ id: docRef.id, ...groupData });
  } catch (error) {
    console.error('Create group error:', error);
    res.status(500).json({ error: 'Failed to create group' });
  }
});

// Update group (approved users)
app.put('/groups/:id', requireApproved, async (req, res) => {
  try {
    const { id } = req.params;
    const group = cleanGroup(req.body);
    if (!group) return res.status(400).json({ error: 'Missing or invalid fields' });
    
    const groupRef = db.collection('groups').doc(id);
    if (!(await groupRef.get()).exists) return res.status(404).json({ error: 'Group not found' });
    
    const updateData = { ...group, updatedAt: admin.firestore.FieldValue.serverTimestamp() };
    
    await groupRef.update(updateData);
    console.log('Group updated:', id, 'by', req.email);
    res.json({ id, ...updateData });
  } catch (error) {
    console.error('Update group error:', error);
    res.status(500).json({ error: 'Failed to update group' });
  }
});

// Delete group (approved users)
app.delete('/groups/:id', requireApproved, async (req, res) => {
  try {
    const { id } = req.params;
    await db.collection('groups').doc(id).delete();
    console.log('Group deleted:', id, 'by', req.email);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: 'Failed to delete group' });
  }
});

// ============ IMAGE STORAGE ============

// Upload image
app.post('/images/upload', requireApproved, async (req, res) => {
  try {
    const { filename, data } = req.body;
    if (typeof filename !== 'string' || typeof data !== 'string' || !filename || !data) {
      return res.status(400).json({ error: 'Filename and data required' });
    }
    
    // Extract base64 data
    const base64Data = data.replace(/^data:image\/\w+;base64,/, '');
    const buffer = Buffer.from(base64Data, 'base64');
    
    // The file's first bytes decide its type, not its name
    const head = buffer.subarray(0, 12);
    const contentType = head.subarray(0, 4).toString('hex') === '89504e47' ? 'image/png'
      : head.subarray(0, 3).toString('hex') === 'ffd8ff' ? 'image/jpeg'
      : head.subarray(0, 4).toString('latin1') === 'RIFF' && head.subarray(8, 12).toString('latin1') === 'WEBP' ? 'image/webp'
      : null;
    if (!contentType) return res.status(400).json({ error: 'Only PNG, JPEG or WebP images' });
    
    // Generate unique filename
    const uniqueFilename = `cards/${Date.now()}_${filename.replace(/[^a-zA-Z0-9._-]/g, '')}`;
    
    const bucket = storage.bucket();
    const file = bucket.file(uniqueFilename);
    
    await file.save(buffer, {
      metadata: { contentType },
      public: true
    });
    
    await file.makePublic();
    
    const url = `https://storage.googleapis.com/${bucket.name}/${uniqueFilename}`;
    res.json({ url, filename: uniqueFilename });
  } catch (error) {
    console.error('Upload error:', error);
    res.status(500).json({ error: 'Upload failed' });
  }
});

// List images (approved users)
app.get('/images', requireApproved, async (req, res) => {
  try {
    const bucket = storage.bucket();
    const [files] = await bucket.getFiles({ prefix: 'cards/' });
    const filenames = files.map(f => f.name.replace('cards/', '')).filter(f => f);
    res.json(filenames);
  } catch {
    res.json([]);
  }
});

// Health check
app.get('/health', (req, res) => {
  res.json({ status: 'ok', firebase: true });
});

// Export the Express app as a Firebase Cloud Function (v2)
// Include secrets so they're available at runtime
// CORS is handled by the express middleware above
app.use((err, req, res, next) => {
  res.status(err.status || 500).json({ error: err.status === 413 ? 'Request too large' : 'Bad request' });
});

exports.api = onRequest({ 
  secrets: [emailUserSecret, emailPassSecret],
  maxInstances: 10
}, app);