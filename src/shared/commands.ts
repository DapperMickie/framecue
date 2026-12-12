// Templates produce an argument vector, never an interpolated shell command.
// Substitute only after tokenizing so data from the project and recording title
// cannot change the layout of the command or introduce switches.
export const defaultCommands = {
  projects: '',
  environments: 'environment list --json',
  list: 'thread list --project {project} --json',
  start: 'thread start {project} - --title {title} --json {modelFlags}',
  send: 'thread send {thread} - --json',
} as const

export type Operation = keyof typeof defaultCommands
export type CommandTemplates = Record<Operation, string>
export type CommandFields = {
  project?: string
  thread?: string
  title?: string
  modelFlags?: string[]
}

export const operations: Operation[] = ['list', 'start', 'send', 'projects', 'environments']

export const commandLabels: Record<Operation, string> = {
  projects: 'List projects',
  environments: 'List linked environments',
  list: 'List threads',
  start: 'Start a new thread',
  send: 'Send to a thread',
}

const allowed: Record<Operation, string[]> = {
  projects: [],
  environments: [],
  list: ['project'],
  start: ['project', 'title', 'modelFlags'],
  send: ['thread', 'project'],
}

function tokenize(text: string): string[] {
  if (typeof text !== 'string' || !text.trim() || text.length > 1024 || /[\p{Cc}]/u.test(text)) {
    throw new Error('Use one command line with up to 1,024 characters.')
  }
  const args: string[] = []
  let current = ''
  let quoted = ''
  let open = false
  for (const char of text) {
    if (quoted) {
      if (char === quoted) quoted = ''
      else current += char
    } else if (char === '"' || char === "'") {
      quoted = char
      open = true
    } else if (/\s/.test(char)) {
      if (open) args.push(current)
      open = false
      current = ''
    } else {
      open = true
      current += char
    }
  }
  if (quoted) throw new Error('Close the quotation marks in the command.')
  if (open) args.push(current)
  if (args.length > 64 || !args[0]) throw new Error('Use between 1 and 64 arguments.')
  if (args.some((arg) => /[|&;<>`$]/.test(arg)))
    throw new Error(
      'Pipes, shell operators and shell variables are unsupported. Choose a wrapper executable instead.',
    )
  return args
}

export function commandArgs(operation: Operation, template: string, fields: CommandFields) {
  const values = tokenize(template)
  const args: string[] = []
  const seen = new Set<string>()
  for (const value of values) {
    if (value === '{modelFlags}' && operation === 'start') {
      if (seen.has('modelFlags')) throw new Error('Use {modelFlags} only once.')
      seen.add('modelFlags')
      args.push(...(fields.modelFlags ?? []))
      continue
    }
    const token = /\{([a-zA-Z]+)\}/g
    if (/[{}]/.test(value.replace(token, '')))
      throw new Error('Check the curly braces around each placeholder.')
    args.push(
      value.replace(token, (_raw, key: string) => {
        if (!allowed[operation].includes(key))
          throw new Error('Unknown placeholder {' + key + '} for this command.')
        if (key === 'modelFlags') throw new Error('Keep {modelFlags} as a separate argument.')
        seen.add(key)
        const input = fields[key as 'project' | 'thread' | 'title']
        if (input === undefined) throw new Error('Missing {' + key + '} in command input.')
        return input
      }),
    )
  }
  const destination = operation === 'send' ? 'thread' : 'project'
  if (operation !== 'projects' && operation !== 'environments' && !seen.has(destination))
    throw new Error('Add {' + destination + '} to target the selected ' + destination + '.')
  if (operation === 'start' && fields.modelFlags?.length && !seen.has('modelFlags')) {
    throw new Error('Add {modelFlags} to the start command or choose the project default model.')
  }
  return args
}

export function normalizedCommands(input?: Partial<CommandTemplates>) {
  const result: Partial<CommandTemplates> = {}
  for (const operation of operations) {
    const value = input?.[operation]
    if (
      value === undefined ||
      (typeof value === 'string' &&
        !/[\p{Cc}]/u.test(value) &&
        value.trim() === defaultCommands[operation])
    )
      continue
    try {
      if (operation !== 'environments' || value !== '')
        commandArgs(operation, value, { project: 'project', thread: 'thread', title: 'Title' })
      result[operation] = value.trim()
    } catch (reason) {
      throw new Error(
        commandLabels[operation] + ' — ' + (reason instanceof Error ? reason.message : String(reason)),
      )
    }
  }
  return Object.keys(result).length ? result : undefined
}

export const argumentPreview = (args: string[]) =>
  args
    .map((arg) => (!arg || /[\s"']/.test(arg) ? '"' + arg.replaceAll('"', '\\"') + '"' : arg))
    .join(' ')
