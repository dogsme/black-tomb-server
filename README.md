---
title: BLACK TOMB
emoji: ⚔️
colorFrom: gray
colorTo: red
sdk: docker
app_port: 7860
pinned: false
---

# BLACK TOMB - Server Dungeon

Authoritative Node.js game server version of BLACK TOMB. The Slapjam HTML zip entry is separate and untouched. This build runs a real server: combat, mob AI, boss telegraphs, the 10 second curse, loot rarity rolls, XP, level, CP, doors, cooldowns and potions are all decided on the server. Clients only send intent. Multiple players share one dungeon instance, see each other, get party HP bars and a simple chat. Solo works fine.

## Run locally, one command

```bash
npm install && npm start
```

Open http://localhost:8080, enter a warrior name, play. Port override: `PORT=9000 npm start`.

## Test bot

With the server running:

```bash
npm test
```

The bot joins over WebSocket, moves, attacks, uses Whirlwind, drinks a potion when hurt, equips loot, and exits 0 only after a kill plus a curse tick.

## Endpoints

- `/` game client
- `/health` JSON health and player count
- `/leaderboard` JSON best clear times, persisted in `data/leaderboard.json`, no accounts or passwords

## Controls

Left joystick or WASD to move. ATTACK button or J for the 3 swing combo. WHIRL (K), DRAGON (L), HEAVEN (U) skills with cooldown and MP. DODGE (Space) with i-frames. POTION (Q). Walk over a loot beam to compare, equip or salvage for enhancement stones, gear enhances to +5.

## Deploy options, honest notes

- Render free web service: `render.yaml` is included. Free tier sleeps when idle, first load is slow, WebSockets work, disk is ephemeral so the leaderboard resets on redeploy. No card for the free tier at last check, verify before signup.
- Fly.io: `Dockerfile` and `fly.toml` included, Singapore region, smallest machine. Fly generally asks for a payment method even for small usage, so treat it as card required until proven otherwise.
- Railway: trial credit model, then paid. Good for a quick test, not a permanent free home.
- Own VM plus tunnel: run `npm start` on any always-on machine and expose it with a tunnel you control. Free if the machine already exists, uptime is your problem.
- Nothing here was deployed externally. Pick a host first, then deploy.

## Anti-cheat basics

Server authority for position speed, damage, cooldowns, MP, loot and curse timing. Input is sanitized, message size capped, per-player rate limit 40 messages per second. This stops casual client tampering, it is not a full anti-cheat suite.
