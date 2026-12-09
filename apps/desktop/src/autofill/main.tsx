import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import AutoFillApp from './AutoFillApp'
import './autofill.css'

const rootElement = document.getElementById('root')
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <AutoFillApp />
    </StrictMode>
  )
}
