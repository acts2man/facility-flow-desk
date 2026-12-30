import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import '@/index.css'
import '@/styles/mobile.css'
import { registerServiceWorker, shouldRegisterServiceWorker } from '@/lib/registerServiceWorker'
import { startAppUpdateWatcher } from '@/lib/appUpdate'
import AppUpdateBar from '@/components/layout/AppUpdateBar.jsx'
import { installPrintChrome } from '@/lib/printChrome'

// Printouts carry no browser header / footer and no company name (owner rule 2026-12-29).
installPrintChrome()

ReactDOM.createRoot(document.getElementById('root')).render(
  <>
    <App />
    <AppUpdateBar />
  </>
)

registerServiceWorker()
// Same hosts as the service worker: the live site, never previews or local dev.
startAppUpdateWatcher({ isEnabledHost: shouldRegisterServiceWorker })
