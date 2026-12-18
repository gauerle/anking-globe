const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getAuth } = require('firebase-admin/auth');
const { getFirestore, FieldValue } = require('firebase-admin/firestore');
const { getStorage } = require('firebase-admin/storage');
const nodemailer = require('nodemailer');
const { createApp } = require('./app');

initializeApp();

// The Gmail account and app password the notices are sent from, kept in Secret Manager
const emailUserSecret = defineSecret('EMAIL_USER');
const emailPassSecret = defineSecret('EMAIL_PASS');

// Sends one email and reports whether it went. Never throws.
const mailer = {
  async send({ to, bcc, subject, html }) {
    const user = emailUserSecret.value();
    const pass = emailPassSecret.value();
    if (!user || !pass) {
      console.log('Email credentials not configured');
      return false;
    }
    try {
      const transporter = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 465,
        secure: true,
        auth: { user, pass },
      });
      await transporter.sendMail({ from: `"AnKing Globe" <${user}>`, to, bcc, subject, html });
      return true;
    } catch (error) {
      console.error('Email send failed:', error.message);
      return false;
    }
  },
};

const app = createApp({
  auth: getAuth(),
  db: getFirestore(),
  bucket: () => getStorage().bucket(),
  FieldValue,
  mailer,
  emulator: process.env.FUNCTIONS_EMULATOR === 'true',
});

exports.api = onRequest(
  {
    secrets: [emailUserSecret, emailPassSecret],
    maxInstances: 10,
    // A request never needs more than this; a stuck one stops holding an instance
    timeoutSeconds: 60,
  },
  app
);
