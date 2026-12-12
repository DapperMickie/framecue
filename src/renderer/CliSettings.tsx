import { useState } from 'react'
import type { CliCheck, T3Paths } from '../shared/bridge'
import {
  argumentPreview,
  commandArgs,
  commandLabels,
  defaultCommands,
  normalizedCommands,
  type Operation,
} from '../shared/commands'
import { messageOf } from '../shared/format'
import { PathInput, type SettingsProps } from './AdvancedSettings'
import { LocalFile, Notice, Spinner } from './components'
import { CaretRightIcon, CheckCircleIcon, TerminalWindowIcon } from './icons'

function Preview({
  action,
  launcher,
  template,
}: {
  action: Operation
  launcher: string
  template: string
}) {
  try {
    const args = commandArgs(action, template, {
      project: 'demo-project',
      thread: 'demo-thread',
      title: 'Screen review',
      modelFlags: [
        '--provider',
        'codex',
        '--model',
        'gpt-6.3-astra',
        '--option',
        'reasoningEffort=medium',
      ],
    })
    return <code className="command-example">{argumentPreview([launcher, ...args])}</code>
  } catch (error) {
    return <small className="argument-error">{messageOf(error)}</small>
  }
}

export function CliSettings({
  info,
  pending,
  setPending,
  saved,
}: SettingsProps & { saved: (paths: T3Paths) => void }) {
  const [fields, setFields] = useState<T3Paths>(info.paths)
  const [error, setError] = useState('')
  const [action, setAction] = useState<Operation>('start')
  const [result, setResult] = useState<CliCheck>()
  const [testing, setTesting] = useState(false)
  const commands = { ...defaultCommands, ...fields.commands }

  function edit(updates: T3Paths) {
    setFields((draft) => ({ ...draft, ...updates }))
    setError('')
    setResult(undefined)
  }

  async function submit(test: boolean) {
    setError('')
    setPending(true)
    setTesting(test)
    try {
      const settings = { ...fields, commands: normalizedCommands(fields.commands) }
      if (test) setResult(await window.studio.testCli(settings))
      else saved(await window.studio.saveCli(settings))
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setTesting(false)
      setPending(false)
    }
  }

  function template(operation: Operation) {
    const id = 'command-' + operation
    const reset = () => {
      edit({ commands: { ...commands, [operation]: defaultCommands[operation] } })
      setAction(operation === 'projects' ? 'list' : operation)
    }
    return (
      <div className="field" key={operation}>
        <div className="label-row">
          <label htmlFor={id}>{commandLabels[operation]}</label>
          {commands[operation] !== defaultCommands[operation] && (
            <button
              type="button"
              className="setting-reset"
              aria-label={'Reset ' + commandLabels[operation]}
              onClick={reset}
            >
              Reset
            </button>
          )}
        </div>
        <input
          id={id}
          className="cli-input"
          spellCheck={false}
          maxLength={1024}
          autoComplete="off"
          value={commands[operation]}
          placeholder={
            operation === 'projects' ? 'Use the local T3 project catalog' : defaultCommands[operation]
          }
          onFocus={() => setAction(operation)}
          onChange={(e) => edit({ commands: { ...commands, [operation]: e.target.value } })}
        />
      </div>
    )
  }
  return (
    <form
      className="advanced-settings cli"
      onSubmit={(event) => {
        event.preventDefault()
        void submit(false)
      }}
    >
      <fieldset disabled={pending}>
        <PathInput
          name="cliPath"
          label="Launcher name or full path"
          placeholder="Auto-detect t3"
          value={fields.cliPath}
          onError={setError}
          onChange={(cliPath) => edit({ cliPath })}
        />
        <details className="extra-paths">
          <summary>
            <CaretRightIcon size={14} weight="bold" />
            Profile and project lookup
          </summary>
          <div>
            <PathInput
              name="baseDir"
              label="T3 data folder"
              placeholder="Default T3 profile"
              value={fields.baseDir}
              onChange={(baseDir) => edit({ baseDir })}
              onError={setError}
            />
            <PathInput
              name="projectDir"
              label="Preferred project folder"
              placeholder="Most recent project"
              value={fields.projectDir}
              onChange={(projectDir) => edit({ projectDir })}
              onError={setError}
            />
            {template('projects')}
            <small>
              Optional wrapper command returning a JSON array with a projectId and name for each project.
            </small>
            {template('environments')}
            <small>Leave blank to turn off linked environment discovery.</small>
          </div>
        </details>
        <div className="settings-divider">
          <strong>Command arguments</strong>
          <p className="fine">
            Use a trusted CLI that returns T3 JSON. Framecue passes the prompt through stdin. Each
            placeholder expands to separate arguments.
          </p>
        </div>
        {template('list')}
        {template('start')}
        {template('send')}
        <div className="command-preview">
          <span>
            <TerminalWindowIcon size={16} />
            Example · {commandLabels[action]}
          </span>
          {action === 'projects' && !commands.projects ? (
            <small>Read projects from the local T3 data folder.</small>
          ) : action === 'environments' && !commands.environments ? (
            <small>Use only this computer.</small>
          ) : (
            <Preview
              action={action}
              launcher={result?.path || fields.cliPath || 't3'}
              template={commands[action]}
            />
          )}
        </div>
      </fieldset>
      {error && <Notice>{error}</Notice>}
      {result && (
        <div role="status" className="cli-result">
          <CheckCircleIcon weight="fill" size={20} />
          <div className="grow">
            <strong>
              Connected · {result.projects} {result.projects === 1 ? 'project' : 'projects'}
            </strong>
            <small>
              {result.threads} {result.threads === 1 ? 'thread' : 'threads'} in {result.project}
            </small>
            <LocalFile>{result.path}</LocalFile>
          </div>
        </div>
      )}
      <div className="settings-footer">
        <button
          type="button"
          className="quiet"
          disabled={pending}
          onClick={() => {
            setFields({})
            setError('')
            setResult(undefined)
            setAction('start')
          }}
        >
          Restore defaults
        </button>
        <button
          type="button"
          className="secondary small"
          disabled={pending}
          onClick={() => void submit(true)}
          title="Run only the project and thread list commands"
        >
          {testing ? <Spinner /> : <TerminalWindowIcon size={17} />}Test CLI
        </button>
        <button type="submit" className="primary" disabled={pending}>
          {pending && !testing && <Spinner />}Save changes
        </button>
      </div>
    </form>
  )
}
