import react from '@vitejs/plugin-react'
import base44 from '@base44/vite-plugin'
import { defineConfig } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// __dirname is not defined in ESM config files; derive it from import.meta.url.
const __dirname = path.dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
//
// Keep the Base44/Lovable plugin enabled in the sandbox/editor. It provides the
// iframe runtime bridge, HTML injections, environment values, and HMR/navigation
// notifications that keep preview reloads attached to the editor session.
// The explicit `@/` alias stays below so off-platform builds remain stable too.
export default defineConfig({
  logLevel: 'error', // Suppress warnings, only show errors
  plugins: [
    base44({
      legacySDKImports: false,
      hmrNotifier: true,
      navigationNotifier: true,
      visualEditAgent: true,
    }),
    react(),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
});
