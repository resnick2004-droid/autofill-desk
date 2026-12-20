import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import AutoFillApp from './AutoFillApp'
import './autofill.css'
// After the shared stylesheet: Study's rules build on its pieces
import './study.css'
// UI v2: the tokens (and the bridge from the older names), then the Bento layout
import './design/tokens.css'
import './design/bento.css'
import './design/courses.css'
import './design/homework.css'
// The Study page and its practice
import './study-page.css'

const rootElement = document.getElementById('root')
if (rootElement) {
  createRoot(rootElement).render(
    <StrictMode>
      <AutoFillApp />
    </StrictMode>
  )
}
