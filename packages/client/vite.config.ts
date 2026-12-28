import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'path';
import { readFileSync } from 'fs';

// The fnOS manifest is the version the store sees; prefer it over package.json so the
// UI ("vX.Y.Z"), the /version endpoint and the package never disagree during a release.
const pkg = JSON.parse(readFileSync(path.resolve(__dirname, '../../package.json'), 'utf-8')) as { version: string };
const manifestFile = path.resolve(__dirname, '../../fnos/manifest');
const manifestVersion = (() => {
  try {
    const m = readFileSync(manifestFile, 'utf-8').match(/^version\s*=\s*(.+)$/m);
    return m ? m[1].trim() : null;
  } catch {
    return null;
  }
})();
const version = manifestVersion ?? pkg.version;

export default defineConfig({
  plugins: [tailwindcss(), react()],
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  build: {
    outDir: 'dist',
    sourcemap: true,
    // Fonts stay separate files so the CSP can keep font-src 'self' without data:.
    assetsInlineLimit: (file) => (/\.woff2?$/.test(file) ? false : undefined),
  },
  experimental: {
    // CSS-referenced assets resolve against the stylesheet, so they work under a BASE_PATH prefix.
    renderBuiltUrl: (_filename, { hostType }) => (hostType === 'css' ? { relative: true } : undefined),
  },
  server: {
    proxy: {
      '/api': {
        target: 'https://localhost:7443',
        secure: false,
      },
      '/ws': {
        target: 'wss://localhost:7443',
        secure: false,
        ws: true,
      },
    },
  },
});
