import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App'

// No StrictMode: three.js objects created in effects should be built once.
createRoot(document.getElementById('root')!).render(<App />)
