import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import OverlayApp from './OverlayApp'
import '../autofill/design/fonts.css'
import './overlay.css'

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <OverlayApp />
  </StrictMode>
)

