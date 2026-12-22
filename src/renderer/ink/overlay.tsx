import type { Target, SelectionInfo } from '../../shared/selection'
import { Screenshot } from './Screenshot'
import { createRoot } from 'react-dom/client'
import '@fontsource-variable/geist'
import { InkSurface } from './InkSurface'

declare global {
  interface Window {
    drawing: {
      save(bytes?: Uint8Array, notes?: SelectionInfo[]): void
      selection(item: SelectionInfo): void
      onShot(listener: (src: string, targets: Target[]) => void): void
      done(): void
      stop(): void
      onEditing(
        listener: (editing: boolean, src?: string, targets?: Target[], quick?: boolean) => void,
      ): void
    }
  }
}

const surface = document.getElementById('root')!
const root = createRoot(surface)
const { onEditing, done, stop } = window.drawing
let photo: HTMLImageElement | null = null
onEditing((active, src, targets, quick) => {
  photo = null
  if (src) {
    photo = new Image()
    photo.src = src
  }
  surface.classList.toggle('editing', active)
  root.render(
    <InkSurface
      quick={quick}
      source={() => photo}
      targets={targets}
      onSelection={window.drawing.selection}
      active={active}
      onDone={done}
      onStop={stop}
    />,
  )
})

window.drawing.onShot((src, targets) => root.render(<Screenshot targets={targets} src={src} />))
