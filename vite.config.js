import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// __dirname is not defined in ESM config files; derive it from import.meta.url.
const __dirname = path.dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
//
export default defineConfig({
  logLevel: 'error', // Suppress warnings, only show errors
  plugins: [
    react(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
});
