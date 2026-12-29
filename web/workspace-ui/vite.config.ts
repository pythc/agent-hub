import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
  // Shared settings and math normalization live outside this package.
  // Use one React runtime and one Markdown parser across these imports.
  resolve: { dedupe: ['react', 'react-dom', 'lucide-react', 'unified', 'remark-parse'] },
  plugins: [react(), {
    name: 'appearance-init',
    transformIndexHtml() {
      const children = readFileSync(new URL('../../src/ui/theme-init.js', import.meta.url), 'utf8');
      return [{ tag: 'script', attrs: { 'data-appearance-scope': 'settings' }, children, injectTo: 'head-prepend' }];
    },
  }],
});
