/**
 * Builds and serves the living style guide (#1220), a contributor page. It is a separate
 * entry on purpose: `vite.config.ts` builds only `index.html`, so none of this ships.
 */
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from 'tailwindcss'
import autoprefixer from 'autoprefixer'

export default defineConfig({
  plugins: [react()],
  css: {
    postcss: { plugins: [tailwindcss({ config: './tailwind.styleguide.config.js' }), autoprefixer()] },
  },
  define: {
    __APP_VERSION__: JSON.stringify('style-guide'),
  },
  server: { open: false },
  build: {
    outDir: 'dist-style-guide',
    rollupOptions: { input: 'style-guide.html' },
  },
})
