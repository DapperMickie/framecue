import { useState } from 'react'
import { type FileOverrides, type PickerKey, type StudioInfo } from '../shared/bridge'
import { messageOf } from '../shared/format'
import { Notice, Spinner } from './components'
import { FolderOpenIcon } from './icons'

export interface SettingsProps {
  info: StudioInfo
  pending: boolean
  setPending: (pending: boolean) => void
}

export function PathInput({
  label,
  name,
  value,
  placeholder,
  onChange,
  onError,
  disabled = false,
}: {
  label: string
  name: PickerKey
  value?: string
  placeholder: string
  onChange: (value: string) => void
  onError: (error: string) => void
  disabled?: boolean
}) {
  async function pick() {
    try {
      const file = await window.studio.chooseSetting(name)
      if (file) onChange(file)
    } catch (reason) {
      onError(messageOf(reason))
    }
  }
  return (
    <div className="field">
      <div className="label-row">
        <label htmlFor={name}>{label}</label>
        {value && !disabled && (
          <button
            className="setting-reset"
            type="button"
            aria-label={'Reset ' + label}
            onClick={() => onChange('')}
          >
            Reset
          </button>
        )}
      </div>
      <div className="row path-input">
        <input
          id={name}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          maxLength={4096}
          value={value ?? ''}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          title={value || placeholder}
        />
        <button
          className="secondary small"
          type="button"
          disabled={disabled}
          title={'Choose ' + label}
          aria-label={'Choose ' + label}
          onClick={() => void pick()}
        >
          <FolderOpenIcon size={18} />
          <span>Browse</span>
        </button>
      </div>
    </div>
  )
}

export function AdvancedSettings({
  info,
  pending,
  setPending,
  saved,
  canSwitch,
}: SettingsProps & {
  canSwitch: boolean
  saved: (files: FileOverrides) => Promise<void>
}) {
  const [values, setValues] = useState<FileOverrides>(info.files)
  const [error, setError] = useState('')
  function update(key: keyof FileOverrides, value: string) {
    setValues((old) => ({ ...old, [key]: value }))
    setError('')
  }

  async function submit() {
    setPending(true)
    setError('')
    try {
      await saved(values)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setPending(false)
    }
  }

  return (
    <form
      className="advanced-settings"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      <fieldset disabled={pending}>
        <PathInput
          label="Recordings folder"
          name="directory"
          disabled={!canSwitch}
          value={values.directory}
          placeholder={info.files.directory ? 'Default recordings folder' : info.directory}
          onChange={(path) => update('directory', path)}
          onError={setError}
        />
        <p className="fine">
          {canSwitch
            ? 'Changing folders switches libraries. Existing recordings stay in their original folder.'
            : 'Return to the studio to switch recording folders.'}
        </p>
        <div className="field">
          <label htmlFor="filename-prefix">Recording name prefix</label>
          <input
            id="filename-prefix"
            value={values.filenamePrefix ?? ''}
            spellCheck={false}
            placeholder="Framecue"
            onChange={(event) => update('filenamePrefix', event.target.value)}
            maxLength={48}
          />
          <small className="filename-example">
            {values.filenamePrefix?.trim() || 'Framecue'}-<span>unique-id</span>.webm
          </small>
        </div>
        <div className="settings-divider">
          <strong>Media tools</strong>
          <p className="fine">
            Leave these blank for the bundled tools. Choose only trusted executables.
          </p>
        </div>
        <PathInput
          label="FFmpeg"
          name="ffmpegPath"
          value={values.ffmpegPath}
          placeholder="Bundled FFmpeg"
          onError={setError}
          onChange={(path) => update('ffmpegPath', path)}
        />
        <PathInput
          label="App audio helper"
          name="audioPath"
          value={values.audioPath}
          placeholder="Bundled framecue-audio"
          onError={setError}
          onChange={(path) => update('audioPath', path)}
        />
      </fieldset>
      {error && <Notice>{error}</Notice>}
      <div className="settings-footer">
        <button
          type="button"
          className="quiet"
          disabled={pending}
          onClick={() => {
            setValues(canSwitch ? {} : { directory: info.files.directory })
            setError('')
          }}
        >
          Restore defaults
        </button>
        <button type="submit" className="primary" disabled={pending}>
          {pending && <Spinner />}Save changes
        </button>
      </div>
    </form>
  )
}
