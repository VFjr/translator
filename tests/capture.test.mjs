import test from 'node:test'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import vm from 'node:vm'

const code = readFileSync(new URL('../frontend/public/capture.js', import.meta.url), 'utf8')
for (const sampleRate of [44100, 48000]) {
  test('24 kHz capture and release at ' + sampleRate, () => {
    const frames = []
    let processor
    vm.runInNewContext(code, {
      sampleRate,
      AudioWorkletProcessor: class {
        port = {postMessage: ({frame}) => frames.push(structuredClone(frame))}
      },
      registerProcessor: (_, Capture) => {processor = new Capture()}
    })
    const command = (type, id = 1) => processor.port.onmessage({data: {type, id}})
    const input = value => processor.process([[new Float32Array(128).fill(value)]])
    processor.process([[new Float32Array(sampleRate).fill(1)]])
    assert.equal(frames.length, 0)
    command('start')
    for (const value of [0, 1, -1]) {
      processor.process([[new Float32Array(sampleRate / 10).fill(value)]])
    }
    assert.equal(frames.length, 15)
    assert.ok(frames.every(frame => frame.length === 480))
    assert.deepEqual([frames[0][0],frames[5][0],frames[10][0]], [255,128,0])
    processor.process([[new Float32Array(128)]])
    command('release')
    assert.equal(frames[15].length, Math.floor(128 * 24000 / sampleRate))
    assert.equal(frames[16], null)
    input(1)
    command('start', 2)
    input(1)
    command('cancel', 2)
    assert.equal(frames.length, 17)
    command('start', 3)
    input(-1)
    command('release', 3)
    assert.equal(frames[17].length, Math.floor(128 * 24000 / sampleRate))
    assert.ok(frames[17].every(byte => byte === 0))
    assert.equal(frames[18], null)
  })
}
