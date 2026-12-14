import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import type { Connect, Plugin } from 'vite';
import react from '@vitejs/plugin-react';

/**
 * The version shown to the user comes from the same file the APK build reads,
 * so "installed 1.0.3 / available 1.0.3" can never disagree with the manifest.
 */
function appVersion(): { name: string; code: number } {
  try {
    const text = readFileSync(new URL('./app-version.properties', import.meta.url), 'utf8');
    const map = Object.fromEntries(
      text.split('\n')
        .map((line) => line.trim())
        .filter((line) => line && !line.startsWith('#') && line.includes('='))
        .map((line) => {
          const i = line.indexOf('=');
          return [line.slice(0, i).trim(), line.slice(i + 1).trim()];
        }),
    );
    return { name: map.versionName ?? '1.0.0', code: Number(map.versionCode ?? 1) };
  } catch {
    return { name: '1.0.0', code: 1 };
  }
}

const version = appVersion();

/**
 * Standalone pages that live under `public/`.
 *
 * `public/loop-studio/index.html` is a self-contained page, not a route of this
 * SPA. Vite's dev server answers `/loop-studio/` from the SPA fallback, so the
 * directory URL showed the EDITOR instead of the loop studio - a wrong-page bug
 * that only shows up when someone types the short URL. In production the file is
 * copied to the same path and served directly by the host, so only dev needs
 * this; it must not change how the app itself is served.
 */
const STANDALONE_PAGES = ['loop-studio'];

function standalonePages(): Plugin {
  return {
    name: 'standalone-public-pages',
    configureServer(server) {
      // `Connect.NextFunction` and `Connect.IncomingMessage` are Vite's own
      // types for exactly this hook, so no hand-rolled shape is needed (and a
      // hand-rolled one does not typecheck against the real middleware).
      const rewrite: Connect.NextHandleFunction = (req, _res, next) => {
        const path = (req.url ?? '').split('?')[0];
        const match = STANDALONE_PAGES.find((page) => path === `/${page}` || path === `/${page}/`);
        if (match) req.url = `/${match}/index.html`;
        next();
      };
      server.middlewares.use(rewrite);
    },
  };
}

export default defineConfig({
  // Relative base works both at a domain root and under GitHub Pages project paths.
  base: './',
  define: {
    __APP_VERSION__: JSON.stringify(version.name),
    __APP_VERSION_CODE__: JSON.stringify(version.code),
  },
  plugins: [react(), standalonePages()],
  worker: { format: 'es' },
  preview: { host: '0.0.0.0', allowedHosts: true },
  server: { host: '0.0.0.0', allowedHosts: true },
  build: { target: 'es2022', chunkSizeWarningLimit: 900 },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    environmentMatchGlobs: [['src/audio/*.test.ts', 'node']],
    setupFiles: ['./src/test/setup.ts'],
    testTimeout: 30_000,
  },
});
