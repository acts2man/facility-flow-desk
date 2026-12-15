import React from 'react'
import ReactDOM from 'react-dom/client'
import App from '@/App.jsx'
import '@/index.css'
import '@/styles/mobile.css'
import { registerServiceWorker, shouldRegisterServiceWorker } from '@/lib/registerServiceWorker'
import { startAppUpdateWatcher } from '@/lib/appUpdate'
import AppUpdateBar from '@/components/layout/AppUpdateBar.jsx'

ReactDOM.createRoot(document.getElementById('root')).render(
  <>
    <App />
    <AppUpdateBar />
  </>
)

registerServiceWorker()
// Same hosts as the service worker: the live site, never previews or local dev.
startAppUpdateWatcher({ isEnabledHost: shouldRegisterServiceWorker })
