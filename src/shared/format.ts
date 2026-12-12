export function elapsed(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000))
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((x) => String(x).padStart(2, '0'))
    .join(':')
}

export function bytes(size: number) {
  if (size >= 1e9) return (size / 1e9).toFixed(2) + ' GB'
  if (size >= 1e6) return (size / 1e6).toFixed(1) + ' MB'
  return Math.ceil(size / 1000) + ' KB'
}

export function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).replace(
    /^Error invoking remote method '[^']+': (Error: )?/,
    '',
  )
}

export function defaultTitle(date = new Date(), prefix = 'Walkthrough'): string {
  const day = date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  const time = date.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  return `${prefix} · ${day} at ${time}`
}
