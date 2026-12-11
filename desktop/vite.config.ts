import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig, type Plugin } from 'vite';

/** React's fast refresh adds an inline script, which only the development server may have. */
const allowInlineScriptsInDev: Plugin = {
  name: 'allow-inline-scripts-in-dev',
  apply: 'serve',
  transformIndexHtml: (html) => html.replace("script-src 'self'", "script-src 'self' 'unsafe-inline'"),
};

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), allowInlineScriptsInDev],
  build: {
    outDir: 'dist-renderer',
    emptyOutDir: true,
  },
  server: {
    port: 5173,
    strictPort: true,
  },
});
