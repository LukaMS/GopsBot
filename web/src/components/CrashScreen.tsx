import { Component, type ErrorInfo, type ReactNode } from 'react'
import { clearPlayerData } from '../game/storage'
import { AppMark } from './AppMark'

/** The app without a link's parameters, so that a bad link can't crash it again. */
function goHome() {
  window.location.assign(window.location.pathname)
}

// eslint-disable-next-line react-refresh/only-export-components -- the guard's own page, never used apart from it
function CrashScreen() {
  return (
    <main className="crash-page" role="alert">
      <AppMark />
      <h1>Something went wrong.</h1>
      <p>That’s a fault in the game, not something you did. Your record and any match in progress are saved on this device.</p>
      <div className="crash-actions">
        <button className="primary-button" type="button" onClick={() => window.location.reload()}>Reload</button>
        <button className="secondary-button" type="button" onClick={goHome}>Go to the home page</button>
      </div>
      <details>
        <summary>Still not working?</summary>
        <p>The data saved in this browser may be damaged. Erasing it removes your record, your settings and any match in progress. It can’t be undone.</p>
        <button className="secondary-button" type="button" onClick={() => { clearPlayerData(); goHome() }}>Erase everything and start again</button>
      </details>
    </main>
  )
}

/** Shows a way back when drawing the app fails, where React would leave an empty page. */
export class CrashGuard extends Component<{ readonly children: ReactNode }, { readonly crashed: boolean }> {
  state = { crashed: false }

  static getDerivedStateFromError() {
    return { crashed: true }
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    console.error('The app crashed:', error, info.componentStack)
  }

  render() {
    return this.state.crashed ? <CrashScreen /> : this.props.children
  }
}
