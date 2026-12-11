# 🪁 Adda Arcade · আড্ডা আর্কেড

Party games to play with friends in the browser. No downloads, no accounts, no server.
English + বাংলা.

**Play:** https://mehedibhuiyan04.github.io/adda-arcade/

## Games

### 🧺 Haggle (দরদাম): a bluffing bazaar · 2–8 players
- Everyone gets a stall of ridiculous junk (a *slightly haunted pressure cooker*, a *lungi signed by a cricketer*…).
- Only **you** know what your own items are really worth. Write a pitch for each one. Lying is allowed.
- Trade with direct offers (items ⇄ items + cash), counter-offers, or **auctions**.
- You also have a secret **collection** category: each matching item is worth +৳30 to you at the end.
- Market rumours leak hints about who is bluffing.
- At the end the truth is revealed, along with awards for the **biggest scam** and the **best deal**. Richest trader wins.

Best played on a voice call (Discord / WhatsApp / Messenger).

### 🪁 Kite Fight (ঘুড়ি কাটাকাটি): real-time · 1–8 players (+ bots)
- Fly your kite over Old-Dhaka-style rooftops at dusk.
- Cross strings with a rival and **PULL** (hold) to saw through their string. Faster pulling wins. *Bhokatta!*
- Grab 💎 glass manja (sharper string) and 🧵 fresh spools (repair).
- Controls: drag with a finger + PULL button on phones; mouse + click/Space on laptops (arrows/WASD work too).

## How to play with friends
1. Open the site, type your name, press **Create a room**.
2. Press **Copy invite link** and send it to your friends.
3. The host picks a game and presses **Start**.

## How it works
- Static site on **GitHub Pages**, with no backend to run.
- Multiplayer is **peer-to-peer WebRTC** via [Trystero](https://github.com/dmotz/trystero) (bundled in `js/vendor/`, MIT).
  Public Nostr relays are only used for the initial handshake (encrypted with the room code). Game data then flows directly between players.
- The room creator is the **host** and runs the game simulation. If the host leaves, the next player takes over automatically.
- Some strict networks (certain university/office Wi-Fi, some mobile carriers) block direct peer connections. If friends can't see each other, try another network or a phone hotspot.

## Develop
```bash
python3 -m http.server 8000
# open http://localhost:8000/?local in several tabs: "local mode" connects tabs
# of the same browser via BroadcastChannel, so you can test without the internet.
```
