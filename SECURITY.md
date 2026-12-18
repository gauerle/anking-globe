# Security policy

## Reporting a vulnerability

Please report security issues privately. Do not open a public issue, pull request or discussion that describes one.

1. **Preferred:** on GitHub, open this repository's **Security** tab and choose **Report a vulnerability**. Only the maintainers can see the report, and a fix can be prepared in a private fork before anything is public.
2. **If that button is missing:** open a public issue that says only "I found a potential security issue. How can I reach you privately?" with no details, and a maintainer will reply with a private channel.

A useful report says what the issue is, where it is (file and line, or route), what an attacker could do with it, and how to reproduce it **on a local copy**. We aim to reply within two weeks, agree a timeline with you, and credit you when the fix ships. Standard practice is public disclosure after a fix is deployed, or after 90 days.

### Rules for testing

- Test against your own local copy (`npm run dev`, and the Firebase emulator for the API). Do not scan, load-test or attack the live site, API or Firebase project.
- Never access, change or delete real users' data, even to prove a point. Use your own test accounts.
- Social engineering of maintainers and denial-of-service testing are out of scope.

## How the site is built

| Part | What it is | Trust |
|---|---|---|
| Site | React + three.js, built by Vite, served by GitHub Pages | Public. Holds no secrets. The Firebase web config in `src/config/firebase.js` is public by design. |
| API | One Express app (`functions/app.js`) on Cloud Functions v2 / Cloud Run | The only thing that reads or writes data. |
| Data | Firestore (`cards`, `groups`, `users`, `config`, `auditLog`) | Closed to direct access by `firestore.rules`; only the API's admin SDK reaches it. |
| Photos | Cloud Storage, `cards/` folder (`drafts/` before a card uses them) | `cards/` is public to read one file at a time; `drafts/` is private; both written only by the API. |
| Email | Gmail SMTP, credentials in Firebase Secret Manager | Never in the repository. |

### Who can do what

| Role | How someone gets it | Can |
|---|---|---|
| Visitor | Anyone | Read the public card and group lists |
| Requester | Signs in with Google | Ask for access; see their own request status |
| Editor | An admin approves the request (admin page or emailed link) | Add, edit and delete cards, groups and photos |
| Admin | Email listed in Firestore `config/settings.adminEmails`, and, when `adminUids` is set, a matching account id (changed only in the Firebase console) | Everything an editor can, plus approve, deny and revoke users |

Every check happens in the API on every request. The site hiding a button is never the control.

- **Sign-in:** the API verifies the Firebase ID token, including revocation, and accepts only Google sign-in with a verified email.
- **Emailed approve/deny links:** each carries a random 256-bit token. Only its SHA-256 hash is stored. It works once, expires after 7 days, and only acts after a POST from the confirmation page, so opening the link alone changes nothing.
- **Input:** every field is type, length and format checked, and only known fields are stored or returned. Photos are accepted only as PNG, JPEG or WebP, judged by their bytes, up to 5 MB, and stay private until a saved card uses them. An editor's access belongs to the Google account that requested it.
- **Abuse:** per-user rate limits on requests, writes, uploads and geocoding, a body size limit, and a cap on running instances.
- **Browser:** the API sends strict security headers (CSP, HSTS, nosniff, no framing, no caching). The site ships a Content-Security-Policy, and the admin page refuses to run inside another site's frame.
- **Audit:** every access request, approval, denial, revocation and content change is written to the `auditLog` collection with who did it.

## Rules for contributors

- Never commit secrets. `.env*` files are ignored; production secrets live in Firebase Secret Manager (`firebase functions:secrets:set NAME`). If one is committed by mistake, treat it as leaked: revoke it first, then clean history.
- Every new API route must state who may call it with `authenticate` plus `requireApproved` or `requireAdmin`, validate its input, and return only known fields.
- Add a test to `functions/test/api.test.js` for any change to authentication, authorization or validation. `cd functions && npm test` runs the suite against in-memory fakes; it never touches a real project.
- Never render API or user data as HTML (`dangerouslySetInnerHTML`, `innerHTML`). Image addresses go through `getImageUrl` or `getAvatarUrl`.
- Keep `firestore.rules` and `storage.rules` closed by default.
- New dependencies need a reason. CI audits them weekly, and Dependabot proposes updates.

## Automated checks

`.github/workflows/security.yml` runs on every push to `main`, every pull request and weekly: site and API tests, the build, `npm audit` (fails on high or critical), a gitleaks scan of the full history, and CodeQL. Actions are pinned to commit SHAs.

## Incident response

1. **Contain.** Revoke the leaked or misused credential first: rotate a secret with `firebase functions:secrets:set NAME` and redeploy; revoke an account's access from the admin page (it takes effect on the next request); disable a Google account's sessions in Firebase Authentication.
2. **Stop the damage.** If the API is being abused, lower `maxInstances` or remove the function's public invoker role until it is fixed.
3. **Look.** Read `auditLog` in Firestore and the function's logs in Cloud Logging for what was done and by whom.
4. **Recover.** Restore cards and groups from a Firestore export or point-in-time recovery if needed. Roll back a bad deploy by redeploying the last good commit.
5. **Clean up.** If a secret reached git history, removing it from history is not enough once it has been pushed: rotate it, then ask GitHub Support to purge cached views of the old commits.
6. **Learn.** Add a regression test and update this file.
