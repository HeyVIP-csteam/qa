import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Local development: forward /api to `wrangler dev` so cookies stay same-origin, as in production.
    proxy: { '/api': 'http://127.0.0.1:8787' },
  },
  build: {
    sourcemap: false,
  },
});
