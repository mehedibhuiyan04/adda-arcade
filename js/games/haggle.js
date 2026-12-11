// HAGGLE: a bluffing bazaar.
// The host owns the authoritative state and broadcasts it after every change.
// Everyone receives the full state (it's a friends game), and the UI hides secrets.
import { t, getLang, num } from '../i18n.js'
import { ITEMS, CATEGORIES } from './haggle-items.js'
import { esc } from '../app.js'

export const MIN_PLAYERS = 2
const START_CASH = 200
const GOAL_BONUS = 30
const APPRAISE_MS = 30000
const AUCTION_MS = 15000
const AUCTION_EXTEND_MS = 6000
const LOW = [5, 5, 10, 10, 15]
const MID = [20, 25, 30, 35, 40]
const HIGH = [50, 60, 70, 80, 100, 120, 150]

const pick = a => a[Math.floor(Math.random() * a.length)]
const shuffle = a => { a = [...a]; for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
const uid = () => Math.random().toString(36).slice(2, 9)
const money = v => '৳' + num(v)

export function create(ctx, { late } = {}) {
  const me = ctx.selfId
  let st = null // host: authoritative; everyone: latest view
  let localEnd = 0 // local deadline of current phase
  let localAuctionEnd = 0
  let tab = 'mine'
  let composer = null // {to, wantItems:Set, giveItems:Set, giveCash, wantCash}
  let lastFeedSeen = 0
  let hostTimer = null
  let uiTimer = null
  let destroyed = false

  // ---------------- HOST LOGIC ----------------
  function itemName(iid, s = st) {
    const it = s.items[iid]
    if (!it) return '?'
    const row = ITEMS[it.k]
    return row[0] + ' ' + (getLang() === 'bn' ? row[2] : row[1])
  }

  function newRound() {
    const players = ctx.players().map(p => p.id)
    const perPlayer = players.length > 6 ? 3 : 4
    const deck = shuffle(ITEMS.map((_, i) => i))
    const s = {
      phase: 'appraise',
      endsAt: Date.now() + APPRAISE_MS,
      players: {},
      items: {},
      offers: {},
      auction: null,
      feed: [],
      sales: [],
      rumoursLeft: 3,
      nextRumourAt: 0,
      minutes: ctx.settings?.minutes || 5,
      round: (st?.round || 0) + 1
    }
    for (const id of players) {
      s.players[id] = { cash: START_CASH, goal: pick(CATEGORIES) }
      const values = shuffle([pick(LOW), pick(LOW), pick(MID), pick(HIGH), pick(MID)]).slice(0, perPlayer)
      for (const v of values) {
        const iid = uid()
        s.items[iid] = { k: deck.pop(), owner: id, orig: id, value: v, claim: '' }
      }
    }
    st = s
    push()
  }

  function feed(ev) {
    ev.id = (st.feed.at(-1)?.id || 0) + 1
    st.feed.push(ev)
    if (st.feed.length > 40) st.feed.shift()
  }

  function push() {
    const out = structuredClone(st)
    const now = Date.now()
    out.left = Math.max(0, st.endsAt - now)
    if (st.auction) out.auction.left = Math.max(0, st.auction.endsAt - now)
    ctx.broadcast('state', out)
  }

  const owns = (pid, iids) => iids.every(i => st.items[i]?.owner === pid)
  const inGame = pid => !!st.players[pid]

  function transfer(iid, to, price, from) {
    st.items[iid].owner = to
    if (price != null && price > 0) st.sales.push({ iid, seller: from, buyer: to, price })
  }

  function dropOffersWith(iids) {
    for (const [oid, o] of Object.entries(st.offers)) {
      if ([...o.giveItems, ...o.wantItems].some(i => iids.includes(i))) delete st.offers[oid]
    }
  }

  function hostHandle(type, d, from) {
    if (!st) return
    const P = st.players[from]
    switch (type) {
      case 'claim': {
        const it = st.items[d.iid]
        if (!it || it.owner !== from || st.phase === 'reveal') return
        it.claim = String(d.text || '').slice(0, 80)
        return push()
      }
      case 'offer': {
        if (st.phase !== 'market' || !P || !inGame(d.to) || d.to === from) return
        const o = {
          from, to: d.to,
          giveItems: (d.giveItems || []).slice(0, 6),
          wantItems: (d.wantItems || []).slice(0, 6),
          giveCash: Math.max(0, Math.floor(+d.giveCash || 0)),
          wantCash: Math.max(0, Math.floor(+d.wantCash || 0))
        }
        if (!owns(from, o.giveItems) || !owns(o.to, o.wantItems)) return
        if (!o.giveItems.length && !o.wantItems.length) return
        // one pending offer per pair
        for (const [oid, x] of Object.entries(st.offers)) if (x.from === from && x.to === o.to) delete st.offers[oid]
        st.offers[uid()] = o
        return push()
      }
      case 'cancelOffer': {
        const o = st.offers[d.oid]
        if (o && o.from === from) { delete st.offers[d.oid]; push() }
        return
      }
      case 'respond': {
        const o = st.offers[d.oid]
        if (!o || o.to !== from) return
        delete st.offers[d.oid]
        if (!d.accept) { feed({ k: 'declined', from: o.to, to: o.from }); return push() }
        const A = st.players[o.from], B = st.players[o.to]
        if (st.phase !== 'market' || !A || !B) return push()
        if (!owns(o.from, o.giveItems) || !owns(o.to, o.wantItems) || A.cash < o.giveCash || B.cash < o.wantCash) {
          feed({ k: 'failed', from: o.from, to: o.to })
          return push()
        }
        A.cash += o.wantCash - o.giveCash
        B.cash += o.giveCash - o.wantCash
        const single = (items, cash, otherItems) => items.length === 1 && !otherItems.length ? cash : null
        o.wantItems.forEach(i => transfer(i, o.from, single(o.wantItems, o.giveCash - o.wantCash, o.giveItems), o.to))
        o.giveItems.forEach(i => transfer(i, o.to, single(o.giveItems, o.wantCash - o.giveCash, o.wantItems), o.from))
        dropOffersWith([...o.giveItems, ...o.wantItems])
        feed({ k: 'deal', a: o.from, b: o.to, give: o.giveItems, want: o.wantItems, gc: o.giveCash, wc: o.wantCash })
        return push()
      }
      case 'auction': {
        const it = st.items[d.iid]
        if (st.phase !== 'market' || st.auction || !it || it.owner !== from) return
        st.auction = { iid: d.iid, seller: from, high: 0, bidder: null, endsAt: Date.now() + AUCTION_MS }
        feed({ k: 'auction', seller: from, iid: d.iid })
        return push()
      }
      case 'bid': {
        const a = st.auction
        if (!a || !P || from === a.seller) return
        const amount = Math.floor(+d.amount || 0)
        if (amount <= a.high || amount > P.cash) return
        a.high = amount
        a.bidder = from
        a.endsAt = Math.max(a.endsAt, Date.now() + AUCTION_EXTEND_MS)
        return push()
      }
    }
  }

  function closeAuction() {
    const a = st.auction
    st.auction = null
    const it = st.items[a.iid]
    const buyer = a.bidder && st.players[a.bidder]
    if (it && buyer && it.owner === a.seller && buyer.cash >= a.high) {
      buyer.cash -= a.high
      if (st.players[a.seller]) st.players[a.seller].cash += a.high
      transfer(a.iid, a.bidder, a.high, a.seller)
      dropOffersWith([a.iid])
      feed({ k: 'sold', iid: a.iid, buyer: a.bidder, price: a.high, seller: a.seller })
    } else {
      feed({ k: 'unsold', iid: a.iid })
    }
  }

  function rumour() {
    const items = Object.entries(st.items)
    if (!items.length) return
    const r = Math.random()
    if (r < 0.4) {
      const lows = items.filter(([, it]) => it.value <= 20)
      if (lows.length) {
        const [iid, it] = pick(lows)
        return feed({ k: 'rumour', type: 'low', iid, owner: it.owner, v: 25 })
      }
    }
    if (r < 0.8) {
      const highs = items.filter(([, it]) => it.value >= 60)
      if (highs.length) {
        const [iid, it] = pick(highs)
        return feed({ k: 'rumour', type: 'high', iid, owner: it.owner, v: 50 })
      }
    }
    const best = items.reduce((m, x) => (x[1].value > m[1].value ? x : m))
    feed({ k: 'rumour', type: 'cat', cat: ITEMS[best[1].k][3] })
  }

  function hostTick() {
    if (!st || !ctx.isHost()) return
    const now = Date.now()
    let changed = false
    if (st.auction && now >= st.auction.endsAt) { closeAuction(); changed = true }
    if (st.phase === 'appraise' && now >= st.endsAt) {
      st.phase = 'market'
      const len = st.minutes * 60000
      st.endsAt = now + len
      st.nextRumourAt = now + len / 4
      changed = true
    } else if (st.phase === 'market') {
      if (st.rumoursLeft > 0 && now >= st.nextRumourAt) {
        rumour()
        st.rumoursLeft--
        st.nextRumourAt = now + (st.minutes * 60000) / 4
        changed = true
      }
      if (now >= st.endsAt && !st.auction) {
        st.phase = 'reveal'
        st.offers = {}
        st.endsAt = now
        changed = true
      }
    }
    if (changed) push()
  }

  function startHostLoop() {
    clearInterval(hostTimer)
    hostTimer = setInterval(hostTick, 250)
  }

  // ---------------- MESSAGES ----------------
  function onMsg(type, d, from) {
    if (destroyed) return
    if (type === 'state') {
      if (from !== ctx.hostId() && from !== me) return
      const now = Date.now()
      if (!ctx.isHost()) st = d
      localEnd = now + (d.left || 0)
      localAuctionEnd = d.auction ? now + d.auction.left : 0
      toastNewFeed(d)
      update()
      return
    }
    if (ctx.isHost()) hostHandle(type, d, from)
  }

  function toastNewFeed(s) {
    for (const ev of s.feed) {
      if (ev.id <= lastFeedSeen) continue
      lastFeedSeen = ev.id
      if (ev.k === 'declined' && ev.to === me) ctx.toast(t('hgDeclined', ctx.name(ev.from)))
      if (ev.k === 'rumour') ctx.toast('🗣️ ' + t('hgRumour') + ': ' + feedText(ev, s), 'rumour')
      if (ev.k === 'deal' && (ev.a === me || ev.b === me)) ctx.toast('🤝 ' + feedText(ev, s), 'good')
      if (ev.k === 'sold' && (ev.buyer === me || ev.seller === me)) ctx.toast('🔨 ' + feedText(ev, s), 'good')
    }
  }

  function feedText(ev, s = st) {
    const N = ctx.name
    switch (ev.k) {
      case 'deal': {
        const side = (items, cash) => [...items.map(i => itemName(i, s)), cash ? money(cash) : ''].filter(Boolean).join(' + ') || t('hgNothing')
        return t('hgDeal', N(ev.a), side(ev.want, ev.wc), N(ev.b), side(ev.give, ev.gc))
      }
      case 'sold': return t('hgSold', itemName(ev.iid, s), N(ev.buyer), num(ev.price))
      case 'unsold': return t('hgUnsold', itemName(ev.iid, s))
      case 'auction': return t('hgAuctionOn', N(ev.seller), itemName(ev.iid, s))
      case 'declined': return t('hgDeclined', N(ev.from))
      case 'failed': return t('hgFailed')
      case 'rumour':
        if (ev.type === 'low') return t('hgRumourLow', N(ev.owner), itemName(ev.iid, s), num(ev.v))
        if (ev.type === 'high') return t('hgRumourHigh', N(ev.owner), itemName(ev.iid, s), num(ev.v))
        return t('hgRumourCat', t('hgCatsShort')[ev.cat])
      default: return ''
    }
  }

  // ---------------- VIEW ----------------
  const root = ctx.root
  function skeleton() {
    root.innerHTML = `
      <div class="hg">
        <header class="hg-top"></header>
        <div class="hg-banner"></div>
        <div class="hg-offers"></div>
        <nav class="hg-tabs">
          <button data-tab="mine">${esc(t('hgMyStall'))}</button>
          <button data-tab="market">${esc(t('hgMarketTab'))}</button>
          <button data-tab="chat">${esc(t('chat'))}</button>
        </nav>
        <div class="hg-body">
          <section class="pane pane-mine"></section>
          <section class="pane pane-market"></section>
          <section class="pane pane-chat"><h3>${esc(t('chat'))}</h3><div class="chat-mount"></div><h3 class="feed-h">📰</h3><div class="hg-feed"></div></section>
        </div>
        <div class="hg-reveal hidden"></div>
      </div>
      <div class="modal-layer hidden"></div>`
    unmountChat?.()
    unmountChat = ctx.mountChat(root.querySelector('.chat-mount'))
    root.querySelectorAll('[data-tab]').forEach(b => (b.onclick = () => { tab = b.dataset.tab; update() }))
    if (!bound) {
      bound = true
      root.addEventListener('click', onClick)
      root.addEventListener('change', onChange)
      root.addEventListener('keydown', e => { if (e.key === 'Enter' && e.target.matches('.pitch')) e.target.blur() })
    }
  }
  let bound = false
  let unmountChat = null

  function itemCard(iid, opts = {}) {
    const it = st.items[iid]
    const [emo, en, bn, cat] = ITEMS[it.k]
    const nm = getLang() === 'bn' ? bn : en
    const knows = it.orig === me || st.phase === 'reveal'
    const myGoal = st.players[me]?.goal
    const mine = it.owner === me
    const editable = mine && st.phase !== 'reveal'
    const auctioning = st.auction?.iid === iid
    return `
      <div class="item cat-${cat} ${opts.sel ? 'sel' : ''} ${auctioning ? 'auctioning' : ''}" data-iid="${iid}" ${opts.selectable ? 'data-toggle="1"' : ''}>
        <div class="emo">${emo}</div>
        <div class="info">
          <div class="nm">${esc(nm)} ${myGoal === cat && (mine || opts.market) ? '<span class="goal-dot" title="collection">★</span>' : ''}</div>
          ${editable && !opts.compact
            ? `<input class="pitch" data-key="pitch-${iid}" data-iid="${iid}" maxlength="80" placeholder="${esc(t('hgPitchPh'))}" value="${esc(it.claim)}" />`
            : it.claim ? `<div class="claim">“${esc(it.claim)}”</div>` : ''}
          <div class="val ${knows ? 'known' : ''}">${knows ? `${esc(t('hgTrueValue'))}: <b>${money(it.value)}</b>` : `❓ ${esc(t('hgUnknown'))}`}</div>
        </div>
        ${opts.actions || ''}
      </div>`
  }

  function myItems(pid) {
    return Object.keys(st.items).filter(i => st.items[i].owner === pid)
  }

  function timeLeft(end) {
    const s = Math.max(0, Math.ceil((end - Date.now()) / 1000))
    return num(Math.floor(s / 60)) + ':' + num(String(s % 60).padStart(2, '0'))
  }

  function renderTop() {
    const P = st.players[me]
    const phaseLbl = st.phase === 'appraise' ? t('hgAppraise') : st.phase === 'market' ? t('hgMarket') : t('hgReveal')
    root.querySelector('.hg-top').innerHTML = `
      <div class="phase">🧺 ${esc(t('haggleName'))} · <span>${esc(phaseLbl)}</span></div>
      <div class="timer" data-timer>${st.phase === 'reveal' ? '' : '⏳ ' + timeLeft(localEnd)}</div>
      ${P ? `<div class="cash">💰 ${money(P.cash)}</div>
        <div class="goal" title="${esc(t('hgGoalInfo', t('hgCats')[P.goal]))}">★ ${esc(t('hgCats')[P.goal])}</div>` : `<div class="spectator">👀</div>`}
      ${ctx.isHost() ? `<button class="btn small ghost" data-act="lobby">${esc(t('backToLobby'))}</button>` : ''}`
  }

  function renderBanner() {
    const el = root.querySelector('.hg-banner')
    const a = st.auction
    if (a && st.items[a.iid]) {
      const P = st.players[me]
      const canBid = P && a.seller !== me
      const steps = [5, 10, 25].map(x => a.high + x)
      el.innerHTML = `
        <div class="auction">
          <div class="a-title">🔨 ${esc(t('hgAuctionOn', ctx.name(a.seller), ''))}</div>
          ${itemCard(a.iid, { compact: true })}
          <div class="a-status">
            <div class="a-high">${a.bidder ? esc(t('hgHighBid', ctx.name(a.bidder), num(a.high))) : esc(t('hgNoBids'))}</div>
            <div class="a-time" data-atimer>⏳ ${timeLeft(localAuctionEnd)}</div>
          </div>
          ${canBid ? `<div class="a-bids">${steps.map(v => `<button class="btn small primary" data-bid="${v}" ${v > P.cash ? 'disabled' : ''}>${esc(t('hgBid', num(v)))}</button>`).join('')}</div>` : ''}
        </div>`
      el.classList.remove('hidden')
    } else if (st.phase === 'appraise') {
      el.innerHTML = `<div class="info-banner">🔍 ${esc(t('hgAppraiseInfo'))}</div>`
      el.classList.remove('hidden')
    } else {
      el.innerHTML = ''
      el.classList.add('hidden')
    }
  }

  function renderOffers() {
    const el = root.querySelector('.hg-offers')
    const incoming = Object.entries(st.offers).filter(([, o]) => o.to === me)
    const side = (items, cash) => [...items.map(i => itemName(i)), cash ? money(cash) : ''].filter(Boolean).join(' + ') || t('hgNothing')
    el.innerHTML = incoming.map(([oid, o]) => `
      <div class="offer-card">
        <div class="o-title">📨 ${esc(t('hgOfferFrom', ctx.name(o.from)))}</div>
        <div class="o-row"><span>${esc(t('hgYouGive'))}:</span> <b>${esc(side(o.wantItems, o.wantCash))}</b></div>
        <div class="o-row"><span>${esc(t('hgYouGet'))}:</span> <b>${esc(side(o.giveItems, o.giveCash))}</b></div>
        <div class="o-btns">
          <button class="btn small primary" data-accept="${oid}">✅ ${esc(t('hgAccept'))}</button>
          <button class="btn small" data-counter="${oid}">↩ ${esc(t('hgCounter'))}</button>
          <button class="btn small ghost" data-decline="${oid}">✖ ${esc(t('hgDecline'))}</button>
        </div>
      </div>`).join('')
  }

  function renderMine() {
    const el = root.querySelector('.pane-mine')
    const P = st.players[me]
    if (!P) { el.innerHTML = `<p class="hint">${esc(t('joinedMidGame'))}</p>`; return }
    const items = myItems(me)
    const outgoing = Object.entries(st.offers).filter(([, o]) => o.from === me)
    el.innerHTML = `
      <h3>${esc(t('hgMyStall'))}</h3>
      <p class="goal-info">★ ${esc(t('hgGoalInfo', t('hgCats')[P.goal]))}</p>
      <div class="items">
        ${items.length ? items.map(iid => itemCard(iid, {
          actions: st.phase === 'market' && !st.auction ? `<button class="btn small" data-auction="${iid}">🔨 ${esc(t('hgAuction'))}</button>` : ''
        })).join('') : `<p class="hint">${esc(t('hgEmptyStall'))}</p>`}
      </div>
      ${outgoing.map(([oid, o]) => `<div class="pending">⏳ ${esc(t('hgPending'))} → ${esc(ctx.name(o.to))} <button class="btn small ghost" data-cancel="${oid}">✖</button></div>`).join('')}`
  }

  function renderMarket() {
    const el = root.querySelector('.pane-market')
    const others = ctx.players().filter(p => p.id !== me && st.players[p.id])
    const gone = Object.keys(st.players).filter(id => id !== me && !others.some(p => p.id === id))
    el.innerHTML = `
      <h3>${esc(t('hgMarketTab'))}</h3>
      ${[...others.map(p => p.id), ...gone].map(pid => {
        const items = myItems(pid)
        const present = others.some(p => p.id === pid)
        return `
          <div class="stall ${present ? '' : 'away'}">
            <div class="stall-head">
              <span class="av">${esc(ctx.avatar(pid))}</span> <b>${esc(ctx.name(pid))}</b>
              <span class="stall-cash">💰 ${money(st.players[pid].cash)}</span>
              ${present && st.phase === 'market' && st.players[me] ? `<button class="btn small primary" data-offer-to="${pid}">💬 ${esc(t('hgOffer'))}</button>` : ''}
            </div>
            <div class="items">${items.length ? items.map(iid => itemCard(iid, { market: true })).join('') : `<p class="hint">${esc(t('hgEmptyStall'))}</p>`}</div>
          </div>`
      }).join('')}`
  }

  function renderFeed() {
    const el = root.querySelector('.hg-feed')
    el.innerHTML = [...st.feed].reverse().slice(0, 15).map(ev => {
      const icon = { deal: '🤝', sold: '🔨', unsold: '🪹', auction: '📢', declined: '🙅', rumour: '🗣️', failed: '⚠️' }[ev.k] || '•'
      return `<div class="ev ev-${ev.k}">${icon} ${esc(feedText(ev))}</div>`
    }).join('')
  }

  function renderComposer() {
    const layer = root.querySelector('.modal-layer')
    if (!composer || !st || st.phase !== 'market' || !st.players[composer.to]) {
      composer = null
      layer.classList.add('hidden')
      layer.innerHTML = ''
      return
    }
    const c = composer
    const P = st.players[me]
    const theirs = myItems(c.to)
    const mine = myItems(me)
    c.wantItems = new Set([...c.wantItems].filter(i => theirs.includes(i)))
    c.giveItems = new Set([...c.giveItems].filter(i => mine.includes(i)))
    c.giveCash = Math.min(c.giveCash, P.cash)
    c.wantCash = Math.min(c.wantCash, st.players[c.to].cash)
    const stepper = (key, val) => `
      <div class="stepper" data-step="${key}">
        <button data-d="-25">−25</button><button data-d="-5">−5</button>
        <span>${money(val)}</span>
        <button data-d="5">+5</button><button data-d="25">+25</button>
      </div>`
    layer.innerHTML = `
      <div class="modal">
        <h3>${esc(t('hgOfferTo', ctx.name(c.to)))}</h3>
        <div class="cols">
          <div>
            <h4>${esc(t('hgYouGet'))}</h4>
            <div class="items pick">${theirs.map(iid => itemCard(iid, { compact: true, selectable: true, sel: c.wantItems.has(iid), market: true })).join('') || `<p class="hint">${esc(t('hgEmptyStall'))}</p>`}</div>
            ${stepper('wantCash', c.wantCash)}
          </div>
          <div>
            <h4>${esc(t('hgYouGive'))}</h4>
            <div class="items pick">${mine.map(iid => itemCard(iid, { compact: true, selectable: true, sel: c.giveItems.has(iid) })).join('') || `<p class="hint">${esc(t('hgEmptyStall'))}</p>`}</div>
            ${stepper('giveCash', c.giveCash)}
          </div>
        </div>
        <div class="o-btns">
          <button class="btn primary" data-act="send-offer" ${!c.wantItems.size && !c.giveItems.size ? 'disabled' : ''}>📨 ${esc(t('hgSendOffer'))}</button>
          <button class="btn ghost" data-act="close-offer">${esc(t('hgCancel'))}</button>
        </div>
      </div>`
    layer.classList.remove('hidden')
  }

  function renderReveal() {
    const el = root.querySelector('.hg-reveal')
    if (st.phase !== 'reveal') { el.classList.add('hidden'); el.innerHTML = ''; return }
    const rows = Object.entries(st.players).map(([pid, P]) => {
      const items = myItems(pid)
      const itemsVal = items.reduce((s, i) => s + st.items[i].value, 0)
      const bonus = items.filter(i => ITEMS[st.items[i].k][3] === P.goal).length * GOAL_BONUS
      return { pid, cash: P.cash, items, itemsVal, bonus, total: P.cash + itemsVal + bonus }
    }).sort((a, b) => b.total - a.total)

    let scam = null, deal = null
    for (const s of st.sales) {
      const v = st.items[s.iid]?.value ?? 0
      if (s.price - v > 0 && (!scam || s.price - v > scam.d)) scam = { ...s, v, d: s.price - v }
      if (v - s.price > 0 && (!deal || v - s.price > deal.d)) deal = { ...s, v, d: v - s.price }
    }
    const N = ctx.name
    el.innerHTML = `
      <div class="reveal-card">
        <h2>🎉 ${esc(t('hgWinner', N(rows[0]?.pid)))}</h2>
        ${scam ? `<div class="award scam"><b>🤡 ${esc(t('hgBiggestScam'))}</b><p>${esc(t('hgScamText', N(scam.seller), itemName(scam.iid), num(scam.v), N(scam.buyer), num(scam.price)))}</p></div>` : ''}
        ${deal ? `<div class="award deal"><b>💎 ${esc(t('hgBestDeal'))}</b><p>${esc(t('hgDealText', N(deal.buyer), itemName(deal.iid), num(deal.v), N(deal.seller), num(deal.price)))}</p></div>` : ''}
        <ol class="ranking">
          ${rows.map((r, i) => `
            <li style="animation-delay:${0.3 + i * 0.35}s">
              <div class="r-head"><span class="medal">${['🥇', '🥈', '🥉'][i] || num(i + 1)}</span>
                <span class="av">${esc(ctx.avatar(r.pid))}</span> <b>${esc(N(r.pid))}</b>
                <span class="r-total">${money(r.total)}</span></div>
              <div class="r-break">💰 ${money(r.cash)} · 🧺 ${money(r.itemsVal)} · ★ ${money(r.bonus)}</div>
              <div class="r-items">${r.items.map(iid => {
                const it = st.items[iid]
                return `<span class="r-item" title="${esc(it.claim)}">${ITEMS[it.k][0]} ${money(it.value)}${it.claim ? ` <i>“${esc(it.claim)}”</i>` : ''}</span>`
              }).join('')}</div>
            </li>`).join('')}
        </ol>
        ${ctx.isHost()
          ? `<div class="o-btns"><button class="btn big primary" data-act="again">🔁 ${esc(t('hgPlayAgain'))}</button><button class="btn" data-act="lobby">${esc(t('backToLobby'))}</button></div>`
          : `<p class="waiting">${esc(t('waitingHost'))}</p>`}
      </div>`
    el.classList.remove('hidden')
  }

  function update() {
    if (!st || destroyed) return
    // preserve focus & typing inside pitch inputs across re-renders
    const ae = document.activeElement
    const key = ae?.dataset?.key
    const val = ae?.value
    const sel = key ? [ae.selectionStart, ae.selectionEnd] : null

    root.querySelector('.hg').dataset.tab = tab
    root.querySelectorAll('[data-tab]').forEach(b => b.classList.toggle('on', b.dataset.tab === tab))
    renderTop(); renderBanner(); renderOffers(); renderMine(); renderMarket(); renderFeed(); renderComposer(); renderReveal()

    if (key) {
      const el = root.querySelector(`[data-key="${key}"]`)
      if (el) { el.value = val; el.focus(); try { el.setSelectionRange(...sel) } catch {} }
    }
  }

  // ---------------- INPUT ----------------
  function onChange(e) {
    if (e.target.matches('.pitch')) ctx.toHost('claim', { iid: e.target.dataset.iid, text: e.target.value })
  }

  function onClick(e) {
    const b = e.target.closest('button, [data-toggle]')
    if (!b || !st) return
    const d = b.dataset
    if (d.act === 'lobby') return ctx.endGame()
    if (d.act === 'again') { if (ctx.isHost()) { lastFeedSeen = 0; newRound() } return }
    if (d.auction) return ctx.toHost('auction', { iid: d.auction })
    if (d.bid) return ctx.toHost('bid', { amount: +d.bid })
    if (d.cancel) return ctx.toHost('cancelOffer', { oid: d.cancel })
    if (d.accept) return ctx.toHost('respond', { oid: d.accept, accept: true })
    if (d.decline) return ctx.toHost('respond', { oid: d.decline, accept: false })
    if (d.counter) {
      const o = st.offers[d.counter]
      ctx.toHost('respond', { oid: d.counter, accept: false })
      if (o) composer = { to: o.from, wantItems: new Set(o.giveItems), giveItems: new Set(o.wantItems), giveCash: o.wantCash, wantCash: o.giveCash }
      return renderComposer()
    }
    if (d.offerTo) {
      composer = { to: d.offerTo, wantItems: new Set(), giveItems: new Set(), giveCash: 0, wantCash: 0 }
      return renderComposer()
    }
    if (d.toggle && composer) {
      const iid = d.iid
      const set = st.items[iid].owner === me ? composer.giveItems : composer.wantItems
      set.has(iid) ? set.delete(iid) : set.add(iid)
      return renderComposer()
    }
    if (b.parentElement?.dataset.step && composer) {
      const k = b.parentElement.dataset.step
      composer[k] = Math.max(0, composer[k] + +b.dataset.d)
      return renderComposer()
    }
    if (d.act === 'send-offer' && composer) {
      ctx.toHost('offer', { to: composer.to, wantItems: [...composer.wantItems], giveItems: [...composer.giveItems], giveCash: composer.giveCash, wantCash: composer.wantCash })
      composer = null
      return renderComposer()
    }
    if (d.act === 'close-offer') { composer = null; return renderComposer() }
  }

  // ---------------- LIFECYCLE ----------------
  skeleton()
  uiTimer = setInterval(() => {
    if (!st) return
    const tEl = root.querySelector('[data-timer]')
    if (tEl && st.phase !== 'reveal') tEl.textContent = '⏳ ' + timeLeft(localEnd)
    const aEl = root.querySelector('[data-atimer]')
    if (aEl) aEl.textContent = '⏳ ' + timeLeft(localAuctionEnd)
  }, 250)

  // defer: the app registers this game object right after create() returns
  if (ctx.isHost() && !late) setTimeout(() => { if (!destroyed) { newRound(); startHostLoop() } })
  else root.querySelector('.pane-mine').innerHTML = `<p class="hint">${esc(t('connecting'))}</p>`

  return {
    onMsg,
    onJoin() { if (ctx.isHost() && st) push() },
    onLeave(id) {
      if (!ctx.isHost() || !st) return
      for (const [oid, o] of Object.entries(st.offers)) if (o.from === id || o.to === id) delete st.offers[oid]
      push()
    },
    becomeHost() {
      if (!st) { newRound(); startHostLoop(); return }
      st = structuredClone(st)
      st.endsAt = localEnd
      if (st.auction) st.auction.endsAt = localAuctionEnd
      startHostLoop()
      push()
    },
    render() { skeleton(); update() },
    destroy() {
      destroyed = true
      clearInterval(hostTimer)
      clearInterval(uiTimer)
      unmountChat?.()
    }
  }
}
