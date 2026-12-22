import { SmartPicker } from './SmartPicker'
import { expanded } from './smart'
import type { Target, SelectionInfo } from '../../shared/selection'
import { useEffect, useRef, useState } from 'react'
import type { Frame } from '../../shared/types'
import { InkSurface } from './InkSurface'

export function Screenshot({ src, targets }: { src: string; targets: Target[] }) {
  const image = useRef<HTMLImageElement>(null)
  const ink = useRef<HTMLCanvasElement | null>(null)
  const [picked, setPicked] = useState<SelectionInfo>()
  const marks = useRef<SelectionInfo[]>([])
  function frame(t: Target): Frame {
    return {
      x: t.x * innerWidth,
      y: t.y * innerHeight,
      width: t.width * innerWidth,
      height: t.height * innerHeight,
    }
  }
  const [box, setBox] = useState<Frame>()
  const [editing, setEditing] = useState(false)
  useEffect(() => {
    function escape(event: KeyboardEvent) {
      if (!editing && event.key === 'Escape') window.drawing.save()
    }
    window.addEventListener('keydown', escape)
    return () => window.removeEventListener('keydown', escape)
  }, [editing])

  async function save() {
    const photo = image.current!
    if (!box || !photo.naturalWidth) return
    const canvas = document.createElement('canvas')
    const sx = photo.naturalWidth / innerWidth
    const sy = photo.naturalHeight / innerHeight
    canvas.width = Math.max(1, Math.round(box.width * sx))
    canvas.height = Math.max(1, Math.round(box.height * sy))
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(photo, -Math.floor(box.x * sx), -Math.floor(box.y * sy))
    if (ink.current)
      ctx.drawImage(ink.current, -box.x * sx, -box.y * sy, photo.naturalWidth, photo.naturalHeight)
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve))
    if (blob) {
      const notes = [...(picked?.effect === 'Crop' ? [picked] : []), ...marks.current].flatMap((t) => {
        const r = frame(t)
        const x = Math.max(0, r.x - box.x),
          y = Math.max(0, r.y - box.y)
        const width = Math.min(box.width, r.x + r.width - box.x) - x,
          height = Math.min(box.height, r.y + r.height - box.y) - y
        if (width <= 0 || height <= 0) return []
        const { name, ...rest } = t
        return [
          {
            ...rest,
            x: x / box.width,
            y: y / box.height,
            width: width / box.width,
            height: height / box.height,
            ...(!marks.current.some((m) => m.effect === 'Blur') && { name }),
          },
        ]
      })
      window.drawing.save(new Uint8Array(await blob.arrayBuffer()), notes)
    }
  }

  return (
    <>
      <img ref={image} src={src} draggable={false} style={{ width: '100%', height: '100%' }} />
      <div
        style={{ position: 'absolute', inset: 0, cursor: 'crosshair', background: box ? '' : '#0006' }}
      >
        {!editing && (
          <SmartPicker
            targets={targets}
            source={() => image.current}
            onPreview={(t) => setBox(t ? frame(t) : undefined)}
            onPick={(t, shift) => {
              setBox(frame(shift ? expanded(t) : t))
              setPicked({ ...t, effect: shift ? 'Box' : 'Crop' })
              setEditing(true)
            }}
          />
        )}
        {!editing && (
          <strong
            style={{
              pointerEvents: 'none',
              position: 'absolute',
              ...(box && box.y < 90 ? { bottom: 24 } : { top: 24 }),
              width: 'max-content',
              maxWidth: '90%',
              zIndex: 4,
              left: '50%',
              transform: 'translateX(-50%)',
              background: '#17191e',
              color: 'white',
              padding: '10px 18px',
              borderRadius: 10,
            }}
          >
            Drag to select a screenshot · Click an element · Shift-click for context · Scroll to resize ·
            Esc to cancel
          </strong>
        )}
      </div>
      {box && (
        <div
          style={{
            pointerEvents: 'none',
            position: 'absolute',
            left: box.x,
            top: box.y,
            width: box.width,
            height: box.height,
            outline: '2px solid #78adff',
            boxShadow: '0 0 0 200vmax #0009',
            zIndex: 2,
          }}
        />
      )}
      {editing && (
        <InkSurface
          active
          targets={targets}
          source={() => image.current}
          initial={picked?.effect === 'Box' ? picked : undefined}
          onSelections={(list) => (marks.current = list)}
          onChange={(canvas) => (ink.current = canvas)}
          onDone={save}
          onCancel={() => window.drawing.save()}
        />
      )}
    </>
  )
}
