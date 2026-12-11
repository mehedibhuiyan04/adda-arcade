// Networking layer. Two backends share one tiny interface:
//   - "p2p"   : real internet play via Trystero (WebRTC, Nostr relays for the handshake)
//   - "local" : BroadcastChannel between tabs of the same browser (offline testing)
//
// Interface: { selfId, send(type, data, to?), on(type, fn), onJoin(fn), onLeave(fn), leave(), peers() }

const APP_ID = 'mehedibhuiyan04/adda-arcade/v1'

function makeEmitter() {
  const handlers = {}
  return {
    on(type, fn) { (handlers[type] ||= []).push(fn) },
    emit(type, ...args) { (handlers[type] || []).forEach(fn => { try { fn(...args) } catch (e) { console.error(e) } }) }
  }
}

export async function connect(roomCode, { backend = 'p2p' } = {}) {
  return backend === 'local' ? connectLocal(roomCode) : connectP2P(roomCode)
}

async function connectP2P(roomCode) {
  const { joinRoom } = await import('./vendor/trystero.js')
  const ev = makeEmitter()
  const room = joinRoom(
    {
      appId: APP_ID,
      identity: 'none', // every tab is its own player
      password: 'adda-' + roomCode // encrypts the handshake so strangers on the relay can't read it
    },
    'room-' + roomCode
  )
  const action = room.makeAction('m')
  const self = await room.getSelf()
  const peers = new Set()

  action.onMessage((msg, { peerId }) => {
    if (msg && typeof msg.t === 'string') ev.emit('msg', msg.t, msg.d, peerId)
  })
  room.onPeerJoin(({ peerId }) => { if (!peers.has(peerId)) { peers.add(peerId); ev.emit('join', peerId) } })
  room.onPeerLeave(({ peerId }) => { if (peers.delete(peerId)) ev.emit('leave', peerId) })
  room.onError?.(err => console.warn('[net]', err))

  return {
    selfId: self.peerId,
    backend: 'p2p',
    peers: () => [...peers],
    send(t, d, to) {
      if (!peers.size) return
      action.send({ t, d }, to ? { target: to } : undefined).catch(() => {})
    },
    on(t, fn) { ev.on('msg', (type, d, from) => { if (type === t) fn(d, from) }) },
    onAny(fn) { ev.on('msg', fn) },
    onJoin(fn) { ev.on('join', fn) },
    onLeave(fn) { ev.on('leave', fn) },
    leave() { room.leave().catch(() => {}) }
  }
}

function connectLocal(roomCode) {
  const ev = makeEmitter()
  const selfId = 'L' + Math.random().toString(36).slice(2, 10)
  const bc = new BroadcastChannel('adda-local-' + roomCode)
  const lastSeen = new Map()
  const post = m => bc.postMessage({ ...m, from: selfId })

  const touch = id => {
    const known = lastSeen.has(id)
    lastSeen.set(id, Date.now())
    if (!known) ev.emit('join', id)
  }
  bc.onmessage = ({ data: m }) => {
    if (!m || m.from === selfId) return
    if (m.to && m.to !== selfId) return
    if (m.k === 'bye') { if (lastSeen.delete(m.from)) ev.emit('leave', m.from); return }
    const isNew = !lastSeen.has(m.from)
    touch(m.from)
    if (m.k === 'hello' && isNew) post({ k: 'hello' })
    if (m.k === 'msg') ev.emit('msg', m.t, m.d, m.from)
  }
  const beat = setInterval(() => {
    post({ k: 'hello' })
    const now = Date.now()
    for (const [id, t] of lastSeen) if (now - t > 4000) { lastSeen.delete(id); ev.emit('leave', id) }
  }, 1000)
  addEventListener('pagehide', () => post({ k: 'bye' }))
  setTimeout(() => post({ k: 'hello' }), 50)

  return Promise.resolve({
    selfId,
    backend: 'local',
    peers: () => [...lastSeen.keys()],
    send(t, d, to) { post({ k: 'msg', t, d, to }) },
    on(t, fn) { ev.on('msg', (type, d, from) => { if (type === t) fn(d, from) }) },
    onAny(fn) { ev.on('msg', fn) },
    onJoin(fn) { ev.on('join', fn) },
    onLeave(fn) { ev.on('leave', fn) },
    leave() { post({ k: 'bye' }); clearInterval(beat); bc.close() }
  })
}
