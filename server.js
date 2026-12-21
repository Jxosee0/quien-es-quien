const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const THEMES = require("./public/data.js");

const app = express();
app.use(express.static("public"));
const server = http.createServer(app);
const io = new Server(server);

const MAXQ = 8, MAXP = 8, NT = THEMES.length, NC = 10;
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // sin O/0 ni I/1
const rooms = new Map();
const rnd = n => Math.floor(Math.random() * n);
const clean = n => String(n || "").replace(/[<>]/g, "").trim().slice(0, 12);

function genCode() {
  let c;
  do { c = Array.from({ length: 5 }, () => ALPHA[rnd(ALPHA.length)]).join(""); } while (rooms.has(c));
  return c;
}
function sendLobby(room) {
  io.to(room.code).emit("lobby", {
    code: room.code, host: room.host, state: room.state,
    players: room.players.map(p => ({ id: p.id, name: p.name, score: p.score }))
  });
}
const roomOf = s => rooms.get(s.data.code);

function newRound(room) {
  const ps = room.players;
  let gi = ps.findIndex(p => p.id === room.lastGuesser);
  gi = (gi + 1) % ps.length; // rota el adivinador
  const g = ps[gi];
  room.lastGuesser = g.id;
  const theme = rnd(NT), secret = rnd(NC);
  const resp = ps.filter(p => p.id !== g.id);
  const blind = resp.length >= 2 ? resp[rnd(resp.length)].id : null; // ciego solo con 3+ jugadores
  room.state = "playing";
  room.round = { theme, secret, guesser: g.id, blind, qs: [], counted: 0, ended: false };
  sendLobby(room);
  ps.forEach(p => {
    const role = p.id === g.id ? "guesser" : p.id === blind ? "blind" : "responder";
    // Cada jugador recibe SOLO lo que puede ver. El ciego recibe una temática señuelo en la ruleta.
    const th = role === "blind" ? (theme + 1 + rnd(NT - 1)) % NT : theme;
    io.to(p.id).emit("round", {
      role, theme: th, secret: role === "responder" ? secret : null,
      guesser: g.name, maxQ: MAXQ
    });
  });
}

function emitVotes(room, q) {
  io.to(room.code).emit("votes", {
    id: q.id,
    votes: room.players.filter(p => p.id in q.votes).map(p => ({ n: p.name, a: q.votes[p.id] }))
  });
}
function check(room) {
  const r = room.round;
  if (!r || r.ended) return;
  const q = r.qs[r.qs.length - 1];
  if (!q || q.done) return;
  const resp = room.players.filter(p => p.id !== r.guesser);
  const voters = resp.filter(p => p.id in q.votes);
  emitVotes(room, q);
  if (!resp.length || voters.length < resp.length) return;
  q.done = true;
  const y = voters.filter(p => q.votes[p.id]).length, n = voters.length - y;
  const res = y > n ? "yes" : n > y ? "no" : "tie";
  if (res !== "tie") r.counted++; // un empate no gasta pregunta
  io.to(room.code).emit("answer", { id: q.id, res, counted: r.counted });
}

function leave(s) {
  const code = s.data.code;
  if (!code) return;
  s.leave(code);
  s.data.code = null;
  const room = rooms.get(code);
  if (!room) return;
  const i = room.players.findIndex(p => p.id === s.id);
  if (i < 0) return;
  room.players.splice(i, 1);
  if (!room.players.length) { rooms.delete(code); return; }
  if (room.host === s.id) room.host = room.players[0].id;
  if (room.state === "playing") {
    const r = room.round;
    if (room.players.length < 2 || s.id === r.guesser) {
      r.ended = true;
      room.state = "lobby";
      sendLobby(room);
      io.to(code).emit("aborted");
      return;
    }
    check(room);
  }
  sendLobby(room);
}

io.on("connection", s => {
  s.data.code = null;

  s.on("create", (name, cb) => {
    if (typeof cb !== "function") return;
    leave(s);
    name = clean(name);
    if (!name) return cb({ error: "name" });
    const code = genCode();
    const room = { code, host: s.id, players: [{ id: s.id, name, score: 0 }], state: "lobby", round: null, lastGuesser: null };
    rooms.set(code, room);
    s.join(code); s.data.code = code;
    cb({ ok: true, code });
    sendLobby(room);
  });

  s.on("join", (code, name, cb) => {
    if (typeof cb !== "function") return;
    leave(s);
    code = String(code || "").trim().toUpperCase();
    name = clean(name);
    const room = rooms.get(code);
    if (!name) return cb({ error: "name" });
    if (!room) return cb({ error: "noroom" });
    if (room.state === "playing") return cb({ error: "started" });
    if (room.players.length >= MAXP) return cb({ error: "full" });
    room.players.push({ id: s.id, name, score: 0 });
    s.join(code); s.data.code = code;
    cb({ ok: true, code });
    sendLobby(room);
  });

  s.on("start", () => {
    const room = roomOf(s);
    if (!room || room.host !== s.id || room.state === "playing" || room.players.length < 2) return;
    newRound(room);
  });

  s.on("ask", text => {
    const room = roomOf(s), r = room && room.round;
    if (!r || r.ended || room.state !== "playing" || s.id !== r.guesser) return;
    const last = r.qs[r.qs.length - 1];
    if ((last && !last.done) || r.counted >= MAXQ) return;
    text = String(text || "").trim().slice(0, 120);
    if (!text) return;
    const q = { id: r.qs.length, text, votes: {}, done: false };
    r.qs.push(q);
    io.to(room.code).emit("question", { id: q.id, text });
  });

  s.on("vote", (id, ans) => {
    const room = roomOf(s), r = room && room.round;
    if (!r || r.ended || s.id === r.guesser) return;
    const q = r.qs[id];
    if (!q || q.done) return;
    q.votes[s.id] = !!ans;
    check(room);
  });

  s.on("guess", idx => {
    const room = roomOf(s), r = room && room.round;
    if (!r || r.ended || room.state !== "playing" || s.id !== r.guesser) return;
    if (!Number.isInteger(idx) || idx < 0 || idx >= NC) return;
    r.ended = true;
    room.state = "ended";
    const ok = idx === r.secret;
    room.players.forEach(p => {
      if (p.id === r.guesser) { if (ok) p.score += 2; }
      else if (!ok) p.score += 1;                       // si falla: ganan los respondedores (ciego incluido)
      else if (p.id !== r.blind) p.score += 1;          // si acierta: ganan el adivinador y los no ciegos
    });
    const b = room.players.find(p => p.id === r.blind);
    io.to(room.code).emit("end", { ok, theme: r.theme, secret: r.secret, blind: b ? b.name : null, hadBlind: !!r.blind });
    sendLobby(room);
  });

  s.on("leave", () => leave(s));
  s.on("disconnect", () => leave(s));
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, "0.0.0.0", () => console.log("¿Quién es quién? en el puerto " + PORT));
