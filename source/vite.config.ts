import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// GitHub Pages project site is served from /Background/.
export default defineConfig({
  base: '/Background/',
  plugins: [react()],
  // Shown in the corner of the Import screen so it's easy to tell which
  // version a phone is running.
  define: {
    __BUILD_TIME__: JSON.stringify(new Date().toISOString().slice(0, 16).replace('T', ' · ') + ' UTC'),
  },
  build: {
    target: 'es2020',
  },
});
