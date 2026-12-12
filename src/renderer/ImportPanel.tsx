import { useEffect, useRef, useState } from 'react'
import { DeviceMobileIcon, FileVideoIcon, QrCodeIcon, UploadSimpleIcon } from './icons'
import type { ImportProgress, Network } from '../shared/bridge'
import type { Clip } from '../shared/types'
import { messageOf } from '../shared/format'
import { Modal, Notice, Select, Spinner } from './components'

export function ImportPanel({ close, imported }: { close: () => void; imported: (clip: Clip) => void }) {
  const [phone, setPhone] = useState(false)
  const [networks, setNetworks] = useState<Network[]>()
  const [address, setAddress] = useState('')
  const [progress, setProgress] = useState<ImportProgress>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [cancelling, setCancelling] = useState(false)
  const closing = useRef(false)

  useEffect(() => {
    void window.studio
      .networks()
      .then((list) => {
        setNetworks(list)
        setAddress(list[0]?.address ?? '')
      })
      .catch((reason) => setError(messageOf(reason)))
    return window.studio.onImport(setProgress)
  }, [])

  async function begin() {
    if (busy) return
    setBusy(true)
    setError('')
    setProgress(undefined)
    try {
      const clip = await window.studio.importVideo(phone ? address : undefined)
      if (clip) imported(clip)
    } catch (reason) {
      setError(messageOf(reason))
    } finally {
      setBusy(false)
      setProgress(undefined)
      if (closing.current) close()
    }
  }

  function cancel() {
    if (!busy) {
      close()
      return
    }
    closing.current = true
    setCancelling(true)
    void window.studio.cancelImport()
  }

  return (
    <Modal title={phone ? 'Transfer from phone' : 'Import a recording'} close={cancel} busy={cancelling}>
      <div className="import-panel form-stack">
        {!busy && (
          <>
            <div className="segment">
              <button
                aria-pressed={!phone}
                onClick={() => {
                  setPhone(false)
                  setError('')
                }}
              >
                <FileVideoIcon />
                This computer
              </button>
              <button
                aria-pressed={phone}
                onClick={() => {
                  setPhone(true)
                  setError('')
                }}
              >
                <DeviceMobileIcon />
                Phone
              </button>
            </div>
            {phone ? (
              <>
                <p>
                  Record your screen with the microphone on, then scan a one-time code to choose the
                  video on your iPhone or Android device.
                </p>
                {networks && !networks.length ? (
                  <Notice>
                    Connect both devices to the same private Wi-Fi network. You can also transfer the
                    file by cable and import it from this computer.
                  </Notice>
                ) : (
                  <div className="field">
                    <label htmlFor="network">Computer’s local address</label>
                    <Select
                      id="network"
                      value={address}
                      onChange={(event) => setAddress(event.target.value)}
                    >
                      {networks?.map((n) => (
                        <option key={n.address} value={n.address}>
                          {n.name} · {n.address}
                        </option>
                      ))}
                    </Select>
                  </div>
                )}
                <p className="fine">
                  Only use a network you trust. The phone page uses local HTTP and encrypts the video
                  before sending. Anyone with the code can send one video. The receiver closes after five
                  idle minutes.
                </p>
                <button className="primary full" disabled={!address} onClick={() => void begin()}>
                  <QrCodeIcon />
                  Show transfer code
                </button>
              </>
            ) : (
              <>
                <p>
                  Open a video from a phone, OBS, or another recorder. Review it here before choosing a
                  T3 Code thread.
                </p>
                <p className="fine">
                  MP4, MOV or WebM, up to 2 GB. Framecue creates a local copy and leaves the original in
                  place.
                </p>
                <button className="primary full" onClick={() => void begin()}>
                  <UploadSimpleIcon />
                  Choose video
                </button>
              </>
            )}
          </>
        )}
        {busy && (
          <>
            {progress?.stage === 'waiting' ? (
              <>
                <p>
                  On your phone, scan this QR code on the same trusted Wi-Fi. Choose a video, then tap{' '}
                  <strong>Send to desktop</strong>.
                </p>
                <img className="qr" src={progress.qr} alt="Scan to transfer one video to Framecue" />
                <p className="fine">
                  Keep this window open. The code expires after five minutes. If the page won’t open,
                  check the selected network or transfer by cable.
                </p>
              </>
            ) : progress ? (
              <>
                <div className="row import-progress">
                  <Spinner />
                  {progress.stage === 'uploading' ? 'Receiving video' : 'Preparing video for playback'}
                </div>
                <progress aria-label="Video transfer" max="100" value={progress.percent} />
                <p role="status">{progress.percent}%</p>
              </>
            ) : (
              <div className="loading">
                <Spinner />
                {phone ? 'Starting local transfer' : 'Waiting for a video'}
              </div>
            )}
            <button className="secondary full" onClick={cancel} disabled={cancelling}>
              {cancelling ? 'Cancelling…' : 'Cancel'}
            </button>
          </>
        )}
        {error && <Notice>{error}</Notice>}
      </div>
    </Modal>
  )
}
