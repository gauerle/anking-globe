# Hardening checklist

What has been done, what needs a repository or project owner, and what to repeat. See `SECURITY.md` for the policy and how to report an issue.

## Done in code

### API (`functions/`)
- [x] Express app split into `app.js` (logic) and `index.js` (Firebase wiring), so it can be tested against fakes
- [x] One authentication path for every route: bearer token, revocation checked, Google sign-in only, verified email only
- [x] `requireApproved` and `requireAdmin` on every route that changes data or lists users
- [x] Path ids must be plain Firestore ids; email paths must be plain addresses
- [x] Cards, groups and photo names fully validated; only known fields stored and returned
- [x] User lists return named fields only
- [x] Access requests created atomically (one request, one email); emailed links checked inside a transaction, expire after 7 days, never act on a GET
- [x] After an emailed action the browser is redirected with a fixed notice type only
- [x] Photo uploads: type judged by bytes, base64 checked, 5 MB cap, random names that keep nothing of the original file name
- [x] A new photo stays private under `drafts/` until a saved card uses it; only its uploader can publish it; unsaved drafts are removed after a day
- [x] Users' records are tied to the Google account that requested access, not only to the email address; admins can be tied the same way with `adminUids`
- [x] Geocoding follows the provider's policy: search on request only, one lookup a second per instance, results cached, attribution shown
- [x] Public card and group lists kept for 30 seconds per instance; signed-in editors always read fresh data
- [x] Access-request emails go to admins as blind copies and carry no profile picture; the audit log records account ids
- [x] Per-user rate limits: access requests, writes, uploads, geocoding, emailed-link confirmations
- [x] Security headers via helmet: CSP `default-src 'none'`, HSTS, nosniff, `frame-ancestors 'none'`, `no-referrer`, `Cache-Control: no-store`
- [x] CORS: exact site origin only, no credentials; local dev origins only in the emulator
- [x] Audit log of access and content changes in `auditLog`
- [x] Generic error responses; JSON 404
- [x] Dependencies updated (`firebase-admin` 14, `firebase-functions` 7.4, `nodemailer` 10); `node-fetch` replaced by Node's built-in `fetch`; `npm audit` clean
- [x] 53 security regression tests (`cd functions && npm test`)

### Site
- [x] Content-Security-Policy meta tag with hashed inline scripts, generated at build time (`vite.config.js`)
- [x] Admin page refuses to run inside another site's frame
- [x] Photo addresses limited to the cards folder; avatars limited to Google account photos
- [x] Admin page cleans everything the API returns before showing it
- [x] Unused Firebase Storage SDK removed from the bundle
- [x] Dependencies updated (`firebase` 13, `vite` 8); `npm audit` clean; source maps off
- [x] Admin page clears everything on sign-out or account change, and treats a failed request as a failure
- [x] `npm run deploy` refuses to publish any file that is not part of the repository (`scripts/check-release.mjs`), also run in CI

### Firebase rules
- [x] Firestore: all direct access closed (the site only uses the API)
- [x] Storage: `cards/` readable one file at a time; everything else, `drafts/` included, closed

### CI/CD
- [x] `.github/workflows/security.yml`: tests, build, `npm audit`, gitleaks over full history, CodeQL; read-only token; actions pinned to SHAs; no `pull_request_target`
- [x] `.github/dependabot.yml` for both npm projects and GitHub Actions
- [x] `.gitleaks.toml` allowing only the public Firebase web key

## Needs an owner (GitHub or Firebase settings)

- [ ] **GitHub → Settings → Code security:** turn on private vulnerability reporting, secret scanning and push protection, and Dependabot alerts
- [ ] **GitHub → Settings → Rules:** protect `main`: require a pull request, one approving review and the `Security` checks to pass; block force-pushes and deletion
- [ ] **GitHub → Settings → Collaborators:** review who has write access; remove anyone who no longer needs it
- [ ] **Google Cloud → API keys:** restrict the Firebase web key to the site's referrer and to the Identity Toolkit and Token Service APIs
- [ ] **Firebase → Authentication → Sign-in method:** keep only Google enabled; add only the site's domain to authorized domains
- [ ] **Firebase → App Check:** consider enforcing App Check for the API to make scripted abuse harder
- [ ] **Google Cloud → Billing:** set a budget with email alerts
- [ ] **Cloud Storage:** confirm the bucket has no public listing permission
- [ ] **Firestore:** turn on point-in-time recovery or scheduled exports, and test a restore once
- [ ] **Cloud Logging:** add an alert on repeated 401/403/429 responses from the API
- [ ] **Firestore `config/settings`:** add `adminUids` (each admin's Firebase Authentication user id) so an admin must match both email and account
- [ ] **Deploy:** after deploying the new rules, API and site, sign in to the admin page once to confirm Google sign-in works under the new CSP

## Recurring

| When | What |
|---|---|
| Weekly (automatic) | CI security workflow; Dependabot updates. Review and merge them. |
| Monthly | Look through `auditLog` and the approved-user list; revoke anyone who no longer needs access |
| Every 6 months | Rotate the Gmail app password (`firebase functions:secrets:set EMAIL_PASS`, then redeploy) |
| Every 6 months | Re-run a full review: `npm audit`, gitleaks, Semgrep (`semgrep --config auto`), and read new routes by hand |
| On any suspected leak | Revoke the credential first, then investigate. See "Incident response" in `SECURITY.md`. |
