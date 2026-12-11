// KITE FIGHT (Ghuri Kata-kati). Real-time, host-authoritative.
// The host simulates at 60 Hz and sends snapshots at 20 Hz; clients send their pointer target.
import { t, num } from '../i18n.js'
import { esc } from '../app.js'

export const MIN_PLAYERS = 1
const W = 1600, H = 900
const ROOF_Y = 790
const MIN_Y = 50, MAX_Y = 640
const STRING_MAX = 950
const COLORS = ['#ff4d6d', '#ffd23f', '#3ddc97', '#4cc9f0', '#b388ff', '#ff9f1c', '#f15bb5', '#a0e426']
const BOT_NAMES = ['Kalu', 'Mintu', 'Boltu', 'Lucky', 'Pinky', 'Rocky']
const RESPAWN_MS = 3000
const SNAP_MS = 50

const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const rnd = (a, b) => a + Math.random() * (b - a)

function segX(ax, ay, bx, by, cx, cy, dx, dy) {
  const r1x = bx - ax, r1y = by - ay, r2x = dx - cx, r2y = dy - cy
  const den = r1x * r2y - r1y * r2x
  if (Math.abs(den) < 1e-6) return null
  const u = ((cx - ax) * r2y - (cy - ay) * r2x) / den
  const v = ((cx - ax) * r1y - (cy - ay) * r1x) / den
  if (u < 0.04 || u > 0.98 || v < 0.04 || v > 0.98) return null
  return { x: ax + u * r1x, y: ay + u * r1y }
}

// ---------- tiny sound kit ----------
let actx = null
function beep(freq = 440, dur = 0.08, type = 'square', vol = 0.04) {
  try {
    actx ||= new (window.AudioContext || window.webkitAudioContext)()
    const o = actx.createOscillator(), g = actx.createGain()
    o.type = type; o.frequency.value = freq
    g.gain.setValueAtTime(vol, actx.currentTime)
    g.gain.exponentialRampToValueAtTime(0.0001, actx.currentTime + dur)
    o.connect(g).connect(actx.destination)
    o.start(); o.stop(actx.currentTime + dur)
  } catch {}
}

export function create(ctx, { late } = {}) {
  const me = ctx.selfId
  const root = ctx.root
  let destroyed = false

  // ======== HOST STATE ========
  let H_ = null // {kites: Map, pickups: [], wind, endsAt, phase, nextPickup, time}
  let simTimer = null
  let lastSnap = 0
  let rosterDirty = true

  function colorFor(i) { return COLORS[i % COLORS.length] }

  function layoutAnchors() {
    const list = [...H_.kites.values()]
    list.forEach((k, i) => { k.ax = W * (i + 1) / (list.length + 1); k.color = colorFor(i) })
    rosterDirty = true
  }

  function newKite(id, name, bot = false) {
    return {
      id, name, bot,
      x: rnd(300, W - 300), y: rnd(250, 420), vx: 0, vy: 0,
      tx: W / 2, ty: 350, boost: false,
      stamina: 100, hp: 100, alive: true, respawnAt: 0,
      cuts: 0, lost: 0, ax: W / 2, color: '#fff', sharpUntil: 0,
      seed: Math.random() * 100, crossing: false
    }
  }

  function hostInit(fromSnap) {
    H_ = { kites: new Map(), pickups: [], wind: 0, windT: Math.random() * 10, endsAt: 0, phase: 'play', nextPickup: Date.now() + 6000, time: 0, pid: 1 }
    if (fromSnap && view.roster) {
      for (const [id, r] of Object.entries(view.roster)) {
        if (!r.bot && !ctx.players().some(p => p.id === id)) continue
        const k = newKite(id, r.name, r.bot)
        const s = view.kites.get(id)
        if (s) Object.assign(k, { x: s.x, y: s.y, hp: s.hp, cuts: s.cuts, lost: s.lost, alive: s.alive, respawnAt: s.alive ? 0 : Date.now() + RESPAWN_MS })
        k.tx = k.x; k.ty = k.y
        H_.kites.set(id, k)
      }
      H_.endsAt = view.localEnd
      H_.phase = view.phase
    } else {
      for (const p of ctx.players()) H_.kites.set(p.id, newKite(p.id, p.name))
      const bots = ctx.settings?.bots ?? 0
      for (let i = 0; i < bots; i++) H_.kites.set('bot' + i, newKite('bot' + i, '🤖 ' + BOT_NAMES[i % BOT_NAMES.length], true))
      H_.endsAt = Date.now() + (ctx.settings?.minutes || 2) * 60000
    }
    layoutAnchors()
    clearInterval(simTimer)
    let last = performance.now(), acc = 0
    simTimer = setInterval(() => {
      const now = performance.now()
      acc += Math.min(250, now - last); last = now
      while (acc >= 1000 / 60) { step(1 / 60); acc -= 1000 / 60 }
      if (Date.now() - lastSnap >= SNAP_MS) { lastSnap = Date.now(); sendSnap() }
    }, 1000 / 60)
  }

  function botThink(k, dt) {
    const enemies = [...H_.kites.values()].filter(e => e !== k && e.alive)
    if (!enemies.length) {
      k.tx = k.ax + Math.sin(H_.time * 0.5 + k.seed) * 300
      k.ty = 300 + Math.cos(H_.time * 0.7 + k.seed) * 120
      k.boost = false
      return
    }
    k.target = enemies.find(e => e.id === k.targetId) || enemies[Math.floor(k.seed * 7) % enemies.length]
    k.targetId = k.target.id
    if (Math.random() < dt * 0.15) k.targetId = enemies[Math.floor(Math.random() * enemies.length)].id
    const e = k.target
    // sweep across the enemy's string
    const mx = (e.x + e.ax) / 2, my = (e.y + ROOF_Y) / 2
    const ph = H_.time * 1.1 + k.seed
    k.tx = clamp(e.x * 0.6 + mx * 0.4 + Math.sin(ph) * 260, 40, W - 40)
    k.ty = clamp(e.y * 0.7 + my * 0.3 + Math.cos(ph * 0.8) * 140 - 40, MIN_Y, MAX_Y)
    k.boost = k.crossing ? k.stamina > 10 : k.stamina > 85 && Math.random() < 0.02 ? true : k.boost && k.stamina > 30
  }

  function step(dt) {
    const now = Date.now()
    H_.time += dt
    H_.windT += dt
    H_.wind = Math.sin(H_.windT * 0.13) * 1.0 + Math.sin(H_.windT * 0.41) * 0.4
    if (H_.phase !== 'play') return
    if (now >= H_.endsAt) { H_.phase = 'over'; sendSnap(); ctx.broadcast('ev', { k: 'over' }); return }

    const kites = [...H_.kites.values()]
    for (const k of kites) {
      if (!k.alive) {
        if (now >= k.respawnAt) {
          Object.assign(k, { alive: true, hp: 100, stamina: 100, x: k.ax + rnd(-80, 80), y: 420, vx: 0, vy: -100, sharpUntil: 0 })
        }
        continue
      }
      if (k.bot) botThink(k, dt)
      const boosting = k.boost && k.stamina > 3
      const maxSpd = boosting ? 760 : 440
      const dx = k.tx - k.x, dy = k.ty - k.y
      const dist = Math.hypot(dx, dy) || 1
      const spd = Math.min(maxSpd, dist * 5)
      const dvx = (dx / dist) * spd, dvy = (dy / dist) * spd
      const resp = Math.min(1, dt * (boosting ? 9 : 6))
      k.vx += (dvx - k.vx) * resp
      k.vy += (dvy - k.vy) * resp
      k.x += (k.vx + H_.wind * 45) * dt
      k.y += (k.vy + Math.sin(H_.time * 2 + k.seed) * 12) * dt
      k.x = clamp(k.x, 30, W - 30)
      k.y = clamp(k.y, MIN_Y, MAX_Y)
      const sx = k.x - k.ax, sy = k.y - ROOF_Y, sl = Math.hypot(sx, sy)
      if (sl > STRING_MAX) { k.x = k.ax + sx / sl * STRING_MAX; k.y = ROOF_Y + sy / sl * STRING_MAX }
      k.stamina = clamp(k.stamina + (boosting ? -38 : 16) * dt, 0, 100)
      k.boosting = boosting
      k.crossing = false
    }

    // string crossings: the one moving faster saws through the other's string
    const live = kites.filter(k => k.alive)
    const crossings = []
    const dmg = new Map()
    for (let i = 0; i < live.length; i++) for (let j = i + 1; j < live.length; j++) {
      const a = live[i], b = live[j]
      const p = segX(a.ax, ROOF_Y, a.x, a.y, b.ax, ROOF_Y, b.x, b.y)
      if (!p) continue
      a.crossing = b.crossing = true
      crossings.push([Math.round(p.x), Math.round(p.y)])
      const power = k => (12 + Math.hypot(k.vx, k.vy) * 0.075) * (k.boosting ? 1.8 : 1) * (k.sharpUntil > now ? 1.6 : 1) * (k.bot ? 0.8 : 1)
      const pa = power(a), pb = power(b)
      dmg.set(b, (dmg.get(b) || 0) + Math.max(4, pa - pb * 0.5) * dt)
      dmg.set(a, (dmg.get(a) || 0) + Math.max(4, pb - pa * 0.5) * dt)
      a.lastFoe = b.id; b.lastFoe = a.id
    }
    for (const k of live) {
      if (dmg.has(k)) k.hp -= dmg.get(k)
      else k.hp = Math.min(100, k.hp + 5 * dt)
    }
    for (const k of live) {
      if (k.hp > 0) continue
      k.alive = false
      k.lost++
      k.respawnAt = now + RESPAWN_MS
      const cutter = H_.kites.get(k.lastFoe)
      if (cutter) cutter.cuts++
      ctx.broadcast('ev', { k: 'cut', a: k.lastFoe, b: k.id, x: k.x, y: k.y, vx: k.vx, color: k.color })
    }
    H_.crossings = crossings

    // pickups
    if (now >= H_.nextPickup && H_.pickups.length < 2) {
      H_.pickups.push({ id: H_.pid++, type: Math.random() < 0.5 ? 'manja' : 'spool', x: rnd(150, W - 150), y: rnd(110, 480), born: now })
      H_.nextPickup = now + rnd(7000, 12000)
    }
    H_.pickups = H_.pickups.filter(p => {
      p.x += H_.wind * 25 * dt
      p.y += Math.sin(H_.time * 1.5 + p.id) * 10 * dt
      if (now - p.born > 16000 || p.x < -40 || p.x > W + 40) return false
      for (const k of live) {
        if (!k.alive || Math.hypot(k.x - p.x, k.y - p.y) > 50) continue
        if (p.type === 'manja') k.sharpUntil = now + 10000
        else { k.hp = 100; k.stamina = 100 }
        ctx.broadcast('ev', { k: 'pick', id: k.id, type: p.type })
        return false
      }
      return true
    })
  }

  function sendSnap() {
    const now = Date.now()
    const snap = {
      k: [...H_.kites.values()].map(k => [k.id, Math.round(k.x), Math.round(k.y), Math.round(k.hp), k.alive ? 1 : 0, k.boosting ? 1 : 0, Math.round(k.stamina), k.sharpUntil > now ? 1 : 0, k.cuts, k.lost, Math.round(k.ax), k.alive ? 0 : Math.max(0, k.respawnAt - now)]),
      p: H_.pickups.map(p => [p.id, p.type, Math.round(p.x), Math.round(p.y)]),
      c: H_.crossings || [],
      w: +H_.wind.toFixed(2),
      left: Math.max(0, H_.endsAt - now),
      ph: H_.phase
    }
    if (rosterDirty || Math.random() < 0.05) {
      rosterDirty = false
      snap.r = Object.fromEntries([...H_.kites.values()].map(k => [k.id, { name: k.name, color: k.color, bot: k.bot }]))
    }
    ctx.broadcast('snap', snap)
  }

  function hostOnInput(d, from) {
    const k = H_?.kites.get(from)
    if (!k) return
    k.tx = clamp(+d.x || 0, 0, W)
    k.ty = clamp(+d.y || 0, 0, H)
    k.boost = !!d.b
  }

  // ======== CLIENT VIEW ========
  const view = {
    kites: new Map(), // id -> {x,y,dx,dy (display), hp, alive, ...}
    roster: null,
    pickups: [],
    crossings: [],
    wind: 0,
    localEnd: Date.now() + 120000,
    phase: 'play',
    falling: [],
    sparks: [],
    shouts: [],
    clouds: Array.from({ length: 7 }, () => ({ x: rnd(0, W), y: rnd(40, 380), s: rnd(0.6, 1.4), v: rnd(6, 18) })),
    birds: Array.from({ length: 5 }, () => ({ x: rnd(0, W), y: rnd(80, 300), v: rnd(30, 60), p: rnd(0, 6) }))
  }

  function onSnap(s) {
    const now = Date.now()
    if (s.r) view.roster = s.r
    const seen = new Set()
    for (const [id, x, y, hp, alive, boosting, stamina, sharp, cuts, lost, ax, respawnIn] of s.k) {
      seen.add(id)
      let k = view.kites.get(id)
      if (!k) { k = { dx: x, dy: y, angle: 0 }; view.kites.set(id, k) }
      if (!k.alive && alive) { k.dx = x; k.dy = y }
      Object.assign(k, { x, y, hp, alive: !!alive, boosting: !!boosting, stamina, sharp: !!sharp, cuts, lost, ax, respawnIn, snapAt: now })
    }
    for (const id of view.kites.keys()) if (!seen.has(id)) view.kites.delete(id)
    view.pickups = s.p
    view.crossings = s.c
    view.wind = s.w
    view.localEnd = now + s.left
    const was = view.phase
    view.phase = s.ph
    if (was !== 'over' && s.ph === 'over') showOver()
  }

  function onEv(e) {
    const N = id => view.roster?.[id]?.name || ctx.name(id)
    if (e.k === 'cut') {
      view.falling.push({ x: e.x, y: e.y, vx: e.vx * 0.3, vy: -60, rot: 0, vr: rnd(-4, 4), color: e.color, life: 4 })
      view.shouts.push({ text: getShout(), x: e.x, y: e.y - 30, life: 1.6, color: view.roster?.[e.a]?.color || '#fff' })
      setMsg(t('ktCut', N(e.a), N(e.b)))
      if (e.a === me) { beep(880, 0.12, 'triangle', 0.08); setTimeout(() => beep(1320, 0.18, 'triangle', 0.08), 110); navigator.vibrate?.(60) }
      else if (e.b === me) { beep(160, 0.4, 'sawtooth', 0.06); navigator.vibrate?.([80, 40, 80]) }
      else beep(500, 0.08, 'triangle', 0.03)
    }
    if (e.k === 'pick' && e.id === me) {
      setMsg(e.type === 'manja' ? '✨ ' + t('ktManja') : '🧵 ' + t('ktSpool'))
      beep(990, 0.1, 'sine', 0.06)
    }
  }
  const getShout = () => ['Bhokatta!', 'ভোকাট্টা!', 'Bhoo-kaattaa!'][Math.floor(Math.random() * 3)]

  // ======== DOM / CANVAS ========
  root.innerHTML = `
    <div class="kt">
      <canvas></canvas>
      <div class="kt-hud">
        <div class="kt-top">
          <div class="kt-timer">⏳ --:--</div>
          <div class="kt-wind"><span>${esc(t('ktWind'))}</span> <b class="arrow">➜</b></div>
          <div class="kt-board"></div>
          ${ctx.isHost() ? `<button class="btn small ghost" data-act="lobby">✖</button>` : ''}
        </div>
        <div class="kt-msg"></div>
        <div class="kt-bottom">
          <div class="kt-bars">
            <div class="bar hp"><i></i><span>🧵</span></div>
            <div class="bar st"><i></i><span>💪</span></div>
          </div>
          <div class="kt-help"></div>
        </div>
        <button class="kt-pull">${esc(t('ktBoost'))}</button>
        <div class="kt-respawn hidden"></div>
        <div class="kt-over hidden"></div>
        <div class="kt-rotate">📱↻</div>
      </div>
    </div>`
  const canvas = root.querySelector('canvas')
  const c2 = canvas.getContext('2d')
  const $ = s => root.querySelector(s)
  const isTouch = matchMedia('(pointer: coarse)').matches
  $('.kt-help').textContent = isTouch ? t('ktHelpTouch') : t('ktHelpMouse') + ' · ' + t('ktHelpKeys')
  if (!isTouch) $('.kt-pull').classList.add('desktop')

  let scale = 1, offX = 0, offY = 0, dpr = 1
  let bg = null
  function resize() {
    dpr = Math.min(2, window.devicePixelRatio || 1)
    const cw = root.clientWidth, ch = root.clientHeight
    canvas.width = cw * dpr; canvas.height = ch * dpr
    canvas.style.width = cw + 'px'; canvas.style.height = ch + 'px'
    // cover horizontally on wide screens, fit on narrow ones
    scale = Math.min(cw / W, ch / (H - 40))
    offX = (cw - W * scale) / 2
    offY = (ch - H * scale) / 2
    bg = drawBackground()
  }

  function drawBackground() {
    const off = document.createElement('canvas')
    off.width = W; off.height = H
    const g = off.getContext('2d')
    const sky = g.createLinearGradient(0, 0, 0, H)
    sky.addColorStop(0, '#241a4e'); sky.addColorStop(0.45, '#7b3f8c'); sky.addColorStop(0.75, '#ff7e5f'); sky.addColorStop(1, '#ffb36b')
    g.fillStyle = sky; g.fillRect(0, 0, W, H)
    // sun
    const sun = g.createRadialGradient(1180, 610, 10, 1180, 610, 160)
    sun.addColorStop(0, 'rgba(255,240,180,1)'); sun.addColorStop(0.35, 'rgba(255,200,120,.8)'); sun.addColorStop(1, 'rgba(255,150,90,0)')
    g.fillStyle = sun; g.fillRect(950, 400, 460, 460)
    // stars
    g.fillStyle = 'rgba(255,255,255,.6)'
    for (let i = 0; i < 60; i++) g.fillRect((i * 263) % W, (i * 97) % 260, 1.5, 1.5)
    // far skyline
    const sky1 = (y0, color, minH, maxH, seedMul) => {
      g.fillStyle = color
      let x = 0, i = 1
      while (x < W) {
        const w = 40 + ((i * seedMul * 37) % 70)
        const h = minH + ((i * seedMul * 53) % (maxH - minH))
        g.fillRect(x, y0 - h, w, h + 200)
        if (i % 3 === 0) { g.fillRect(x + w * 0.3, y0 - h - 16, 14, 16) } // water tank
        if (i % 7 === 0) { g.beginPath(); g.arc(x + w / 2, y0 - h, w / 3, Math.PI, 0); g.fill() } // dome
        x += w + 2; i++
      }
    }
    sky1(720, '#5b2a5e', 60, 190, 3)
    sky1(770, '#3d1d44', 40, 140, 7)
    // near rooftops with windows
    g.fillStyle = '#21122b'
    g.fillRect(0, ROOF_Y, W, H - ROOF_Y)
    for (let x = 0; x < W; x += 120) {
      g.fillStyle = '#21122b'
      g.fillRect(x, ROOF_Y - 12, 118, 14)
      g.fillStyle = 'rgba(255,200,90,.55)'
      for (let wy = ROOF_Y + 25; wy < H; wy += 38) for (let wx = x + 14; wx < x + 110; wx += 30) if ((wx * wy) % 7 < 3) g.fillRect(wx, wy, 12, 16)
    }
    return off
  }

  // ---- input ----
  const input = { x: W / 2, y: 320, b: false, keys: new Set(), dirty: true, lastSent: 0 }
  const toWorld = (px, py) => ({ x: (px - offX) / scale, y: (py - offY) / scale })
  canvas.addEventListener('pointerdown', e => {
    canvas.setPointerCapture?.(e.pointerId)
    const p = toWorld(e.offsetX, e.offsetY)
    input.x = p.x; input.y = p.y
    if (e.pointerType === 'mouse') input.b = true
    input.dirty = true
  })
  canvas.addEventListener('pointermove', e => {
    if (e.pointerType !== 'mouse' && !e.buttons && e.pressure === 0) return
    const p = toWorld(e.offsetX, e.offsetY)
    input.x = p.x; input.y = p.y; input.dirty = true
  })
  canvas.addEventListener('pointerup', e => { if (e.pointerType === 'mouse') { input.b = false; input.dirty = true } })
  canvas.addEventListener('contextmenu', e => e.preventDefault())
  const pull = $('.kt-pull')
  pull.addEventListener('pointerdown', e => { e.preventDefault(); input.b = true; input.dirty = true; pull.classList.add('on') })
  const pullOff = () => { input.b = false; input.dirty = true; pull.classList.remove('on') }
  pull.addEventListener('pointerup', pullOff)
  pull.addEventListener('pointerleave', pullOff)
  pull.addEventListener('pointercancel', pullOff)
  const keyDown = e => {
    if (e.target.matches?.('input, textarea')) return
    if (e.code === 'Space') { input.b = true; input.dirty = true; e.preventDefault() }
    input.keys.add(e.code)
  }
  const keyUp = e => {
    if (e.code === 'Space') { input.b = false; input.dirty = true }
    input.keys.delete(e.code)
  }
  addEventListener('keydown', keyDown)
  addEventListener('keyup', keyUp)
  addEventListener('resize', resize)
  root.addEventListener('click', e => {
    const b = e.target.closest('[data-act]')
    if (!b) return
    if (b.dataset.act === 'lobby') ctx.endGame()
    if (b.dataset.act === 'again' && ctx.isHost()) restart()
  })

  function pumpInput(dt) {
    const k = input.keys
    const sp = 700 * dt
    if (k.has('ArrowLeft') || k.has('KeyA')) { input.x -= sp; input.dirty = true }
    if (k.has('ArrowRight') || k.has('KeyD')) { input.x += sp; input.dirty = true }
    if (k.has('ArrowUp') || k.has('KeyW')) { input.y -= sp; input.dirty = true }
    if (k.has('ArrowDown') || k.has('KeyS')) { input.y += sp; input.dirty = true }
    input.x = clamp(input.x, 0, W); input.y = clamp(input.y, MIN_Y, MAX_Y)
    const now = performance.now()
    if ((input.dirty && now - input.lastSent > 45) || now - input.lastSent > 400) {
      input.dirty = false
      input.lastSent = now
      ctx.toHost('in', { x: Math.round(input.x), y: Math.round(input.y), b: input.b ? 1 : 0 })
    }
  }

  // ---- HUD ----
  let msgTimer = null
  function setMsg(text) {
    const el = $('.kt-msg')
    el.textContent = text
    el.classList.add('show')
    clearTimeout(msgTimer)
    msgTimer = setTimeout(() => el.classList.remove('show'), 2200)
  }
  let hudTick = 0
  function updateHud() {
    const s = Math.max(0, Math.ceil((view.localEnd - Date.now()) / 1000))
    $('.kt-timer').textContent = '⏳ ' + num(Math.floor(s / 60)) + ':' + num(String(s % 60).padStart(2, '0'))
    const a = $('.kt-wind .arrow')
    a.style.transform = `scaleX(${view.wind >= 0 ? 1 : -1})`
    a.style.opacity = 0.35 + Math.min(1, Math.abs(view.wind)) * 0.65
    const mine = view.kites.get(me)
    if (mine) {
      $('.bar.hp i').style.width = clamp(mine.hp, 0, 100) + '%'
      $('.bar.hp').classList.toggle('low', mine.hp < 35)
      $('.bar.st i').style.width = clamp(mine.stamina, 0, 100) + '%'
      const rs = $('.kt-respawn')
      if (!mine.alive && view.phase === 'play') { rs.classList.remove('hidden'); rs.textContent = t('ktRespawn', num(Math.ceil(mine.respawnIn / 1000))) }
      else rs.classList.add('hidden')
    }
    if (++hudTick % 10 === 0 && view.roster) {
      const list = [...view.kites.entries()].sort((a, b) => b[1].cuts - a[1].cuts)
      $('.kt-board').innerHTML = list.map(([id, k]) => `<span style="--c:${view.roster[id]?.color || '#fff'}" class="${id === me ? 'me' : ''}">${esc(view.roster[id]?.name || '?')} <b>${num(k.cuts)}</b></span>`).join('')
    }
  }

  function showOver() {
    const el = $('.kt-over')
    const list = [...view.kites.entries()].sort((a, b) => b[1].cuts - a[1].cuts || a[1].lost - b[1].lost)
    const N = id => view.roster?.[id]?.name || ctx.name(id)
    el.innerHTML = `
      <div class="over-card">
        <h2>${esc(t('ktGameOver'))}</h2>
        <h3>🪁 ${esc(t('ktWinner', N(list[0]?.[0])))}</h3>
        <table>
          <tr><th></th><th></th><th>${esc(t('ktCuts'))}</th><th>${esc(t('ktLost'))}</th></tr>
          ${list.map(([id, k], i) => `<tr class="${id === me ? 'me' : ''}"><td>${['🥇', '🥈', '🥉'][i] || num(i + 1)}</td><td style="color:${view.roster?.[id]?.color}">${esc(N(id))}</td><td>${num(k.cuts)}</td><td>${num(k.lost)}</td></tr>`).join('')}
        </table>
        ${ctx.isHost()
          ? `<div class="o-btns"><button class="btn big primary" data-act="again">🔁 ${esc(t('hgPlayAgain'))}</button><button class="btn" data-act="lobby">${esc(t('backToLobby'))}</button></div>`
          : `<p class="waiting">${esc(t('waitingHost'))}</p>`}
      </div>`
    el.classList.remove('hidden')
    beep(660, 0.15, 'triangle', 0.06); setTimeout(() => beep(990, 0.25, 'triangle', 0.06), 160)
  }

  function restart() {
    ctx.broadcast('ev', { k: 'restart' })
    hostInit(false)
  }

  // ---- drawing ----
  function drawKite(g, x, y, angle, color, scaleK = 1, alpha = 1, sharp = false) {
    g.save()
    g.translate(x, y)
    g.rotate(angle)
    g.scale(scaleK, scaleK)
    g.globalAlpha = alpha
    const s = 30
    // tail piece
    g.fillStyle = color
    g.beginPath(); g.moveTo(0, s * 1.15); g.lineTo(-9, s * 1.6); g.lineTo(9, s * 1.6); g.closePath(); g.fill()
    // body halves
    g.beginPath(); g.moveTo(0, -s); g.lineTo(s * 0.95, 0); g.lineTo(0, s * 1.15); g.closePath()
    g.fillStyle = color; g.fill()
    g.beginPath(); g.moveTo(0, -s); g.lineTo(-s * 0.95, 0); g.lineTo(0, s * 1.15); g.closePath()
    g.fillStyle = 'rgba(255,255,255,.9)'; g.fill()
    // centre patch
    g.beginPath(); g.arc(0, 0, 7, 0, Math.PI * 2); g.fillStyle = color; g.fill()
    // spine and bow
    g.strokeStyle = 'rgba(40,20,10,.7)'; g.lineWidth = 1.5
    g.beginPath(); g.moveTo(0, -s); g.lineTo(0, s * 1.15); g.stroke()
    g.beginPath(); g.moveTo(-s * 0.95, 0); g.quadraticCurveTo(0, -s * 0.55, s * 0.95, 0); g.stroke()
    if (sharp) { g.strokeStyle = 'rgba(180,255,255,.9)'; g.lineWidth = 3; g.beginPath(); g.moveTo(0, -s - 4); g.lineTo(s + 4, 0); g.lineTo(0, s * 1.15 + 4); g.lineTo(-s - 4, 0); g.closePath(); g.stroke() }
    g.restore()
  }

  function drawPerson(g, x, color, name, isMe) {
    g.save()
    g.fillStyle = '#120a18'
    g.beginPath(); g.arc(x, ROOF_Y - 44, 8, 0, Math.PI * 2); g.fill()
    g.fillRect(x - 6, ROOF_Y - 36, 12, 26)
    g.fillRect(x - 6, ROOF_Y - 12, 4, 12); g.fillRect(x + 2, ROOF_Y - 12, 4, 12)
    // spool (natai)
    g.fillStyle = color
    g.fillRect(x + 6, ROOF_Y - 32, 10, 8)
    g.font = `${isMe ? 'bold ' : ''}20px "Baloo Da 2", system-ui, sans-serif`
    g.textAlign = 'center'
    g.fillStyle = color
    g.fillText(name + (isMe ? ' ★' : ''), x, ROOF_Y + 30)
    g.restore()
  }

  let lastFrame = performance.now()
  let raf = 0
  function frame() {
    if (destroyed) return
    raf = requestAnimationFrame(frame)
    const now = performance.now()
    const dt = Math.min(0.05, (now - lastFrame) / 1000)
    lastFrame = now
    pumpInput(dt)

    const g = c2
    g.setTransform(dpr, 0, 0, dpr, 0, 0)
    g.fillStyle = '#140b1e'
    g.fillRect(0, 0, canvas.width, canvas.height)
    g.setTransform(dpr * scale, 0, 0, dpr * scale, dpr * offX, dpr * offY)
    if (bg) g.drawImage(bg, 0, 0)

    // clouds & birds
    for (const cl of view.clouds) {
      cl.x += (cl.v + view.wind * 20) * dt
      if (cl.x > W + 200) cl.x = -200
      if (cl.x < -200) cl.x = W + 200
      g.fillStyle = 'rgba(255,220,230,.18)'
      g.beginPath()
      g.ellipse(cl.x, cl.y, 90 * cl.s, 26 * cl.s, 0, 0, Math.PI * 2)
      g.ellipse(cl.x + 50 * cl.s, cl.y - 14 * cl.s, 60 * cl.s, 24 * cl.s, 0, 0, Math.PI * 2)
      g.fill()
    }
    g.strokeStyle = 'rgba(30,15,40,.6)'; g.lineWidth = 2
    for (const b of view.birds) {
      b.x += b.v * dt; b.p += dt * 8
      if (b.x > W + 30) { b.x = -30; b.y = rnd(80, 300) }
      const f = Math.sin(b.p) * 6
      g.beginPath(); g.moveTo(b.x - 9, b.y - f); g.lineTo(b.x, b.y); g.lineTo(b.x + 9, b.y - f); g.stroke()
    }

    // pickups
    for (const [id, type, x, y] of view.pickups) {
      const bob = Math.sin(now / 300 + id) * 4
      g.save()
      g.translate(x, y + bob)
      g.fillStyle = type === 'manja' ? 'rgba(160,255,255,.25)' : 'rgba(255,230,120,.25)'
      g.beginPath(); g.arc(0, 0, 30, 0, Math.PI * 2); g.fill()
      g.font = '34px system-ui'; g.textAlign = 'center'; g.textBaseline = 'middle'
      g.fillText(type === 'manja' ? '💎' : '🧵', 0, 2)
      g.restore()
    }

    // strings, kites, people
    const k2 = Math.min(1, dt * 14)
    for (const [id, k] of view.kites) {
      const color = view.roster?.[id]?.color || '#fff'
      const name = view.roster?.[id]?.name || ctx.name(id)
      drawPerson(g, k.ax, color, name, id === me)
      if (!k.alive) continue
      const pdx = k.dx, pdy = k.dy
      k.dx += (k.x - k.dx) * k2
      k.dy += (k.y - k.dy) * k2
      const vx = (k.dx - pdx) / Math.max(dt, 1e-3)
      const targetAngle = clamp(vx / 900, -0.5, 0.5)
      k.angle += (targetAngle - k.angle) * Math.min(1, dt * 6)
      // string with slight sag
      const mx = (k.ax + k.dx) / 2, my = (ROOF_Y - 40 + k.dy) / 2 + 22
      g.strokeStyle = k.hp < 35 && Math.floor(now / 120) % 2 ? '#ff3355' : color
      g.globalAlpha = 0.9
      g.lineWidth = k.boosting ? 2.6 : 1.6
      g.beginPath(); g.moveTo(k.ax + 10, ROOF_Y - 30); g.quadraticCurveTo(mx, my, k.dx, k.dy + 20); g.stroke()
      g.globalAlpha = 1
      drawKite(g, k.dx, k.dy, k.angle, color, 1, 1, k.sharp)
      if (id === me) {
        g.strokeStyle = 'rgba(255,255,255,.5)'; g.lineWidth = 2
        g.beginPath(); g.arc(k.dx, k.dy, 46, 0, Math.PI * 2); g.stroke()
      }
    }

    // my target reticle
    g.strokeStyle = 'rgba(255,255,255,.35)'; g.lineWidth = 2
    g.beginPath(); g.arc(input.x, input.y, 10, 0, Math.PI * 2); g.stroke()

    // crossing sparks
    for (const [x, y] of view.crossings) {
      for (let i = 0; i < 2; i++) view.sparks.push({ x, y, vx: rnd(-140, 140), vy: rnd(-160, 40), life: rnd(0.25, 0.5) })
      if (Math.random() < 0.08) beep(rnd(1800, 2600), 0.03, 'sawtooth', 0.012)
    }
    view.sparks = view.sparks.filter(s => (s.life -= dt) > 0)
    for (const s of view.sparks) {
      s.x += s.vx * dt; s.y += s.vy * dt; s.vy += 400 * dt
      g.fillStyle = `rgba(255,${200 + Math.random() * 55 | 0},120,${s.life * 2})`
      g.fillRect(s.x - 2, s.y - 2, 4, 4)
    }

    // falling cut kites
    view.falling = view.falling.filter(f => (f.life -= dt) > 0)
    for (const f of view.falling) {
      f.vy += 60 * dt; f.vx += view.wind * 30 * dt
      f.x += f.vx * dt + Math.sin(f.life * 3) * 40 * dt; f.y += f.vy * dt; f.rot += f.vr * dt
      drawKite(g, f.x, f.y, f.rot, f.color, 0.9, Math.min(1, f.life))
      g.strokeStyle = f.color; g.globalAlpha = Math.min(1, f.life) * 0.7; g.lineWidth = 1.2
      g.beginPath(); g.moveTo(f.x, f.y + 20); g.quadraticCurveTo(f.x - 30, f.y + 80, f.x + 10, f.y + 150); g.stroke()
      g.globalAlpha = 1
    }

    // shouts
    view.shouts = view.shouts.filter(s => (s.life -= dt) > 0)
    for (const s of view.shouts) {
      g.save()
      g.globalAlpha = Math.min(1, s.life)
      g.font = 'bold 54px "Baloo Da 2", system-ui, sans-serif'
      g.textAlign = 'center'
      g.lineWidth = 6; g.strokeStyle = '#1a0d22'
      const yy = s.y - (1.6 - s.life) * 40
      g.strokeText(s.text, s.x, yy)
      g.fillStyle = s.color; g.fillText(s.text, s.x, yy)
      g.restore()
    }

    updateHud()
  }

  // ======== messages ========
  function onMsg(type, d, from) {
    if (destroyed) return
    if (type === 'in') { if (ctx.isHost()) hostOnInput(d, from); return }
    if (from !== ctx.hostId() && from !== me) return
    if (type === 'snap') onSnap(d)
    if (type === 'ev') {
      if (d.k === 'restart') {
        $('.kt-over').classList.add('hidden')
        view.phase = 'play'
        view.falling = []
        return
      }
      if (d.k === 'over') return
      onEv(d)
    }
  }

  resize()
  frame()
  if (ctx.isHost() && !late) hostInit(false)

  return {
    onMsg,
    onJoin(id) {
      if (!ctx.isHost() || !H_) return
      H_.kites.set(id, newKite(id, ctx.name(id)))
      layoutAnchors()
    },
    onLeave(id) {
      if (!ctx.isHost() || !H_) return
      H_.kites.delete(id)
      layoutAnchors()
    },
    becomeHost() {
      hostInit(true)
      if (!$('.kt-top [data-act]')) $('.kt-top').insertAdjacentHTML('beforeend', `<button class="btn small ghost" data-act="lobby">✖</button>`)
    },
    render() {
      $('.kt-help').textContent = isTouch ? t('ktHelpTouch') : t('ktHelpMouse') + ' · ' + t('ktHelpKeys')
      $('.kt-wind span').textContent = t('ktWind')
      $('.kt-pull').textContent = t('ktBoost')
    },
    destroy() {
      destroyed = true
      cancelAnimationFrame(raf)
      clearInterval(simTimer)
      removeEventListener('keydown', keyDown)
      removeEventListener('keyup', keyUp)
      removeEventListener('resize', resize)
    }
  }
}
