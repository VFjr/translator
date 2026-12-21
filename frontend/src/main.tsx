import {useEffect, useRef, useState} from 'react'
import {createRoot} from 'react-dom/client'
import {Turn, type Status} from './turn'
import {Microphone, type MicState} from './microphone'
import './style.css'

function App() {
  const [mic, setMic] = useState<MicState>('checking')
  const [status, setStatus] = useState<Status>('Standby')
  const [error, setError] = useState('')
  const [original, setOriginal] = useState('')
  const [translation, setTranslation] = useState('')
  const turn = useRef<Turn | null>(null)
  const pointer = useRef<number | null>(null)
  const microphone = useRef<Microphone | null>(null)

  function prepare() {
    if (document.hidden) return
    if (microphone.current?.needsNewStream) {
      microphone.current.close()
      microphone.current = null
    }
    if (microphone.current) {
      microphone.current.resume()
      return
    }
    setMic('checking')
    setError('')
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
      setError('Open over HTTPS to use the microphone.')
      setMic('retry')
      return
    }
    try {
      const device = new Microphone((state, message) => {
        if (microphone.current !== device) return
        if (state !== 'ready') turn.current?.stop()
        if (message) microphone.current = null
        setMic(state)
        setError(message ?? '')
      })
      microphone.current = device
      void device.prepare()
    } catch {
      setMic('retry')
      setError('Cannot initialise audio. Tap to try again.')
    }
  }

  useEffect(() => {
    const cancel = () => {
      pointer.current = null
      turn.current?.stop()
    }
    const hide = () => {
      cancel()
      microphone.current?.close()
      microphone.current = null
      setMic('checking')
    }
    const visibility = () => document.hidden ? hide() : prepare()
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', hide)
    window.addEventListener('pageshow', prepare)
    window.addEventListener('blur', cancel)
    prepare()
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', hide)
      window.removeEventListener('pageshow', prepare)
      window.removeEventListener('blur', cancel)
      hide()
    }
  }, [])

  function start() {
    if (status === 'Playing') turn.current?.stop()
    if (turn.current || mic !== 'ready' || !microphone.current) return
    setError('')
    try {
      turn.current = new Turn(microphone.current, (state, message) => {
        setStatus(state)
        if (state === 'Standby') turn.current = null
        if (message) setError(message)
        if (state === 'Listening') {
          setOriginal('')
          setTranslation('')
        }
      }, (source, text) => (source ? setOriginal : setTranslation)(old => old + text))
      turn.current.start()
    } catch { setError('Unable to start audio. Try reopening the app.') }
  }

  const listening = status === 'Listening'
  const label = mic === 'checking' ? 'Preparing microphone…' :
    mic === 'retry' ? 'Tap to enable microphone' :
    {Standby:'Hold to speak', Listening:'Release to translate',
                 Translating:'Translating…', Playing:'Hold to speak again'}[status]
  const indicator = mic === 'checking' ? 'Preparing' : mic === 'retry' ? 'Mic off' :
    status === 'Standby' ? 'Ready' : status
  return <main>
    <header>
      <div className="brand">
        <svg aria-hidden="true" width="36" height="32" viewBox="0 0 36 32" fill="currentColor">
          <path d="M6 13l4-4h18l-6-6 3-3 10 10-1 3zM30 19l-4 4H8l6 6-3 3L1 22l1-3z"/>
        </svg>
        <h1>English
          <svg aria-label="to and from" role="img" width="28" height="16" viewBox="0 0 28 16" fill="none" stroke="currentColor" strokeWidth="2.4">
            <path d="M2 8h24M8 2L2 8l6 6M20 2l6 6-6 6"/>
          </svg>
          <span lang="zh-Hans">中文</span>
        </h1>
      </div>
      <span className="status" data-state={indicator} role="status">{indicator}</span>
    </header>
    <article>
      <section>
        <h2>Original</h2>
        <p dir="auto" lang={/\p{Script=Han}/u.test(original) ? 'zh-Hans' : 'en'}>
          {original || <span>{listening ? 'Listening…' : 'Speak in either language'}</span>}
        </p>
      </section>
      <section>
        <h2>Translation</h2>
        <p dir="auto" lang={/\p{Script=Han}/u.test(translation) ? 'zh-Hans' : 'en'} aria-live="polite">
          {translation || <span>Translation will appear here</span>}
        </p>
      </section>
    </article>
    <footer>
      {error && <div role="alert">{error}</div>}
      <div className="controls">
        {[false,true].map(reverse => <div key={String(reverse)} aria-hidden="true" className={'wave ' + (reverse?'right':'')}>
          {[4,10,13,27,18,35,19,10,5].map((h,i) =>
            <i key={i} style={{height:h,animationDelay:(-i * .13)+'s'}}/>)}
        </div>)}
        <button className={listening ? 'recording' : ''} aria-label={label}
          disabled={mic === 'checking'}
          onClick={() => {if (mic === 'retry') prepare()}}
          onContextMenu={e => e.preventDefault()}
          onPointerDown={e => {
            if (mic !== 'ready' || !e.isPrimary || e.button !== 0 || (turn.current && status !== 'Playing')) return
            e.currentTarget.setPointerCapture(e.pointerId)
            pointer.current = e.pointerId
            start()
          }}
          onPointerUp={e => {if (pointer.current === e.pointerId) {
            pointer.current = null
            turn.current?.release()
          }}}
          onLostPointerCapture={e => {if (pointer.current === e.pointerId) turn.current?.stop()}}
          onPointerCancel={() => turn.current?.stop()}
          onKeyDown={e => {if (mic === 'ready' && [' ', 'Enter'].includes(e.key)) {e.preventDefault(); if (!e.repeat) start()}}}
          onKeyUp={e => {if ([' ', 'Enter'].includes(e.key)) turn.current?.release()}}>
          <svg aria-hidden="true" width="64" height="64" viewBox="0 0 48 48" stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none">
            <rect x="17" y="5" width="14" height="25" rx="7"/><path d="M10 22a14 14 0 0028 0M24 36v7m-7 0h14"/>
          </svg>
        </button>
      </div>
      <strong>{label}</strong>
    </footer>
  </main>
}

createRoot(document.getElementById('root')!).render(<App/>)
if ('serviceWorker' in navigator && import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js')
