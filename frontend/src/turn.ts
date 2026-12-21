import type {Microphone} from './microphone'

export type Status = 'Standby' | 'Listening' | 'Translating' | 'Playing'
type Update = (status: Status, message?: string) => void

export class Turn {
  private microphone: Microphone
  private context: AudioContext
  private capture?: ReturnType<Microphone['begin']>
  private sources = new Set<AudioBufferSourceNode>()
  private update: Update
  private caption: (source: boolean, text: string) => void
  private socket?: WebSocket
  private held = true
  private ready = false
  private ended = false
  private flushed = false
  private frames: Uint8Array<ArrayBuffer>[] = []
  private audio: ArrayBuffer[] = []
  private playUntil = 0
  private playbackTimer?: number
  private outputIdleSeconds = 2
  private timeout = window.setTimeout(() => this.stop('Session timed out.'), 125000)

  constructor(microphone: Microphone, update: Update, caption: (source: boolean, text: string) => void) {
    this.microphone = microphone
    this.context = microphone.context
    this.update = update
    this.caption = caption
  }

  start() {
    try {
      const pressed = performance.now()
      let first = true
      this.capture = this.microphone.begin(frame => {
        if (this.ended || this.flushed) return
        if (frame === null) {
          this.flushed = true
          if (this.ready) this.socket?.send('release')
          return
        }
        if (first) {
          first = false
          console.debug('First microphone frame (ms)', Math.round(performance.now() - pressed))
        }
        if (this.ready) this.socket?.send(frame)
        else this.frames.push(frame)
      })
      this.update('Listening')
      const protocol = location.protocol === "https:" ? "wss:" : "ws:"
      const ws = this.socket = new WebSocket(protocol + "//" + location.host + "/ws/translate")
      ws.binaryType = 'arraybuffer'
      ws.onmessage = ({data}) => {
        if (this.ended) return
        if (data instanceof ArrayBuffer) {
          if (this.held) this.audio.push(data)
          else this.play(data)
          return
        }
        const event = JSON.parse(data)
        switch (event.type) {
          case 'ready':
            this.outputIdleSeconds = event.outputIdleSeconds ?? 2
            this.ready = true
            for (const frame of this.frames) ws.send(frame)
            this.frames = []
            if (this.flushed) ws.send('release')
            break
          case 'released': this.release(); break
          case 'input': case 'output': this.caption(event.type === 'input', event.text); break
          case 'error': this.stop(event.text); break
          case 'done':
            ws.onclose = null
            this.release()
            this.finishAfterPlayback(0)
        }
      }
      ws.onclose = () => this.stop('Connection lost or busy. Try again.')
    } catch {
      this.stop('Unable to start recording. Check your connection and microphone.')
    }
  }

  release() {
    if (this.ended || !this.held) return
    this.held = false
    this.capture?.release()
    this.update('Translating')
    for (const chunk of this.audio) this.play(chunk)
    this.audio = []
  }

  private play(bytes: ArrayBuffer) {
    this.update('Playing')
    const samples = new Uint8Array(bytes)
    const buffer = this.context.createBuffer(1, samples.length, 24000)
    const channel = buffer.getChannelData(0)
    samples.forEach((byte, index) => {
      const code = 255 - byte
      const amplitude = (((code & 15) * 8 + 132) << ((code >> 4) & 7)) - 132
      channel[index] = amplitude / (code & 128 ? -32768 : 32768)
    })
    const source = this.context.createBufferSource()
    this.sources.add(source)
    source.onended = () => this.sources.delete(source)
    source.buffer = buffer
    source.connect(this.context.destination)
    this.playUntil = Math.max(this.playUntil, this.context.currentTime + 0.03)
    source.start(this.playUntil)
    this.playUntil += buffer.duration
    // Bound the wait even if the final WebSocket message never arrives.
    this.finishAfterPlayback(this.outputIdleSeconds + 3)
  }

  private finishAfterPlayback(grace: number) {
    clearTimeout(this.playbackTimer)
    const remaining = Math.max(0, this.playUntil - this.context.currentTime)
    this.playbackTimer = window.setTimeout(() => this.stop(), (remaining + grace) * 1000 + 80)
  }

  stop(message?: string) {
    if (this.ended) return
    this.ended = true
    clearTimeout(this.timeout)
    clearTimeout(this.playbackTimer)
    this.capture?.cancel()
    this.frames = []
    this.audio = []
    for (const source of this.sources) source.stop()
    this.sources.clear()
    this.socket?.close()
    this.update('Standby', message)
  }
}
