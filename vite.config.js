import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  base: '/daw/',
  test: {
    environment: 'node',
    setupFiles: ['./src/test/setup.js'],
  },
})
