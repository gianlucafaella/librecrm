import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

// Build dell'app mobile: usata sia dall'APK Android (Capacitor) sia dal server di rete del CRM desktop.
export default defineConfig({
  plugins: [react()],
  root: 'mobile',
  base: './',
  build: { outDir: '../dist-mobile', emptyOutDir: true },
});
