// Average across input samples to convert the device rate to 24 kHz.
class Capture extends AudioWorkletProcessor {
  constructor() {
    super()
    this.frame = new Uint8Array(480)
    this.active = null
    this.port.onmessage = ({data: {type, id}}) => {
      if (type === 'start') {
        this.index = this.phase = this.sum = this.count = 0
        this.active = id
      } else if (this.active === id) {
        if (type === 'release') {
          if (this.index) this.port.postMessage({id, frame: this.frame.slice(0, this.index)})
          this.port.postMessage({id, frame: null})
        }
        this.frame.fill(0)
        this.active = null
      }
    }
  }
  process([input]) {
    if (this.active === null) return true
    for (const value of input[0] || []) {
      this.sum += value
      this.count++
      this.phase += 24000
      if (this.phase < sampleRate) continue
      this.phase -= sampleRate
      const sample = Math.round(this.sum / this.count * 32768)
      this.sum = this.count = 0
      const biased = Math.min(32635, Math.abs(sample)) + 132
      const shift = 24 - Math.clz32(biased)
      const packed = (shift << 4) | ((biased >> (shift + 3)) & 15)
      this.frame[this.index++] = packed ^ (sample < 0 ? 127 : 255)
      if (this.index === this.frame.length) {
        this.port.postMessage({id: this.active, frame: this.frame})
        this.index = 0
      }
    }
    return true
  }
}
registerProcessor('capture', Capture)
