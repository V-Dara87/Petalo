import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'
import { applyThemeSettings, loadThemeSettings } from './services/themeSettings'
import { openBackupFolder } from './services/backupFolder.js'
import { restoreLostSettings, startSettingsBackup } from './services/settingsBackup.js'
import { installGlobalScriptErrorHandlers } from './engine/scriptConsole.js'

// Forward errors that escape a user script's try/catch (mainly async onMount
// rejections) to the Console panel. Installed once; the disposer keeps HMR
// from stacking duplicate listeners on every reload.
const disposeScriptErrorHandlers = installGlobalScriptErrorHandlers()
if (import.meta.hot) {
  import.meta.hot.dispose(() => disposeScriptErrorHandlers?.())
}

function start() {
  // Apply the stored accent theme BEFORE the first render: React would otherwise
  // paint one default-blue frame and then re-colour it, which reads as a flash.
  // useThemeSettings() in App keeps it in sync from here on.
  applyThemeSettings(loadThemeSettings())
  createRoot(document.getElementById('root')).render(
    <App />,
  )
  startSettingsBackup(localStorage, openBackupFolder)
}

// Settings lost by the webview are put back before anything reads them. With
// settings in place this does nothing; a failure must never keep the app shut.
restoreLostSettings(localStorage, openBackupFolder)
  .then((restored) => {
    if (restored) console.info('The settings were missing and have been restored from the backup.')
  }, (err) => console.warn('Could not check the settings backup:', err))
  .finally(start)
