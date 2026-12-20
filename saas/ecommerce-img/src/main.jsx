import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import './index.css'
import App from './App.jsx'

createRoot(document.getElementById('root')).render(
  <StrictMode>
    <App />
    <footer className="site-footer">
      <span>© {new Date().getFullYear()} TU Scale</span>
      <a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">苏ICP备2026101619号-1</a>
      <a href="https://beian.mps.gov.cn/#/query/webSearch?code=32068402321127" target="_blank" rel="noopener noreferrer"><img src="/gongan.png" width="14" height="14" alt="" />苏公网安备32068402321127号</a>
      <a href="/privacy" target="_blank" rel="noopener noreferrer">隐私政策</a>
    </footer>
  </StrictMode>,
)
