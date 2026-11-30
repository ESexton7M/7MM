import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vitejs.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    port: 3000,
    open: true,
    proxy: {
      '/api': {
        target: 'http://localhost:8080',
        changeOrigin: true,
        secure: false
      }
    }
  },
  build: {
    outDir: 'dist',
    // Source maps would publish the full original source next to the app.
    // Use `vite build --sourcemap` locally when you need them.
    sourcemap: false,
    rollupOptions: {
      output: {
        // Split vendor code by package so app changes don't bust the big
        // (and rarely changing) chart/react bundles in browser caches.
        manualChunks(id) {
          if (!id.includes('node_modules')) return undefined;
          if (/[\\/]node_modules[\\/](react|react-dom|scheduler)[\\/]/.test(id)) return 'react-vendor';
          if (/[\\/]node_modules[\\/](recharts|d3-[^\\/]+|victory-vendor|recharts-scale|decimal\.js-light|internmap)[\\/]/.test(id)) return 'charts';
          if (/[\\/]node_modules[\\/](gsap|@gsap)[\\/]/.test(id)) return 'animations';
          return 'vendor';
        },
      },
    },
    chunkSizeWarningLimit: 600
  }
})
