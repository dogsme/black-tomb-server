import WebSocket from "ws";
const url = process.env.WS_URL || "ws://127.0.0.1:8080";
const ws = new WebSocket(url);
let myId = null, last = null, sawCurse = false, kills0 = null, looted = false, chats = 0;
const send = o => ws.send(JSON.stringify(o));
ws.on("open", () => send({ t: "join", name: "BotWarrior" }));
ws.on("message", raw => {
  const m = JSON.parse(raw);
  if (m.t === "welcome") { myId = m.id; console.log("joined id", myId); send({ t: "chat", text: "bot entering" }); }
  if (m.t !== "state") return;
  last = m;
  for (const e of m.events) {
    if (e.t === "curse") sawCurse = true;
    if (e.t === "chat") chats++;
    if (e.t === "loot-offer" && e.id === myId) { looted = true; send({ t: "loot", action: "equip" }); }
  }
  const me = m.players.find(p => p.id === myId);
  if (!me) return;
  if (kills0 === null) kills0 = me.kills;
  const mob = m.mobs.filter(x => x.room === 1).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0]
    || m.mobs.sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0];
  if (mob) {
    const dx = mob.x - me.x, dz = mob.z - me.z, d = Math.hypot(dx, dz);
    send({ t: "move", dx: d > 1.8 ? dx / d : 0, dz: d > 1.8 ? dz / d : 0 });
    if (d <= 2.8) { send({ t: "attack" }); if (me.mp >= 20) send({ t: "skill", skill: "whirl" }); }
  }
  if (me.hp < me.maxHp * 0.45) send({ t: "potion" });
});
const deadline = Date.now() + 45000;
const iv = setInterval(() => {
  const me = last?.players.find(p => p.id === myId);
  const done = me && me.kills > (kills0 ?? 0) && sawCurse;
  if (done || Date.now() > deadline) {
    clearInterval(iv);
    console.log(JSON.stringify({ joined: !!myId, kills: me?.kills, level: me?.level, cp: me?.cp, hp: me?.hp, sawCurse, looted, chats, mobsAlive: last?.mobs.length, doors: last?.doors }, null, 2));
    ws.close();
    process.exit(done ? 0 : 1);
  }
}, 500);
ws.on("error", e => { console.error("ws error", e.message); process.exit(2); });
