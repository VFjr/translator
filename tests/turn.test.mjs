import test from 'node:test'
import assert from 'node:assert/strict'
import {Microphone} from '../frontend/src/microphone.ts'
import {Turn} from '../frontend/src/turn.ts'

function setup() {
  const calls = []
  const sockets = []
  const track = {readyState: 'live', stop() {this.readyState = 'ended'}}
  const stream = {getTracks: () => [track], getAudioTracks: () => [track]}
  const port = {
    postMessage: ({type}) => calls.push(type),
    deliver: (id, frame) => port.onmessage?.({data: {id, frame}}),
    close() {}
  }
  globalThis.window = globalThis
  globalThis.location = {protocol: 'https:', host: 'test'}
  navigator.mediaDevices = {getUserMedia: async () => {calls.push('mic'); return stream}}
  globalThis.AudioContext = class {
    state = 'running'
    currentTime = 0
    audioWorklet = {addModule: async () => calls.push('load')}
    createMediaStreamSource() {return {connect() {}, disconnect() {}}}
    createBuffer(_, length, rate) {
      return {duration: length / rate, getChannelData: () => new Float32Array(length)}
    }
    createBufferSource() {
      return {connect() {}, start() {calls.push('play')}, stop() {calls.push('stop')}}
    }
    close() {this.state = 'closed'}
    async resume() {this.state = 'running'; this.onstatechange?.()}
  }
  globalThis.AudioWorkletNode = class {port = port; connect() {}; disconnect() {}}
  globalThis.WebSocket = class {
    sent = []
    constructor() {calls.push('socket'); sockets.push(this)}
    event(type) {this.onmessage({data: JSON.stringify({type})})}
    send(frame) {this.sent.push(frame)}
    close() {this.closed = true}
  }
  const mic = new Microphone(state => calls.push(state))
  const turn = () => new Turn(mic, state => calls.push(state), () => {})
  return {mic, turn, port, calls, sockets, track, stream}
}

test('reuse the mic across delayed connection, early release and interrupted playback', async t => {
  const {mic, turn, port, calls, sockets, track} = setup()
  await mic.prepare()
  assert.deepEqual(calls, ['mic', 'load', 'ready'])
  const first = turn()
  t.after(() => first.stop())
  first.start()
  assert.deepEqual(calls.slice(-3), ['start', 'Listening', 'socket'])
  const frame = new Uint8Array([1, 2])
  port.deliver(1, frame)
  first.release()
  port.deliver(1, frame.slice(1))
  port.deliver(1, null)
  assert.deepEqual(sockets[0].sent, [])
  sockets[0].event('ready')
  assert.deepEqual(sockets[0].sent, [frame, frame.slice(1), 'release'])
  sockets[0].onmessage({data: frame.buffer})
  first.stop()
  assert.ok(calls.includes('stop'))
  assert.ok(sockets[0].closed)
  assert.equal(track.readyState, 'live')
  const second = turn()
  t.after(() => second.stop())
  second.start()
  sockets[1].event('ready')
  port.deliver(1, frame)
  port.deliver(2, frame)
  second.release()
  port.deliver(2, null)
  assert.deepEqual(sockets[1].sent, [frame, 'release'])
  second.stop()
  assert.equal(calls.filter(x => x === 'mic').length, 1)
  assert.equal(calls.filter(x => x === 'load').length, 1)
  mic.close()
  assert.equal(track.readyState, 'ended')
  assert.equal(mic.context.state, 'closed')
})

test('a pending permission grant after hiding cannot reopen the mic', async () => {
  const {mic, track, stream, calls} = setup()
  const pending = Promise.withResolvers()
  navigator.mediaDevices.getUserMedia = () => pending.promise
  const preparing = mic.prepare()
  mic.close()
  pending.resolve(stream)
  await preparing
  assert.equal(track.readyState, 'ended')
  assert.ok(!calls.includes('ready'))
})

test('tap can resume a suspended context without another mic request', async () => {
  const {mic, calls} = setup()
  mic.context.state = 'suspended'
  const resume = mic.context.resume
  mic.context.resume = () => new Promise(() => {})
  await mic.prepare()
  assert.equal(calls.at(-1), 'retry')
  mic.context.resume = resume
  mic.resume()
  assert.equal(calls.at(-1), 'ready')
  mic.close()
})

test('a muted track cannot start a recording and is eligible for replacement', async () => {
  const {mic, track, sockets, calls} = setup()
  await mic.prepare()
  track.muted = true
  track.onmute()
  assert.equal(calls.at(-1), 'retry')
  assert.ok(mic.needsNewStream)
  assert.throws(() => mic.begin(() => {}))
  assert.equal(sockets.length, 0)
  track.muted = false
  track.onunmute()
  assert.equal(calls.at(-1), 'ready')
  mic.close()
})
