import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import AutoFillApp from './AutoFillApp'
import './autofill.css'
// After the shared stylesheet: Study's rules build on its pieces
import './study.css'
// UI v2 tokens: new names only, so they repaint nothing until screens use them
import './design/tokens.css'

const rootElement = document.getElementById('root')
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <AutoFillApp />
    </StrictMode>
  )
}
