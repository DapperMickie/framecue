import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import { InkSurface } from './InkSurface'

declare global {
  interface Window {
    drawing: {
      done(): void
      stop(): void
      onEditing(listener: (editing: boolean) => void): void
    }
  }
}

const surface = document.getElementById('root')!
const root = createRoot(surface)
const { onEditing, done, stop } = window.drawing
onEditing((active) => {
  surface.classList.toggle('editing', active)
  root.render(<InkSurface active={active} onDone={done} onStop={stop} />)
})
