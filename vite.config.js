import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { componentTagger } from 'lovable-tagger'
import { productionCommitPlugin } from './scripts/agent/lib/productionDeployMarker.mjs'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(({ mode }) => ({
  server: {
    host: '::',
    port: 8080,
  },
  plugins: [
    react(),
    productionCommitPlugin(process.env),
    mode === 'development' && componentTagger(),
  ].filter(Boolean),
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  // Keep dependency optimization aligned with the login-first boot path.
  // Do not crawl `src/**/*` here: that forces Vite to scan the entire CRM
  // during cold preview startup, which defeats PreAuthBoot and can leave the
  // Lovable iframe on its own "Preview has not been built yet" placeholder.
  optimizeDeps: {
    entries: ['index.html'],
    include: [
      'react',
      'react-dom',
      'react-dom/client',
      '@supabase/supabase-js',
      'clsx',
      'tailwind-merge',
      'class-variance-authority',
    ],
  },
}));