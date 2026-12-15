import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const referenceLibrary = fileURLToPath(new URL('../docs/design-guidelines/reference-library.json', import.meta.url));

export default defineConfig({
  define: {
    'import.meta.env.APPFOUNDRY_MODULE_LABELS': JSON.stringify(createRequire(import.meta.url)('../lib/modules/index.mjs').moduleLabels),
    'import.meta.env.APPFOUNDRY_DESIGN_VERSION': JSON.stringify(createRequire(import.meta.url)('../lib/design-review-content.cjs')({ verifyCaptures: true }).version),
  },
  root: fileURLToPath(new URL('.', import.meta.url)),
  publicDir: false,
  plugins: [react(), tailwindcss(), {
    name: 'design-gallery-index',
    enforce: 'pre',
    transform(source, id) {
      if (id !== referenceLibrary) return;
      // Keep recommendation notes, archive digests and upstream image URLs out of the gallery bundle.
      // The gallery uses local WebP files and links to the public source pages.
      const library: typeof import('../docs/design-guidelines/reference-library.json') = JSON.parse(source);
      const benchmarks = library.benchmarks.map(({ title, url, domains, keywords, cases }) =>
        ({ title, url, domains, keywords, cases }));
      return JSON.stringify({ benchmarks }, (key, value) => key === 'sha256' || key === 'asset' ? undefined : value);
    },
  }],
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  build: {
    outDir: fileURLToPath(new URL('../dist/web', import.meta.url)),
    emptyOutDir: true,
    rollupOptions: {
      input: {
        workbench: fileURLToPath(new URL('./index.html', import.meta.url)),
        designLibrary: fileURLToPath(new URL('./design-library.html', import.meta.url)),
      },
    },
  },
});
