export type MicState = 'checking' | 'ready' | 'retry'

// One audio graph per visible page. Only the worklet decides which samples
// leave the audio thread. No WebSocket exists just to keep the mic ready.
export class Microphone {
  readonly context = new AudioContext()
  private stream?: MediaStream
  private source?: MediaStreamAudioSourceNode
  private node?: AudioWorkletNode
  private closed = false
  private sequence = 0
  private report: (state: MicState, error?: string) => void

  constructor(report: (state: MicState, error?: string) => void) {
    this.report = report
  }

  async prepare() {
    const ctx = this.context
    try {
      // Call resume synchronously for a tap, but don't block on a promise
      // Safari may leave pending until the next user gesture.
      this.resume()
      const loadMic = navigator.mediaDevices.getUserMedia({
        audio: {channelCount: 1, echoCancellation: true, noiseSuppression: true}
      }).then(stream => {
        if (this.closed) stream.getTracks().forEach(track => track.stop())
        else this.stream = stream
      })
      await Promise.all([loadMic, ctx.audioWorklet.addModule('/capture.js?v=2')])
      if (this.closed || !this.stream) return
      const track = this.stream.getAudioTracks()[0]
      const node = this.node = new AudioWorkletNode(ctx, 'capture')
      node.onprocessorerror = () => this.fail('Audio capture stopped. Tap to retry.')
      track.onended = () => this.fail('Microphone disconnected. Tap to retry.')
      this.source = ctx.createMediaStreamSource(this.stream)
      this.source.connect(node)
      node.connect(ctx.destination)
      const refresh = () => {
        if (this.closed) return
        if (track.readyState === 'ended') return this.fail('Microphone disconnected. Tap to retry.')
        this.report(ctx.state === 'running' && !track.muted ? 'ready' : 'retry')
      }
      ctx.onstatechange = refresh
      track.onmute = track.onunmute = refresh
      this.resume()
      refresh()
    } catch (err) {
      this.fail(err instanceof DOMException && err.name === 'NotAllowedError'
        ? 'Allow microphone access in Safari, then tap to retry.'
        : 'Cannot prepare the microphone. Tap to retry.')
    }
  }

  resume() {
    if (this.context.state !== 'running') {
      void this.context.resume().catch(() => {
        if (!this.closed) this.report('retry')
      })
    }
  }

  get needsNewStream() {
    const track = this.stream?.getAudioTracks()[0]
    return this.closed || this.context.state === 'closed' || track?.muted || track?.readyState === 'ended'
  }

  private fail(message: string) {
    if (this.closed) return
    this.close()
    this.report('retry', message)
  }

  begin(receive: (frame: Uint8Array<ArrayBuffer> | null) => void) {
    if (!this.node || this.needsNewStream || this.context.state !== 'running') {
      throw new Error('Microphone is not ready')
    }
    const port = this.node.port
    const id = ++this.sequence
    port.onmessage = ({data}) => {
      if (data.id === id) receive(data.frame)
    }
    port.postMessage({type: 'start', id})
    return {
      release: () => port.postMessage({type: 'release', id}),
      cancel: () => {
        if (this.sequence !== id || this.closed) return
        port.onmessage = null
        port.postMessage({type: 'cancel', id})
      }
    }
  }

  close() {
    if (this.closed) return
    this.closed = true
    this.stream?.getTracks().forEach(track => track.stop())
    this.source?.disconnect()
    this.node?.disconnect()
    this.node?.port.close()
    void this.context.close()
  }
}
