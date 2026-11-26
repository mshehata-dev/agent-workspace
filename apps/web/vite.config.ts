import { resolve } from 'node:path';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

export default defineConfig({
  plugins: [react(), tailwindcss()],
  optimizeDeps: {
    exclude: ['@agent-workspace/shared'],
  },
  resolve: {
    alias: {
      '@': resolve(import.meta.dirname, './src'),
    },
  },
  build: {
    // Async heavy code/diagram highlighters load only on demand; silence noise on lazy chunks.
    chunkSizeWarningLimit: 1200,
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes('/node_modules/shiki/') || id.includes('/node_modules/@shikijs/')) {
            return 'vendor-shiki';
          }
          if (
            id.includes('/node_modules/mermaid/') ||
            id.includes('/node_modules/cytoscape/') ||
            id.includes('/node_modules/d3')
          ) {
            return 'vendor-mermaid';
          }
          if (id.includes('/node_modules/katex/') || id.includes('/node_modules/@streamdown/math/')) {
            return 'vendor-math';
          }
          if (id.includes('/node_modules/streamdown/') || id.includes('/node_modules/@streamdown/')) {
            return 'vendor-streamdown';
          }
          if (id.includes('/node_modules/radix-ui/') || id.includes('/node_modules/@radix-ui/')) {
            return 'vendor-radix';
          }
          if (id.includes('/node_modules/ai/') || id.includes('/node_modules/@ai-sdk/')) {
            return 'vendor-ai';
          }
        },
      },
    },
  },
  server: {
    port: 5173,
    proxy: {
      '/api': {
        target: process.env.VITE_API_URL ?? 'http://localhost:3005',
        changeOrigin: true,
        ws: true,
      },
    },
  },
});
