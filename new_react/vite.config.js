import { env } from 'node:process'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/api': {
        target: env.VITE_DEV_API_ORIGIN || 'http://localhost:5000',
        changeOrigin: true,
        ws: true,
      }
    }
  }
})
