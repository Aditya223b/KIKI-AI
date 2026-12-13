import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// In dev, Vite serves the UI on :5173 and forwards /api to Express on :3000.
// The connected preview uses the same enrollment queue and paired WhatsApp worker as Vercel.
const testingOrigin = 'https://kiki-language-practice.vercel.app';
const previewProxy = {
  target: testingOrigin,
  changeOrigin: true,
  bypass(req) {
    const origin = req.headers.origin;
    if (origin && !['http://localhost:4382', 'http://127.0.0.1:4382'].includes(origin)) return false;
    if (origin) req.headers.origin = testingOrigin;
  },
};
export default defineConfig(({ mode }) => ({
  plugins: [react()],
  ...(mode === 'user-testing' && {
    preview: {
      host: '127.0.0.1',
      port: 4382,
      strictPort: true,
      proxy: Object.fromEntries(['/signup', '/mentor-api', '/api'].map(path => [path, previewProxy])),
    },
  }),
  server: {
    port: 5173,
    proxy: { '/signup':'http://localhost:3000', '/mentor-api':'http://localhost:3000', '/api': 'http://localhost:3000' },
  },
}));
