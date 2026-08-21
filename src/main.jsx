import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import '@/index.css'
import '@/styles/mobile.css'
import { registerServiceWorker } from '@/lib/registerServiceWorker'

ReactDOM.createRoot(document.getElementById('root')).render(
  <App />
)

registerServiceWorker()
