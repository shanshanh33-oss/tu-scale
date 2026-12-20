import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
    <footer className="border-t border-gray-100 pt-6 pb-24 text-center text-xs text-gray-500 sm:pb-6">
      © {new Date().getFullYear()} TU Scale · <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer" className="hover:underline">苏ICP备2026101619号-1</a>
    </footer>
  </StrictMode>,
)
