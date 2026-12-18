import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import AutoFillApp from './AutoFillApp'
import './autofill.css'
// After the shared stylesheet: Study's rules build on its pieces
import './study.css'

const rootElement = document.getElementById('root')
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <AutoFillApp />
    </StrictMode>
  )
}
