import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// __dirname is not defined in ESM config files; derive it from import.meta.url.
const __dirname = path.dirname(fileURLToPath(import.meta.url))

// https://vite.dev/config/
//
// NOTE: The @base44/vite-plugin was removed on this branch. It is a Base44
// dev/editor runtime (hmrNotifier, navigationNotifier, analyticsTracker,
// visualEditAgent, legacySDKImports) and this branch runs OFF the Base44
// platform (target host: Vercel/Netlify static SPA). The plugin was also what
// provided the `@/` -> `src` path alias, so we declare it explicitly below.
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
