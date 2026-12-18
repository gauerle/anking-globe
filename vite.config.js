import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const API = 'https://api-efgn5mw6aq-uc.a.run.app';

// GitHub Pages cannot send headers, so the built page carries its Content-Security-Policy in a
// meta tag. The inline scripts in index.html are allowed by their hashes, worked out at build time.
// (frame-ancestors cannot be set from a meta tag; the app checks for framing itself.)
function contentSecurityPolicy() {
  return {
    name: 'content-security-policy',
    apply: 'build',
    // Runs on the written index.html, after every other change, so the hashes match what ships
    writeBundle(options) {
      const file = join(options.dir, 'index.html');
      const html = readFileSync(file, 'utf8');
      const hashes = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map(
        // The HTML parser turns CRLF into LF before the browser hashes a script, so hash it that way too
        ([, body]) => `'sha256-${createHash('sha256').update(body.replace(/\r\n?/g, '\n')).digest('base64')}'`
      );
      const policy = [
        "default-src 'self'",
        `script-src 'self' ${hashes.join(' ')} https://apis.google.com`,
        "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
        'font-src https://fonts.gstatic.com',
        "img-src 'self' data: blob: https://storage.googleapis.com https://*.googleusercontent.com",
        `connect-src 'self' ${API} https://storage.googleapis.com https://identitytoolkit.googleapis.com https://securetoken.googleapis.com https://www.googleapis.com`,
        'frame-src https://anking-globe.firebaseapp.com https://accounts.google.com',
        "object-src 'none'",
        "base-uri 'self'",
        "form-action 'self'",
        'upgrade-insecure-requests',
      ].join('; ');
      const charset = '<meta charset="UTF-8" />';
      if (!html.includes(charset)) throw new Error('content-security-policy: charset meta not found');
      writeFileSync(
        file,
        html.replace(
          charset,
          `${charset}\n    <meta http-equiv="Content-Security-Policy" content="${policy}">\n    <meta name="referrer" content="strict-origin-when-cross-origin">`
        )
      );
    },
  };
}

export default defineConfig({
  plugins: [react(), contentSecurityPolicy()],
  base: '/anking-globe/',
  build: {
    // Source maps stay off so the published site carries only the built code
    sourcemap: false,
  },
  server: {
    port: 5173,
  },
});
