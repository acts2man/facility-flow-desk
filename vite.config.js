import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { componentTagger } from 'lovable-tagger'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

export default defineConfig(({ mode }) => ({
  server: {
    host: '::',
    port: 8080,
  },
  plugins: [
    react(),
    mode === 'development' && componentTagger(),
  ].filter(Boolean),
  resolve: {
    alias: {
      '@': path.resolve(__dirname, 'src'),
    },
  },
  // Pre-bundle the full dependency set up front, deterministically, so the
  // preview dev server's restarts/cache rebuilds don't regenerate dependency
  // hashes mid-session and strand the browser on stale chunks (which surfaces
  // as "Preview has not been built yet"). `entries` makes Vite crawl every
  // source file at cold start instead of discovering deps lazily as routes
  // load; `include` pins the known-heavy packages so the optimize result is
  // stable across restarts.
  optimizeDeps: {
    entries: ['index.html', 'src/**/*.{js,jsx}'],
    include: [
      'react', 'react-dom', 'react-dom/client', 'react-router-dom',
      '@supabase/supabase-js', '@tanstack/react-query',
      'recharts', 'xlsx', 'jspdf', 'html2canvas', 'papaparse',
      'date-fns', 'lucide-react', 'clsx', 'tailwind-merge',
      'class-variance-authority', 'cmdk', 'dompurify', '@base44/sdk',
    ],
  },
}));