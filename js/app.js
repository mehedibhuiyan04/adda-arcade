import { connect } from './net.js'
import { t, getLang, setLang, onLangChange } from './i18n.js'
import * as Haggle from './games/haggle.js'
import * as Kite from './games/kite.js'

const GAMES = { haggle: Haggle, kite: Kite }
const AVATARS = ['🦁', '🐯', '🦊', '🐼', '🐸', '🐵', '🦉', '🐙', '🦄', '🐝', '🐢', '🦜', '🐳', '🐲', '🦩', '🐨']
const CODE_CHARS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
const backend = new URLSearchParams(location.search).has('local') ? 'local' : 'p2p'

const $app = document.getElementById('app')
const $toasts = document.getElementById('toasts')

export const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))

export function toast(msg, kind = '') {
  const el = document.createElement('div')
  el.className = 'toast ' + kind
  el.textContent = msg
  $toasts.appendChild(el)
  setTimeout(() => el.classList.add('out'), 3200)
  setTimeout(() => el.remove(), 3700)
}

// ---------- profile ----------
const me = {
  name: localStorage.getItem('adda.name') || '',
  avatar: localStorage.getItem('adda.avatar') || AVATARS[Math.floor(Math.random() * AVATARS.length)]
}

// ---------- session ----------
let S = null // current room session

function sortedPlayers() {
  return [...S.players.entries()]
    .map(([id, p]) => ({ id, ...p }))
    .sort((a, b) => a.joinedAt - b.joinedAt || (a.id < b.id ? -1 : 1))
}
function computeHost() {
  const list = sortedPlayers()
  return list.length ? list[0].id : S.net.selfId
}
const isHost = () => S && S.hostId === S.net.selfId
const nameOf = id => S?.players.get(id)?.name || '???'

function hostSync(to) {
  if (!isHost()) return
  S.net.send('lobby', { game: S.lobby.game, settings: S.lobby.settings, phase: S.lobby.phase }, to)
}

function refreshHost() {
  const prev = S.hostId
  S.hostId = computeHost()
  if (prev && prev !== S.hostId && S.hostId === S.net.selfId) {
    toast(t('hostLeft'))
    if (S.game) S.game.becomeHost?.()
    else hostSync()
  }
}

async function enterRoom(code) {
  code = code.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8)
  if (!code) return
  if (!me.name.trim()) me.name = 'Player' + Math.floor(Math.random() * 90 + 10)
  localStorage.setItem('adda.name', me.name)
  localStorage.setItem('adda.avatar', me.avatar)
  history.replaceState(null, '', location.pathname + location.search + '#' + code)

  renderConnecting(code)
  const net = await connect(code, { backend })
  S = {
    net, code,
    players: new Map(),
    hostId: null,
    lobby: { game: 'kite', settings: { haggle: { minutes: 5 }, kite: { minutes: 2, bots: 1 } }, phase: 'lobby' },
    game: null,
    gameName: null,
    chat: [],
    chatListeners: new Set(),
    spectating: false,
    createdAt: Date.now()
  }
  const hello = () => ({ name: me.name, avatar: me.avatar, joinedAt: S.myJoinedAt })
  S.myJoinedAt = Date.now()
  S.players.set(net.selfId, { name: me.name, avatar: me.avatar, joinedAt: S.myJoinedAt })
  S.hostId = net.selfId

  net.onJoin(id => net.send('hello', hello(), id))
  net.on('hello', (p, from) => {
    const isNew = !S.players.has(from)
    S.players.set(from, { name: String(p.name || '?').slice(0, 20), avatar: String(p.avatar || '🙂').slice(0, 4), joinedAt: +p.joinedAt || Date.now() })
    refreshHost()
    if (isNew) {
      if (Date.now() - S.createdAt > 3000) toast(t('playerJoined', nameOf(from)))
      if (isHost()) {
        hostSync(from)
        if (S.game) {
          net.send('start', { game: S.gameName, settings: S.lobby.settings[S.gameName], late: true }, from)
          S.game.onJoin?.(from)
        }
      }
    }
    render()
  })
  net.onLeave(id => {
    if (!S.players.has(id)) return
    const n = nameOf(id)
    S.players.delete(id)
    refreshHost()
    S.game?.onLeave?.(id)
    toast(t('playerLeft', n))
    render()
  })
  net.on('lobby', (l, from) => {
    if (from !== S.hostId) return
    S.lobby.game = l.game in GAMES ? l.game : 'kite'
    S.lobby.settings = l.settings || S.lobby.settings
    if (l.phase === 'lobby' && S.game) stopGame()
    render()
  })
  net.on('start', (d, from) => {
    if (from !== S.hostId && !d.late) return
    startGame(d.game, d.settings, !!d.late)
  })
  net.on('end', (d, from) => { if (from === S.hostId) { stopGame(); render() } })
  net.on('chat', (d, from) => pushChat(from, d.text))
  net.onAny((type, d, from) => {
    if (type.startsWith('g:') && S.game) S.game.onMsg(type.slice(2), d, from)
  })

  render()
  setTimeout(() => { if (S && S.players.size === 1) { S.slow = true; render() } }, 15000)
}

function leaveRoom() {
  if (!S) return
  stopGame()
  S.net.leave()
  S = null
  history.replaceState(null, '', location.pathname + location.search)
  render()
}

// ---------- chat ----------
function pushChat(from, text) {
  text = String(text || '').slice(0, 200)
  if (!text) return
  S.chat.push({ from, name: nameOf(from), avatar: S.players.get(from)?.avatar || '', text, at: Date.now() })
  if (S.chat.length > 80) S.chat.shift()
  S.chatListeners.forEach(fn => fn())
}
function sendChat(text) {
  text = text.trim()
  if (!text || !S) return
  S.net.send('chat', { text })
  pushChat(S.net.selfId, text)
}

// Mount a chat widget into a container element
export function mountChat(el) {
  if (!S) return () => {}
  el.innerHTML = `
    <div class="chat">
      <div class="chat-log"></div>
      <form class="chat-form"><input maxlength="200" placeholder="${esc(t('chatPh'))}" /><button>${esc(t('send'))}</button></form>
    </div>`
  const log = el.querySelector('.chat-log')
  const draw = () => {
    log.innerHTML = S.chat.map(m => `<div class="msg ${m.from === S.net.selfId ? 'mine' : ''}"><b>${esc(m.avatar)} ${esc(m.name)}</b> ${esc(m.text)}</div>`).join('')
    log.scrollTop = log.scrollHeight
  }
  el.querySelector('form').onsubmit = e => {
    e.preventDefault()
    const inp = e.target.querySelector('input')
    sendChat(inp.value)
    inp.value = ''
  }
  draw()
  S.chatListeners.add(draw)
  return () => S?.chatListeners.delete(draw)
}

// ---------- games ----------
function makeCtx(root) {
  const ctx = {
    root,
    selfId: S.net.selfId,
    isHost,
    hostId: () => S.hostId,
    players: sortedPlayers,
    name: nameOf,
    avatar: id => S.players.get(id)?.avatar || '🙂',
    settings: S.lobby.settings[S.gameName],
    toast,
    mountChat,
    // client -> host (applied locally if we are the host)
    toHost(type, data) {
      if (isHost()) S.game?.onMsg(type, data, S.net.selfId)
      else S.net.send('g:' + type, data, S.hostId)
    },
    // host -> everyone (applied locally too)
    broadcast(type, data) {
      S.net.send('g:' + type, data)
      S.game?.onMsg(type, data, S.net.selfId)
    },
    sendTo(id, type, data) {
      if (id === S.net.selfId) S.game?.onMsg(type, data, S.net.selfId)
      else S.net.send('g:' + type, data, id)
    },
    endGame() {
      if (!isHost()) return
      S.net.send('end', {})
      stopGame()
      render()
    }
  }
  return ctx
}

function startGame(name, settings, late) {
  if (!GAMES[name]) return
  stopGame()
  S.gameName = name
  if (settings) S.lobby.settings[name] = settings
  S.lobby.phase = 'game'
  $app.innerHTML = `<div class="game-root ${name}"></div>`
  const root = $app.querySelector('.game-root')
  S.game = GAMES[name].create(makeCtx(root), { late })
}
function stopGame() {
  if (!S) return
  S.game?.destroy?.()
  S.game = null
  S.gameName = null
  S.lobby.phase = 'lobby'
}
function hostStart() {
  if (!isHost()) return
  const g = S.lobby.game
  const min = GAMES[g].MIN_PLAYERS || 1
  if (S.players.size < min) return toast(t('needPlayers', min))
  S.net.send('start', { game: g, settings: S.lobby.settings[g] })
  startGame(g, S.lobby.settings[g], false)
}

// ---------- rendering ----------
let unmountChat = null
function render() {
  if (S && S.game) return S.game.render?.()
  unmountChat?.()
  unmountChat = null
  if (!S) return renderHome()
  renderLobby()
}

function langToggle() {
  return `<div class="lang-toggle">
    <button data-lang="en" class="${getLang() === 'en' ? 'on' : ''}">EN</button>
    <button data-lang="bn" class="${getLang() === 'bn' ? 'on' : ''}">বাংলা</button>
  </div>`
}
function bindLang() {
  $app.querySelectorAll('[data-lang]').forEach(b => (b.onclick = () => setLang(b.dataset.lang)))
}

function logo() {
  return `<header class="brand">
    <div class="logo"><span class="kite-mark"></span><h1>Adda Arcade <small>আড্ডা আর্কেড</small></h1></div>
    ${langToggle()}
  </header>`
}

function renderHome() {
  const hashCode = location.hash.slice(1).toUpperCase()
  $app.innerHTML = `
  <div class="screen home">
    ${logo()}
    <p class="tagline">${esc(t('tagline'))}</p>
    <div class="card profile">
      <label>${esc(t('yourName'))}</label>
      <div class="row">
        <button class="avatar-btn" title="avatar">${esc(me.avatar)}</button>
        <input id="name" maxlength="20" placeholder="${esc(t('namePh'))}" value="${esc(me.name)}" autocomplete="nickname" />
      </div>
      <div class="avatars hidden">${AVATARS.map(a => `<button data-av="${a}">${a}</button>`).join('')}</div>
    </div>
    <div class="card actions">
      ${hashCode ? `
        <button class="btn big primary" id="join-hash">${esc(t('joinRoom'))} <b>${esc(hashCode)}</b></button>
        <div class="or">${esc(t('or'))}</div>
        <button class="btn" id="create">${esc(t('createRoom'))}</button>
      ` : `
        <button class="btn big primary" id="create">${esc(t('createRoom'))}</button>
        <div class="or">${esc(t('or'))}</div>
        <form class="row" id="join-form">
          <input id="code" maxlength="8" placeholder="${esc(t('codePh'))}" autocapitalize="characters" />
          <button class="btn">${esc(t('joinRoom'))}</button>
        </form>
      `}
    </div>
    <div class="game-teasers">
      <div class="teaser haggle"><div class="ico">🧺</div><div><h3>${esc(t('haggleName'))}</h3><p>${esc(t('haggleDesc'))}</p></div></div>
      <div class="teaser kite"><div class="ico">🪁</div><div><h3>${esc(t('kiteName'))}</h3><p>${esc(t('kiteDesc'))}</p></div></div>
    </div>
    <footer class="foot">Peer-to-peer · made for friends · <a href="https://github.com/mehedibhuiyan04" target="_blank" rel="noopener">@mehedibhuiyan04</a>${backend === 'local' ? ' · <b>LOCAL TEST MODE</b>' : ''}</footer>
  </div>`
  bindLang()
  const nameInp = $app.querySelector('#name')
  nameInp.oninput = () => { me.name = nameInp.value; localStorage.setItem('adda.name', me.name) }
  $app.querySelector('.avatar-btn').onclick = () => $app.querySelector('.avatars').classList.toggle('hidden')
  $app.querySelectorAll('[data-av]').forEach(b => (b.onclick = () => {
    me.avatar = b.dataset.av
    localStorage.setItem('adda.avatar', me.avatar)
    $app.querySelector('.avatar-btn').textContent = me.avatar
    $app.querySelector('.avatars').classList.add('hidden')
  }))
  $app.querySelector('#create').onclick = () => {
    let c = ''
    for (let i = 0; i < 5; i++) c += CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]
    enterRoom(c)
  }
  $app.querySelector('#join-hash')?.addEventListener('click', () => enterRoom(hashCode))
  $app.querySelector('#join-form')?.addEventListener('submit', e => {
    e.preventDefault()
    enterRoom($app.querySelector('#code').value)
  })
}

function renderConnecting(code) {
  $app.innerHTML = `<div class="screen center"><div class="spinner"></div><p>${esc(t('connecting'))} <b>${esc(code)}</b></p></div>`
}

function inviteUrl() {
  return location.origin + location.pathname + location.search + '#' + S.code
}

function renderLobby() {
  const players = sortedPlayers()
  const host = isHost()
  const g = S.lobby.game
  const set = S.lobby.settings
  const minOpts = (game, opts) => opts.map(m =>
    `<button class="chip ${set[game].minutes === m ? 'on' : ''}" data-min="${game}:${m}" ${host ? '' : 'disabled'}>${m} ${esc(t('minutes'))}</button>`).join('')

  $app.innerHTML = `
  <div class="screen lobby">
    ${logo()}
    <div class="lobby-grid">
      <section class="card room-card">
        <div class="room-code"><span>${esc(t('room'))}</span><b>${esc(S.code)}</b></div>
        <div class="row">
          <button class="btn" id="copy">🔗 ${esc(t('copyLink'))}</button>
          ${navigator.share ? `<button class="btn" id="share">📤 ${esc(t('share'))}</button>` : ''}
        </div>
        <h3>${esc(t('players'))} (${players.length})</h3>
        <ul class="players">
          ${players.map(p => `<li><span class="av">${esc(p.avatar)}</span> ${esc(p.name)}
            ${p.id === S.hostId ? `<span class="tag">👑 ${esc(t('host'))}</span>` : ''}
            ${p.id === S.net.selfId ? `<span class="tag you">${esc(t('you'))}</span>` : ''}</li>`).join('')}
        </ul>
        ${players.length === 1 ? `<p class="hint">${esc(t('aloneHint'))}</p>` : ''}
        ${players.length === 1 && S.slow ? `<p class="hint warn">${esc(t('slowHint'))}</p>` : ''}
        <button class="btn ghost" id="leave">← ${esc(t('leave'))}</button>
      </section>

      <section class="card games-card">
        <h3>${esc(host ? t('pickGame') : t('hostPicks'))}</h3>
        <div class="game-pick">
          <button class="game-opt haggle ${g === 'haggle' ? 'on' : ''}" data-game="haggle" ${host ? '' : 'disabled'}>
            <div class="ico">🧺</div><h4>${esc(t('haggleName'))}</h4><p>${esc(t('haggleDesc'))}</p><small>${esc(t('haggleMeta'))}</small>
          </button>
          <button class="game-opt kite ${g === 'kite' ? 'on' : ''}" data-game="kite" ${host ? '' : 'disabled'}>
            <div class="ico">🪁</div><h4>${esc(t('kiteName'))}</h4><p>${esc(t('kiteDesc'))}</p><small>${esc(t('kiteMeta'))}</small>
          </button>
        </div>
        <div class="settings">
          <label>${esc(t('roundLen'))}</label>
          <div class="chips">${g === 'haggle' ? minOpts('haggle', [3, 5, 8]) : minOpts('kite', [1, 2, 3])}</div>
          ${g === 'kite' ? `<label>${esc(t('bots'))}</label>
            <div class="chips">${[0, 1, 2, 3, 4].map(b => `<button class="chip ${set.kite.bots === b ? 'on' : ''}" data-bots="${b}" ${host ? '' : 'disabled'}>${b}</button>`).join('')}</div>` : ''}
        </div>
        ${host
          ? `<button class="btn big primary" id="start">▶ ${esc(t('start'))}</button>`
          : `<p class="waiting">${esc(t('waitingHost'))}</p>`}
      </section>

      <section class="card chat-card"><h3>${esc(t('chat'))}</h3><div class="chat-mount"></div></section>
    </div>
  </div>`
  bindLang()
  unmountChat = mountChat($app.querySelector('.chat-mount'))
  $app.querySelector('#leave').onclick = leaveRoom
  $app.querySelector('#copy').onclick = async () => {
    try { await navigator.clipboard.writeText(inviteUrl()); toast(t('copied')) } catch { prompt('Copy:', inviteUrl()) }
  }
  $app.querySelector('#share')?.addEventListener('click', () =>
    navigator.share({ title: 'Adda Arcade', text: 'Join my game room ' + S.code, url: inviteUrl() }).catch(() => {}))
  if (!host) return
  $app.querySelectorAll('[data-game]').forEach(b => (b.onclick = () => { S.lobby.game = b.dataset.game; hostSync(); render() }))
  $app.querySelectorAll('[data-min]').forEach(b => (b.onclick = () => {
    const [game, m] = b.dataset.min.split(':')
    S.lobby.settings[game] = { ...S.lobby.settings[game], minutes: +m }
    hostSync(); render()
  }))
  $app.querySelectorAll('[data-bots]').forEach(b => (b.onclick = () => {
    S.lobby.settings.kite = { ...S.lobby.settings.kite, bots: +b.dataset.bots }
    hostSync(); render()
  }))
  $app.querySelector('#start').onclick = hostStart
}

onLangChange(() => render())
addEventListener('hashchange', () => { if (!S) render() })
render()
