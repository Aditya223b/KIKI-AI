import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev, Vite serves the UI on :5173 and forwards /api to Express on :3000.
export default defineConfig({
  plugins: [react()],
  server: {
    port: 5173,
    proxy: { '/signup':'http://localhost:3000', '/mentor-api':'http://localhost:3000', '/api': 'http://localhost:3000' },
  },
});
