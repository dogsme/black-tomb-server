// BLACK TOMB authoritative game server. Server owns combat, loot, curse, rooms.
// Client only sends intent (move direction, attack, skill, dodge, potion, chat).
const http = require("http");
const fs = require("fs");
const path = require("path");
const { WebSocketServer } = require("ws");

const PORT = process.env.PORT || 8080;
const PUB = path.join(__dirname, "public");
const LB_FILE = path.join(__dirname, "data", "leaderboard.json");
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".png": "image/png", ".json": "application/json" };

let leaderboard = [];
try { leaderboard = JSON.parse(fs.readFileSync(LB_FILE, "utf8")); } catch { leaderboard = []; }
function saveLB() { try { fs.mkdirSync(path.dirname(LB_FILE), { recursive: true }); fs.writeFileSync(LB_FILE, JSON.stringify(leaderboard.slice(0, 50), null, 2)); } catch {} }

// ---------- world definition ----------
const ROOMS = [
  { id: 1, name: "Chamber 1 - Tomb Soldiers", zMin: -14, zMax: 14 },
  { id: 2, name: "Chamber 2 - The Captain", zMin: -44, zMax: -16 },
  { id: 3, name: "Chamber 3 - Black Tomb General", zMin: -74, zMax: -46 },
];
const MOB_TYPES = {
  soldier: { hp: 220, atk: 14, speed: 2.6, range: 1.7, xp: 40, scale: 1 },
  archer: { hp: 160, atk: 18, speed: 2.2, range: 8, xp: 55, scale: 0.95 },
  jiangshi: { hp: 520, atk: 26, speed: 1.8, range: 1.9, xp: 110, scale: 1.15 },
  captain: { hp: 1500, atk: 34, speed: 2.4, range: 2.1, xp: 350, scale: 1.35, elite: true },
  general: { hp: 4200, atk: 44, speed: 2.5, range: 2.4, xp: 1000, scale: 1.7, boss: true },
};
const RARITIES = [
  { name: "common", color: "#cccccc", mult: 1, w: 45 },
  { name: "uncommon", color: "#4ade80", mult: 1.4, w: 28 },
  { name: "rare", color: "#38bdf8", mult: 2, w: 16 },
  { name: "epic", color: "#c084fc", mult: 3, w: 8 },
  { name: "legendary", color: "#fbbf24", mult: 4.5, w: 3 },
];
const SKILLS = {
  whirl: { cd: 6000, mp: 20, dmg: 1.8, radius: 3.4 },
  dragon: { cd: 8000, mp: 25, dmg: 2.4, dash: 6 },
  heaven: { cd: 14000, mp: 40, dmg: 4.2, radius: 2.6 },
};

let nextId = 1;
const players = new Map(); // ws -> player
let mobs = [], loots = [], telegraphs = [], events = [];
let runStartedAt = null, curseAt = Date.now() + 10000, critUntil = 0, enrageUntil = 0, victory = false;

function spawnDungeon() {
  mobs = []; loots = []; telegraphs = []; victory = false; runStartedAt = Date.now();
  curseAt = Date.now() + 10000;
  const add = (type, room, x, z) => {
    const t = MOB_TYPES[type];
    mobs.push({ id: nextId++, type, room, x, z, hp: t.hp, maxHp: t.hp, atk: t.atk, speed: t.speed, range: t.range, xp: t.xp, scale: t.scale, elite: !!t.elite, boss: !!t.boss, alive: true, lastAtk: 0, phase: 1, targetId: null });
  };
  for (let i = 0; i < 6; i++) add("soldier", 1, -6 + (i % 3) * 6, -4 - Math.floor(i / 3) * 6);
  add("archer", 2, -7, -36); add("archer", 2, 7, -36);
  add("jiangshi", 2, -4, -28); add("jiangshi", 2, 4, -28);
  add("captain", 2, 0, -40);
  add("soldier", 3, -6, -56); add("soldier", 3, 6, -56);
  add("general", 3, 0, -66);
}
spawnDungeon();

function roomCleared(r) { return mobs.filter(m => m.room === r && m.alive).length === 0; }
function doorOpen(r) { return r === 1 || roomCleared(r - 1); } // door into room r
function playerRoom(p) { for (const r of ROOMS) if (p.z <= r.zMax && p.z >= r.zMin) return r.id; return p.z > 14 ? 1 : 3; }
function cp(p) { return Math.round(p.atk * 12 + p.def * 20 + p.maxHp * 0.8 + p.level * 150 + p.enhance * 90); }
function rollRarity(boss) {
  if (boss) return RARITIES[4];
  let roll = Math.random() * 100;
  for (const r of RARITIES) { if (roll < r.w) return r; roll -= r.w; }
  return RARITIES[0];
}
function dropLoot(m) {
  const chance = m.boss ? 1 : m.elite ? 0.9 : 0.38;
  if (Math.random() > chance) return;
  const rar = rollRarity(m.boss);
  const kinds = ["Blade", "Armor", "Talisman", "Boots", "Ring"];
  const kind = kinds[Math.floor(Math.random() * kinds.length)];
  loots.push({ id: nextId++, x: m.x, z: m.z, kind, rarity: rar.name, color: rar.color, atk: Math.round(6 * rar.mult + Math.random() * 6), def: Math.round(3 * rar.mult + Math.random() * 4), hp: Math.round(30 * rar.mult) });
}
function damageMob(p, m, mult, label) {
  if (!m.alive) return;
  const crit = Date.now() < critUntil ? Math.random() < 0.55 : Math.random() < 0.15;
  const dmg = Math.round(p.atk * mult * (0.9 + Math.random() * 0.25) * (crit ? 1.9 : 1));
  m.hp -= dmg; m.targetId = p.id;
  events.push({ t: "dmg", x: m.x, z: m.z, dmg, crit, mobId: m.id, label });
  if (m.boss && m.hp < m.maxHp * 0.5 && m.phase === 1) { m.phase = 2; m.speed *= 1.35; m.atk = Math.round(m.atk * 1.3); events.push({ t: "banner", text: "THE GENERAL ENRAGES - PHASE 2" }); }
  if (m.hp <= 0) {
    m.alive = false; p.kills++;
    gainXp(p, m.xp); dropLoot(m);
    events.push({ t: "kill", mobId: m.id, by: p.name });
    if (roomCleared(m.room)) events.push({ t: "banner", text: m.room === 3 ? "BLACK DRAGON SEAL TAKEN" : "CHAMBER CLEARED - DOOR OPEN" });
    if (m.boss) onVictory(p);
  }
}
function gainXp(p, xp) {
  p.xp += xp;
  while (p.xp >= p.level * 220) { p.xp -= p.level * 220; p.level++; p.maxHp += 90; p.atk += 9; p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.45); events.push({ t: "banner", text: p.name + " LEVEL " + p.level }); }
}
function onVictory(p) {
  if (victory) return; victory = true;
  const secs = Math.round((Date.now() - runStartedAt) / 1000);
  for (const pl of players.values()) {
    leaderboard.push({ name: pl.name, seconds: secs, level: pl.level, cp: cp(pl), date: new Date().toISOString() });
  }
  leaderboard.sort((a, b) => a.seconds - b.seconds); leaderboard = leaderboard.slice(0, 50); saveLB();
  events.push({ t: "victory", seconds: secs });
  setTimeout(() => { if (players.size) { spawnDungeon(); for (const pl of players.values()) resetPlayer(pl, true); events.push({ t: "banner", text: "NEW DUNGEON RUN" }); } }, 12000);
}
function resetPlayer(p, keepGear) {
  p.x = (Math.random() * 4 - 2); p.z = 10; p.hp = p.maxHp; p.mp = 100; p.dead = false;
  if (!keepGear) { p.level = 1; p.xp = 0; p.atk = 46; p.def = 10; p.maxHp = 720; p.hp = 720; p.enhance = 0; p.stones = 0; p.kills = 0; p.potions = 5; }
}
function newPlayer(name) {
  const p = { id: nextId++, name, x: 0, z: 10, hp: 720, maxHp: 720, mp: 100, level: 1, xp: 0, atk: 46, def: 10, enhance: 0, stones: 0, kills: 0, potions: 5, dead: false, move: { dx: 0, dz: 0 }, facing: Math.PI, combo: 0, cds: {}, dodgeUntil: 0, lastMsg: [], pendingLoot: null };
  return p;
}

// ---------- http ----------
const server = http.createServer((req, res) => {
  if (req.url === "/health") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify({ ok: true, players: players.size, mobsAlive: mobs.filter(m => m.alive).length, uptime: process.uptime() })); }
  if (req.url === "/leaderboard") { res.writeHead(200, { "Content-Type": "application/json" }); return res.end(JSON.stringify(leaderboard)); }
  let file = req.url === "/" ? "/index.html" : req.url.split("?")[0];
  const full = path.normalize(path.join(PUB, file));
  if (!full.startsWith(PUB)) { res.writeHead(403); return res.end(); }
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); return res.end("not found"); }
    res.writeHead(200, { "Content-Type": MIME[path.extname(full)] || "application/octet-stream" });
    res.end(data);
  });
});

// ---------- websocket ----------
const wss = new WebSocketServer({ server });
function sanitize(s, max) { return String(s || "").replace(/[<>&"']/g, "").slice(0, max).trim(); }
wss.on("connection", (ws) => {
  let p = null;
  ws.on("message", (raw) => {
    if (raw.length > 2048) return;
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    const now = Date.now();
    if (p) { p.lastMsg = p.lastMsg.filter(t => now - t < 1000); if (p.lastMsg.length > 40) return; p.lastMsg.push(now); }
    if (msg.t === "join" && !p) {
      p = newPlayer(sanitize(msg.name, 16) || "Warrior");
      players.set(ws, p);
      if (players.size === 1 && victory) spawnDungeon();
      ws.send(JSON.stringify({ t: "welcome", id: p.id, leaderboard: leaderboard.slice(0, 10) }));
      events.push({ t: "chat", from: "system", text: p.name + " entered the tomb" });
      return;
    }
    if (!p || p.dead) { if (msg.t === "respawn" && p) resetPlayer(p, true); return; }
    if (msg.t === "move") {
      let dx = Number(msg.dx) || 0, dz = Number(msg.dz) || 0;
      const len = Math.hypot(dx, dz); if (len > 1) { dx /= len; dz /= len; }
      p.move = { dx, dz };
      if (len > 0.1) p.facing = Math.atan2(dx, dz);
    } else if (msg.t === "attack") {
      if (now < (p.cds.attack || 0)) return; p.cds.attack = now + 420;
      p.combo = (p.combo + 1) % 3;
      const target = nearestMob(p, 2.9);
      events.push({ t: "swing", id: p.id, combo: p.combo });
      if (target) { p.facing = Math.atan2(target.x - p.x, target.z - p.z); damageMob(p, target, [1, 1.15, 1.45][p.combo], "attack"); }
    } else if (msg.t === "skill" && SKILLS[msg.skill]) {
      const s = SKILLS[msg.skill];
      if (now < (p.cds[msg.skill] || 0) || p.mp < s.mp) return;
      p.cds[msg.skill] = now + s.cd; p.mp -= s.mp;
      events.push({ t: "skill", id: p.id, skill: msg.skill, x: p.x, z: p.z });
      if (s.dash) { p.x += Math.sin(p.facing) * s.dash; p.z += Math.cos(p.facing) * s.dash; clampPlayer(p); }
      for (const m of mobs) if (m.alive && Math.hypot(m.x - p.x, m.z - p.z) <= (s.radius || 3)) damageMob(p, m, s.dmg, msg.skill);
    } else if (msg.t === "dodge") {
      if (now < (p.cds.dodge || 0)) return; p.cds.dodge = now + 2600; p.dodgeUntil = now + 450;
      p.x += Math.sin(p.facing) * 3.2; p.z += Math.cos(p.facing) * 3.2; clampPlayer(p);
      events.push({ t: "dodge", id: p.id });
    } else if (msg.t === "potion") {
      if (p.potions <= 0 || now < (p.cds.potion || 0)) return;
      p.cds.potion = now + 5000; p.potions--; p.hp = Math.min(p.maxHp, p.hp + p.maxHp * 0.4);
      events.push({ t: "potion", id: p.id });
    } else if (msg.t === "loot" && p.pendingLoot) {
      const loot = p.pendingLoot; p.pendingLoot = null;
      if (msg.action === "equip") { p.atk += loot.atk; p.def += loot.def; p.maxHp += loot.hp; p.hp += loot.hp; events.push({ t: "chat", from: "system", text: p.name + " equipped " + loot.rarity + " " + loot.kind }); }
      else { p.stones += 2; if (p.enhance < 5 && p.stones >= 3) { p.stones -= 3; p.enhance++; p.atk += 7; events.push({ t: "banner", text: p.name + " ENHANCED +" + p.enhance }); } }
    } else if (msg.t === "chat") {
      const text = sanitize(msg.text, 120); if (text) events.push({ t: "chat", from: p.name, text });
    }
  });
  ws.on("close", () => { if (p) { players.delete(ws); events.push({ t: "chat", from: "system", text: p.name + " left" }); if (players.size === 0) spawnDungeon(); } });
});
function nearestMob(p, range) {
  let best = null, bd = range;
  for (const m of mobs) if (m.alive) { const d = Math.hypot(m.x - p.x, m.z - p.z); if (d < bd) { bd = d; best = m; } }
  return best;
}
function clampPlayer(p) {
  p.x = Math.max(-10.5, Math.min(10.5, p.x));
  p.z = Math.max(-72, Math.min(13, p.z));
  // doors: cannot cross into next room until current cleared
  if (p.z < -14 && !roomCleared(1)) p.z = -14;
  if (p.z < -44 && !roomCleared(2)) p.z = -44;
}

// ---------- tick ----------
let lastTick = Date.now();
setInterval(() => {
  const now = Date.now(); const dt = Math.min(0.2, (now - lastTick) / 1000); lastTick = now;
  // curse every 10 seconds
  if (now >= curseAt && players.size && !victory) {
    curseAt = now + 10000; enrageUntil = now + 3000; critUntil = now + 6500;
    for (const p of players.values()) if (!p.dead) telegraphs.push({ id: nextId++, x: p.x, z: p.z, r: 3.2, hitAt: now + 1300, dmg: 90, kind: "curse" });
    const boss = mobs.find(m => m.boss && m.alive);
    if (boss && players.size) { const p = [...players.values()][0]; telegraphs.push({ id: nextId++, x: p.x, z: p.z, r: 4.6, hitAt: now + 1600, dmg: 150, kind: "boss-slam" }); }
    events.push({ t: "curse", critUntil });
  }
  for (const tg of telegraphs) if (!tg.done && now >= tg.hitAt) {
    tg.done = true;
    for (const p of players.values()) if (!p.dead && now > p.dodgeUntil && Math.hypot(p.x - tg.x, p.z - tg.z) <= tg.r) hurtPlayer(p, tg.dmg);
    events.push({ t: "telegraph-hit", id: tg.id });
  }
  telegraphs = telegraphs.filter(tg => !tg.done);
  // players move + regen
  for (const p of players.values()) {
    if (p.dead) continue;
    const speed = 6.2;
    p.x += p.move.dx * speed * dt; p.z += p.move.dz * speed * dt; clampPlayer(p);
    p.mp = Math.min(100, p.mp + 7 * dt);
    // loot pickup
    if (!p.pendingLoot) {
      const i = loots.findIndex(l => Math.hypot(l.x - p.x, l.z - p.z) < 1.4);
      if (i >= 0) { p.pendingLoot = loots.splice(i, 1)[0]; events.push({ t: "loot-offer", id: p.id, loot: p.pendingLoot }); }
    }
  }
  // mobs AI
  const alive = [...players.values()].filter(p => !p.dead);
  for (const m of mobs) {
    if (!m.alive || !alive.length) continue;
    const room = ROOMS[m.room - 1];
    const targets = alive.filter(p => playerRoom(p) >= m.room || Math.hypot(p.x - m.x, p.z - m.z) < 16);
    if (!targets.length) continue;
    let target = targets[0], bd = 1e9;
    for (const p of targets) { const d = Math.hypot(p.x - m.x, p.z - m.z); if (d < bd) { bd = d; target = p; } }
    const enraged = now < enrageUntil;
    if (bd > m.range) {
      const sp = m.speed * (enraged ? 1.45 : 1);
      m.x += (target.x - m.x) / bd * sp * dt; m.z += (target.z - m.z) / bd * sp * dt;
      m.x = Math.max(-10.5, Math.min(10.5, m.x)); m.z = Math.max(room.zMin, Math.min(room.zMax, m.z));
    } else if (now - m.lastAtk > (m.type === "archer" ? 1900 : 1300)) {
      m.lastAtk = now;
      if (now > target.dodgeUntil) hurtPlayer(target, Math.round(m.atk * (enraged ? 1.35 : 1)));
      events.push({ t: "mob-attack", mobId: m.id, targetId: target.id });
    }
  }
  broadcast(now);
}, 100);

function hurtPlayer(p, raw) {
  const dmg = Math.max(1, Math.round(raw - p.def * 0.7));
  p.hp -= dmg; events.push({ t: "hurt", id: p.id, dmg });
  if (p.hp <= 0) { p.hp = 0; p.dead = true; p.move = { dx: 0, dz: 0 }; events.push({ t: "death", id: p.id, name: p.name }); }
}
function broadcast(now) {
  if (!players.size) { events = []; return; }
  const state = {
    t: "state", now, curseIn: Math.max(0, curseAt - now), crit: now < critUntil, enrage: now < enrageUntil, victory,
    runSeconds: runStartedAt ? Math.round((now - runStartedAt) / 1000) : 0,
    doors: { 2: doorOpen(2), 3: doorOpen(3) },
    players: [...players.values()].map(p => ({ id: p.id, name: p.name, x: +p.x.toFixed(2), z: +p.z.toFixed(2), facing: +p.facing.toFixed(2), hp: Math.round(p.hp), maxHp: p.maxHp, mp: Math.round(p.mp), level: p.level, xp: p.xp, xpNext: p.level * 220, atk: p.atk, def: p.def, cp: cp(p), potions: p.potions, kills: p.kills, dead: p.dead, enhance: p.enhance, stones: p.stones, cds: Object.fromEntries(Object.entries(p.cds).map(([k, v]) => [k, Math.max(0, v - now)])), pendingLoot: p.pendingLoot })),
    mobs: mobs.filter(m => m.alive).map(m => ({ id: m.id, type: m.type, room: m.room, x: +m.x.toFixed(2), z: +m.z.toFixed(2), hp: Math.round(m.hp), maxHp: m.maxHp, scale: m.scale, elite: m.elite, boss: m.boss, phase: m.phase })),
    loots, telegraphs: telegraphs.map(tg => ({ id: tg.id, x: tg.x, z: tg.z, r: tg.r, kind: tg.kind, inMs: tg.hitAt - now })),
    events,
  };
  events = [];
  const payload = JSON.stringify(state);
  for (const ws of players.keys()) if (ws.readyState === 1) ws.send(payload);
}
server.listen(PORT, () => console.log("BLACK TOMB server on port " + PORT));
