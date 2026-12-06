import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import fs from 'fs';
import path from 'path';

const realRoot = fs.realpathSync.native ? fs.realpathSync.native(__dirname) : fs.realpathSync(__dirname);

export default defineConfig({
  root: realRoot,
  plugins: [react(), tailwindcss()],
  resolve: {
    dedupe: ['react', 'react-dom'],
    alias: {
      react: path.join(realRoot, 'node_modules/react'),
      'react-dom': path.join(realRoot, 'node_modules/react-dom'),
    },
  },
  build: {
    outDir: path.resolve(realRoot, '../api/public'),
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      output: {
        manualChunks: {
          vendor: ['react', 'react-dom', 'lucide-react'],
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': 'http://127.0.0.1:8787',
    },
  },
});
