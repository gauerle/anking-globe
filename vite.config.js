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
        "style-src 'self' 'unsafe-inline'",
        "font-src 'self'",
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

// The globe is loaded lazily so the page can show before three.js arrives. Preloading its file
// from the page itself means it still downloads alongside the main file instead of after it.
// The fonts the first screen uses are preloaded too: the page is empty until the scripts run, so
// without a hint the browser would only ask for them once the text is on screen.
const FIRST_SCREEN_FONTS = ['rajdhani-500-latin.woff2', 'rajdhani-700-latin.woff2'];

function preloadFirstScreen() {
  let base = '/';
  return {
    name: 'preload-first-screen',
    apply: 'build',
    configResolved(config) {
      base = config.base;
    },
    transformIndexHtml: {
      order: 'post',
      handler(html, { bundle }) {
        const files = new Set();
        const add = name => {
          const chunk = bundle?.[name];
          if (!chunk || chunk.type !== 'chunk' || chunk.isEntry || files.has(name)) return;
          files.add(name);
          chunk.imports.forEach(add);
        };
        const fonts = [];
        for (const item of Object.values(bundle || {})) {
          if (item.type === 'chunk' && item.facadeModuleId?.endsWith('/components/Globe.jsx')) add(item.fileName);
          const names = item.type === 'asset' ? [...(item.names || []), item.name].filter(Boolean) : [];
          if (names.some(name => FIRST_SCREEN_FONTS.includes(name.split('/').pop()))) fonts.push(item.fileName);
        }
        if (fonts.length !== FIRST_SCREEN_FONTS.length) throw new Error('preload-first-screen: fonts not found in the bundle');
        return [
          ...fonts.map(file => ({
            tag: 'link',
            attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: true, href: base + file },
            injectTo: 'head',
          })),
          ...[...files].map(file => ({
            tag: 'link',
            attrs: { rel: 'modulepreload', crossorigin: true, href: base + file },
            injectTo: 'head',
          })),
        ];
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), preloadFirstScreen(), contentSecurityPolicy()],
  base: '/anking-globe/',
  build: {
    // Source maps stay off so the published site carries only the built code
    sourcemap: false,
  },
  server: {
    port: 5173,
  },
});
