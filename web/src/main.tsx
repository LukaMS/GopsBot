import React from 'react'
import ReactDOM from 'react-dom/client'
import '@fontsource-variable/bricolage-grotesque'
import '@fontsource-variable/manrope'
import './styles.css'
import './home.css'
import './table.css'
import { App } from './App'
import { CrashGuard } from './components/CrashScreen'
import { keepOfflineCopy } from './offline'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <CrashGuard>
      <App />
    </CrashGuard>
  </React.StrictMode>,
)

keepOfflineCopy()
