export const defaultShortcut = 'Control+Shift+F8'

export function drawingShortcut(record: string) {
  return record === 'Control+Shift+F9' ? 'Control+Shift+F10' : 'Control+Shift+F9'
}

export const shortcutChoices = [
  ...['F6', 'F7', 'F8', 'F9', 'F10', 'F11', 'F12'].map((key) => 'Control+Shift+' + key),
  'CommandOrControl+Shift+8',
  'CommandOrControl+Shift+9',
]

export function shortcutParts(key: string, mac: boolean) {
  return key.split('+').map((part) => {
    switch (part) {
      case 'CommandOrControl':
        return mac ? '⌘' : 'Ctrl'
      case 'Control':
        return mac ? '⌃' : 'Ctrl'
      case 'Shift':
        return mac ? '⇧' : part
      default:
        return part
    }
  })
}
