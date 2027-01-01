import '@fontsource-variable/instrument-sans/index.css'
import '@fontsource-variable/geist-mono/index.css'
import './styles.css'
import { render } from 'preact'
import { App } from './app.tsx'
import { start } from './store.ts'

document.body.className = location.hash === '#light' ? 'light' : 'dark'
render(<App />, document.getElementById('app')!)
start()
