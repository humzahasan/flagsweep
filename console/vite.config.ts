import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react()],
  server: {
    port: 5310,
    // The server refuses requests from other sites, so it has to see the address that the browser used.
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:4310',
        changeOrigin: false,
        // Live updates never end by themselves, so the browser has to hear that the server stopped.
        configure: (proxy) => proxy.on('proxyRes', (answer, _, response) => answer.on('close', () => response.end())),
      },
    },
  },
})
