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
  return <main>
    <header>
      <div className="brand">
        <svg width="31" height="32" viewBox="0 0 31 32" stroke="currentColor" strokeWidth="4" strokeLinecap="round">
          <path d="M3 14v5m6-11v16M15 3v26m6-20v14m6-10v6"/>
        </svg>
        <h1>English <svg width="28" height="24" viewBox="0 0 28 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 8h21l-5-5m5 13H3l5 5"/></svg> <span lang="zh-Hans">中文</span></h1>
      </div>
      <span className={'status ' + (status === 'Standby' ? '' : 'active')} role="status">{status}</span>
    </header>
    <article>
      <section>
        <h2><svg viewBox="0 0 24 24"><path d="M4 17l-1 4 6-2h9a3 3 0 003-3V6a3 3 0 00-3-3H6a3 3 0 00-3 3v8q0 2 1 3Z"/><path d="M8 9h8m-8 4h5"/></svg>Original</h2>
        <p dir="auto">{original || <span>{listening ? 'Listening…' : 'Speak in either language'}</span>}</p>
      </section>
      <section>
        <h2><svg viewBox="0 0 24 24"><path d="M3 9h4l5-5v16l-5-5H3zM16 8q4 4 0 8m3-11q7 7 0 14"/></svg>Translation</h2>
        <p dir="auto" aria-live="polite">{translation || <span>Translation will appear here</span>}</p>
      </section>
    </article>
    <footer>
      {error && <div role="alert">{error}</div>}
      <div className="controls">
        {[false,true].map(reverse => <div key={String(reverse)} className={'wave ' + (reverse?'right':'')}>
          {[4,8,16,10,24,14,32,18,12,22,38,24,12,18,8].map((h,i) =>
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
          <svg width="46" height="46" viewBox="0 0 48 48" stroke="currentColor" strokeWidth="3" strokeLinecap="round" fill="none">
            <rect x="17" y="5" width="14" height="25" rx="7"/><path d="M10 22a14 14 0 0028 0M24 36v7m-7 0h14"/>
          </svg>
        </button>
      </div>
      {mic !== 'ready' && <strong>{label}</strong>}
    </footer>
  </main>
}

createRoot(document.getElementById('root')!).render(<App/>)
if ('serviceWorker' in navigator && import.meta.env.PROD) void navigator.serviceWorker.register('/sw.js')
