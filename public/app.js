(() => {
const $ = s => document.querySelector(s), $$ = s => [...document.querySelectorAll(s)];
const T = (k, v) => I18N.t(k, v), N = s => I18N.name(s);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const rnd = n => Math.floor(Math.random() * n);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const MAXQ = 8;
let myName = "", socket = null, lobby = null, G = null, screen = "s-lang";

const show = id => { screen = id; $$(".screen").forEach(e => e.classList.toggle("active", e.id === id)); window.scrollTo(0, 0); };

/* ---------- sonido (bips opcionales) ---------- */
let ac;
function beep(f = 600, d = .1) {
  try {
    ac = ac || new (window.AudioContext || window.webkitAudioContext)();
    const o = ac.createOscillator(), g = ac.createGain();
    o.type = "square"; o.frequency.value = f; g.gain.value = .03;
    o.connect(g); g.connect(ac.destination); o.start(); o.stop(ac.currentTime + d);
  } catch (e) {}
}

/* ---------- pantallas iniciales ---------- */
$$("[data-lang]").forEach(b => b.onclick = () => {
  I18N.setLang(b.dataset.lang); I18N.apply(); show("s-name"); $("#name-in").focus();
});
$$("[data-go]").forEach(b => b.onclick = () => show(b.dataset.go));
const goName = () => {
  const v = $("#name-in").value.trim().slice(0, 12);
  if (!v) { const i = $("#name-in"); i.classList.remove("bad"); void i.offsetWidth; i.classList.add("bad"); return; }
  myName = v; show("s-mode");
};
$("#name-ok").onclick = goName;
$("#name-in").onkeydown = e => { if (e.key === "Enter") goName(); };
const tvClick = (id, fn) => { const t = $(id); t.onclick = fn; t.onkeydown = e => { if (e.key === "Enter" || e.key === " ") fn(); }; };
tvClick("#tv-online", () => { $("#on-err").textContent = ""; show("s-online"); });
tvClick("#tv-solo", () => startSolo());

/* ---------- cuenta atrás y ruleta ---------- */
async function countdown(g) {
  show("s-count");
  const el = $("#count-num");
  for (const k of ["3", "2", "1", "go"]) {
    if (G !== g) return false;
    el.textContent = k === "go" ? T("go") : k;
    el.classList.remove("zoom"); void el.offsetWidth; el.classList.add("zoom");
    beep(k === "go" ? 880 : 520, k === "go" ? .35 : .12);
    await sleep(850);
  }
  return G === g;
}
async function roulette(g, target) {
  show("s-roul");
  const n = THEMES.length, box = $("#roul");
  box.innerHTML = "";
  const cells = THEMES.map(t => {
    const d = document.createElement("div");
    d.className = "cell";
    d.innerHTML = `<span class="em">${t.icon}</span><span class="nm">${esc(N(t.name))}</span>`;
    box.appendChild(d); return d;
  });
  let pos = rnd(n);
  const steps = n * 2 + ((target - pos + n) % n); // acaba justo en la casilla elegida
  cells[pos].classList.add("hl");
  for (let i = 1; i <= steps; i++) {
    await sleep(45 + Math.pow(i / steps, 3) * 320);
    if (G !== g) return false;
    cells[pos].classList.remove("hl");
    pos = (pos + 1) % n;
    cells[pos].classList.add("hl");
    beep(260 + (i % 6) * 50, .05);
  }
  cells[pos].classList.remove("hl"); cells[pos].classList.add("win"); // amarillo + 3 parpadeos
  beep(1000, .4);
  await sleep(2000);
  return G === g;
}

/* ---------- tablero ---------- */
function buildBoard() {
  const b = $("#board"); b.innerHTML = "";
  const hidden = G.role === "blind";
  THEMES[G.theme].chars.forEach((c, i) => {
    const d = document.createElement("button");
    d.className = "card" + (G.role === "responder" && i === G.secret ? " secret" : "");
    d.innerHTML = `<span class="em">${hidden ? "❓" : c[1]}</span><span class="nm">${hidden ? "???" : esc(N(c[0]))}</span>`;
    d.onclick = () => onCard(i, d);
    b.appendChild(d);
  });
}
function onCard(i, el) {
  if (G.done || (G.role !== "solo" && G.role !== "guesser")) return;
  if (G.guessing) {
    if (!confirm(T("confirmGuess", { n: N(THEMES[G.theme].chars[i][0]) }))) return;
    setGuessing(false);
    if (G.mode === "solo") endSolo(i === G.secret); else socket.emit("guess", i);
  } else el.classList.toggle("out");
}
function setGuessing(on) {
  G.guessing = on;
  $("#btn-guess").textContent = on ? T("cancel") : T("risk");
  $("#board").classList.toggle("guessing", on);
  $("#g-hint").textContent = on ? T("guessHint") : "";
}
$("#btn-guess").onclick = () => { if (G && !G.done) setGuessing(!G.guessing); };

function addLog(text, res, id) {
  const l = $("#log"), d = document.createElement("div");
  d.className = "msg"; if (id != null) d.id = "q" + id;
  d.innerHTML = `<span class="q">${esc(text)}</span><span class="vs"></span><b class="a ${res || ""}">${res ? esc(T(res)) : "…"}</b>`;
  l.appendChild(d); l.scrollTop = l.scrollHeight; return d;
}
const updCount = n => { $("#g-count").textContent = T("questions", { n }); };

function enterGame() {
  const g = G;
  show("s-game");
  $("#s-game").className = "screen active r-" + g.role;
  const th = THEMES[g.theme];
  $("#g-theme").textContent = g.role === "blind" ? "???" : N(th.name);
  const roleTxt = { solo: T("roleSolo"), guesser: T("roleGuesser"), blind: T("roleBlind"),
    responder: g.role === "responder" ? T("roleResp", { n: N(th.chars[g.secret || 0][0]) }) : "" }[g.role];
  $("#g-role").textContent = roleTxt;
  buildBoard();
  $("#log").innerHTML = "";
  updCount(0); setGuessing(false);
  if (g.role === "solo") { $("#q-ask").disabled = false; fillSel(); }
  if (g.role === "guesser") { $("#q-send").disabled = false; $("#q-in").value = ""; showRoleCard(); }
  if (g.role === "responder" || g.role === "blind") { setVote(false, T("waitQ")); }
  g.ready = true;
  g.queue.splice(0).forEach(([fn, a]) => fn(...a));
}
function showRoleCard() {
  const c = $("#rolecard"); c.hidden = false;
  const close = () => { c.hidden = true; };
  c.onclick = close; setTimeout(close, 3200);
}

/* ---------- modo solitario ---------- */
function soloTags(ti) {
  const cnt = {};
  THEMES[ti].chars.forEach(c => c[2].split(" ").forEach(t => cnt[t] = (cnt[t] || 0) + 1));
  return Object.keys(cnt).filter(t => cnt[t] < THEMES[ti].chars.length && I18N.hasQ(t));
}
async function startSolo() {
  const g = G = { mode: "solo", role: "solo", theme: rnd(THEMES.length), secret: rnd(10), asked: 0, done: false, ready: false, queue: [] };
  g.tags = soloTags(g.theme); g.used = [];
  if (!(await countdown(g))) return;
  if (!(await roulette(g, g.theme))) return;
  enterGame();
}
function fillSel() {
  const sel = $("#q-sel");
  sel.innerHTML = `<option value="">${esc(T("pickQ"))}</option>`;
  G.tags.filter(t => !G.used.includes(t)).forEach(t => sel.insertAdjacentHTML("beforeend", `<option value="${t}">${esc(I18N.q(t))}</option>`));
}
$("#q-ask").onclick = () => {
  if (!G || G.mode !== "solo" || G.done || G.asked >= MAXQ) return;
  const t = $("#q-sel").value; if (!t) return;
  const yes = THEMES[G.theme].chars[G.secret][2].split(" ").includes(t);
  G.used.push(t); G.asked++;
  addLog(I18N.q(t), yes ? "yes" : "no");
  updCount(G.asked); fillSel();
  if (G.asked >= MAXQ) $("#q-ask").disabled = true;
};
function endSolo(ok) {
  G.done = true;
  showEnd({ ok, secret: G.secret, theme: G.theme, win: ok });
}

/* ---------- final de ronda ---------- */
function showEnd(i) {
  show("s-end");
  $("#e-title").textContent = T(i.win ? "win" : "lose");
  $("#e-was").textContent = T("itWas", { n: N(THEMES[i.theme].chars[i.secret][0]) });
  let extra = "";
  if (G.mode === "online") {
    extra = (i.ok ? T("guesserWins") : T("respWin")) + " · " + (i.hadBlind ? T("blindWas", { n: i.blind || "?" }) : T("noBlind"));
  }
  $("#e-extra").textContent = extra;
  renderEndBtns();
}
function renderEndBtns() {
  const sc = $("#e-scores"), nx = $("#e-next"), wt = $("#e-wait");
  if (!G || G.mode === "solo") {
    sc.innerHTML = ""; wt.style.display = "none";
    nx.style.display = ""; nx.textContent = T("again"); nx.disabled = false;
    return;
  }
  if (lobby) {
    sc.innerHTML = `<div class="title sm">${esc(T("scores"))}</div>` +
      [...lobby.players].sort((a, b) => b.score - a.score).map(p => `<div class="row"><span>${esc(p.name)}</span><span>${p.score}</span></div>`).join("");
  }
  const host = lobby && lobby.host === socket.id, can = lobby && lobby.players.length >= 2;
  nx.style.display = host ? "" : "none"; nx.textContent = T("next"); nx.disabled = !can;
  wt.style.display = host ? "none" : "";
}
$("#e-next").onclick = () => { if (G.mode === "solo") startSolo(); else socket.emit("start"); };
$("#e-exit").onclick = exitGame;
function exitGame() {
  if (socket) socket.emit("leave");
  lobby = null; G = null; show("s-mode");
}

/* ---------- online ---------- */
const errText = c => T({ noroom: "noroom", started: "started", full: "full", name: "errCode" }[c] || "errConn");
function ensureSocket() {
  if (socket) return socket;
  socket = io();
  socket.on("connect_error", () => { $("#on-err").textContent = $("#join-err").textContent = T("errConn"); });
  // los eventos de partida que llegan mientras se ve la ruleta se guardan y se aplican al entrar al tablero
  const ev = (name, fn) => socket.on(name, (...a) => {
    if (!G) return; if (G.mode === "online" && !G.ready) G.queue.push([fn, a]); else fn(...a);
  });
  socket.on("lobby", l => {
    lobby = l;
    if (screen === "s-lobby") renderLobby();
    if (screen === "s-end") renderEndBtns();
  });
  socket.on("aborted", () => {
    G = null; show("s-lobby"); renderLobby(); $("#l-msg").textContent = T("aborted");
  });
  socket.on("round", async r => {
    const g = G = { mode: "online", role: r.role, theme: r.theme, secret: r.secret, asked: 0, done: false, ready: false, queue: [], qid: null };
    $("#rolecard").hidden = true;
    if (!(await countdown(g))) return;
    if (!(await roulette(g, r.theme))) return;
    enterGame();
  });
  ev("question", q => {
    G.qid = q.id; G.voted = false;
    addLog(q.text, "", q.id);
    if (G.role === "guesser") { $("#q-send").disabled = true; $("#q-in").disabled = true; }
    else setVote(true, T("voteNow"));
  });
  ev("votes", v => {
    const el = $("#q" + v.id + " .vs");
    if (el) el.textContent = v.votes.map(x => x.n + " " + (x.a ? "✔" : "✖")).join("  ");
  });
  ev("answer", a => {
    const el = $("#q" + a.id + " .a");
    if (el) { el.textContent = T(a.res); el.className = "a " + a.res; }
    G.asked = a.counted; updCount(a.counted);
    if (G.role === "guesser") { $("#q-in").disabled = false; $("#q-send").disabled = a.counted >= MAXQ; $("#q-in").value = ""; }
    else setVote(false, T("waitQ"));
  });
  ev("end", e => {
    G.done = true; setGuessing(false);
    const win = G.role === "guesser" ? e.ok : G.role === "blind" ? !e.ok : true;
    showEnd({ ...e, win });
  });
  return socket;
}
function setVote(on, msg) {
  $("#v-yes").disabled = $("#v-no").disabled = !on;
  $("#v-msg").textContent = msg || "";
}
const vote = a => { if (!G || G.qid == null || G.voted) return; G.voted = true; socket.emit("vote", G.qid, a); setVote(false, T("voted")); };
$("#v-yes").onclick = () => vote(true);
$("#v-no").onclick = () => vote(false);
const sendQ = () => {
  const t = $("#q-in").value.trim();
  if (!t || !G || G.role !== "guesser" || $("#q-send").disabled) return;
  socket.emit("ask", t);
};
$("#q-send").onclick = sendQ;
$("#q-in").onkeydown = e => { if (e.key === "Enter") sendQ(); };

$("#b-create").onclick = () => {
  $("#on-err").textContent = "";
  ensureSocket().emit("create", myName, r => {
    if (r.error) { $("#on-err").textContent = errText(r.error); return; }
    show("s-lobby");
  });
};
$("#b-joinmenu").onclick = () => { $("#join-err").textContent = ""; $("#code-in").value = ""; show("s-join"); };
const doJoin = () => {
  const c = $("#code-in").value.trim().toUpperCase();
  if (c.length !== 5) { $("#join-err").textContent = T("errCode"); return; }
  $("#join-err").textContent = "";
  ensureSocket().emit("join", c, myName, r => {
    if (r.error) { $("#join-err").textContent = errText(r.error); return; }
    show("s-lobby");
  });
};
$("#b-join").onclick = doJoin;
$("#code-in").onkeydown = e => { if (e.key === "Enter") doJoin(); };

function renderLobby() {
  const L = lobby; if (!L) return;
  $("#l-code").textContent = L.code;
  $("#l-count").textContent = T("players", { n: L.players.length });
  $("#l-list").innerHTML = L.players.map(p =>
    `<li>${p.id === L.host ? "👑 " : ""}${esc(p.name)}${p.id === socket.id ? " (" + esc(T("you")) + ")" : ""}</li>`).join("");
  const host = L.host === socket.id;
  $("#l-start").style.display = host ? "" : "none";
  $("#l-start").disabled = L.players.length < 2;
  $("#l-msg").textContent = host ? (L.players.length < 2 ? T("needTwo") : "") : T("waitHost");
}
$("#l-start").onclick = () => socket.emit("start");
$("#l-leave").onclick = exitGame;
$("#b-copy").onclick = async () => {
  const code = lobby ? lobby.code : "", b = $("#b-copy");
  try { await navigator.clipboard.writeText(code); }
  catch (e) { const t = document.createElement("textarea"); t.value = code; document.body.appendChild(t); t.select(); document.execCommand("copy"); t.remove(); }
  b.textContent = T("copied"); setTimeout(() => b.textContent = T("copy"), 1300);
};

I18N.apply();
})();
