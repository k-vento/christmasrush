// 
//  Present Rush  -  the server
//  Express serves the pages + handles login, Socket.IO handles
//  the live multiplayer stuff.
//  The game: race down the mountain, grab as many presents as
//  you can. Most presents wins!
// 
const express = require('express');
const http = require('http');
const path = require('path');
const session = require('express-session');
const { Server } = require('socket.io');
require('dotenv').config();   // reads your .env file (password, port, etc.)

// --- settings (all can be changed in .env) ---
const PORT = process.env.PORT || 3003;
const SHARED_PASSWORD = process.env.SHARED_PASSWORD || 'christmas';
const MIN_PLAYERS = parseInt(process.env.MIN_PLAYERS || '1', 10);          // 1 = you can test solo
const TRACK = parseInt(process.env.TRACK_LENGTH || '20000', 10);           // how long the mountain is (px)
const RACE_MS = parseInt(process.env.RACE_SECONDS || '120', 10) * 1000;    // max race time

if (!process.env.SHARED_PASSWORD || !process.env.SESSION_SECRET)
  console.warn('Heads up: no .env found, using the default password "christmas".');

// --- web server + login session ---
const app = express();
const server = http.createServer(app);
const io = new Server(server);
const sessionMiddleware = session({
  secret: process.env.SESSION_SECRET || 'dev-secret-change-me',
  resave: false,
  saveUninitialized: false
});
app.use(sessionMiddleware);
io.engine.use(sessionMiddleware);              // lets socket.io see who's logged in
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// bounce anyone who isn't logged in back to the login page
const requireAuth = (req, res, next) =>
  req.session.authenticated && req.session.name ? next() : res.redirect('/login');

app.get('/', (req, res) => res.redirect('/canvas'));
app.get('/login', (req, res) => res.sendFile(path.join(__dirname, 'public', 'login.html')));
app.post('/login', (req, res) => {
  const name = String(req.body.name || '').trim().toLowerCase();
  if (!/^[a-z0-9_-]{1,16}$/.test(name)) return res.redirect('/login?error=name');
  if (req.body.password !== SHARED_PASSWORD) return res.redirect('/login?error=password');
  req.session.authenticated = true;
  req.session.name = name;                     // the server remembers your name, not the browser
  res.redirect('/canvas');
});
app.post('/logout', (req, res) => req.session.destroy(() => res.json({ ok: true })));
app.get('/canvas', requireAuth, (req, res) =>
  res.sendFile(path.join(__dirname, 'participate_game_93.html')));

// ============================================================
//  Game state - the server is the boss of who got what
// ============================================================
const players = {};     // name -> { name, order, connected, socketId, inRace, x, y, score, place }
let joinCounter = 0;
const game = {
  phase: 'lobby',       // lobby -> countdown -> racing -> results -> (back to countdown)
  host: null,           // first person in is the host
  course: null,
  taken: new Set(),     // ids of presents somebody already grabbed
  countdownEnd: 0, raceEnd: 0,
  timers: [], finishCount: 0, results: null, wrappingUp: false
};

const list = () => Object.values(players).sort((a, b) => a.order - b.order);
const connected = () => list().filter((p) => p.connected);
const racers = () => list().filter((p) => p.inRace);
const sendTo = (p, event, data) => { if (p.connected) io.to(p.socketId).emit(event, data); };
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, Number.isFinite(+v) ? +v : lo));

// Make a random mountain: trees/rocks to dodge, presents to grab
function buildCourse() {
  const r = Math.random;
  const obstacles = [], presents = [];

  for (let y = 700; y < TRACK - 500; y += 130 + r() * 50) {
    const count = r() < 0.5 ? 1 : 2;                      // 1 or 2 obstacles per row
    for (let i = 0; i < count; i++)
      obstacles.push({ x: Math.round(120 + r() * 560), y: Math.round(y), t: r() < 0.7 ? 'tree' : 'rock' });
  }
  let id = 0;
  for (let y = 350; y < TRACK - 300; y += 90 + r() * 60)
    presents.push({ id: id++, x: Math.round(110 + r() * 580), y: Math.round(y) });

  return { L: TRACK, obstacles, presents };
}

// what the browser needs to know about the lobby / race
function stateFor(p) {
  const now = Date.now();
  return {
    phase: game.phase, host: game.host, minPlayers: MIN_PLAYERS,
    countdownMs: game.phase === 'countdown' ? Math.max(0, game.countdownEnd - now) : 0,
    raceMsLeft: game.phase === 'racing' ? Math.max(0, game.raceEnd - now) : 0,
    players: list().map((q) => ({ name: q.name, connected: q.connected, score: q.score, place: q.place })),
    results: game.results,
    you: { name: p.name, isHost: game.host === p.name, inRace: p.inRace }
  };
}
const broadcastState = () => list().forEach((p) => sendTo(p, 'state', stateFor(p)));
const clearTimers = () => { game.timers.forEach(clearTimeout); game.timers = []; };

function startRound() {
  clearTimers();
  list().forEach((p) => { if (!p.connected) delete players[p.name]; });   // sweep out anyone who left
  game.course = buildCourse();
  game.taken.clear();
  game.finishCount = 0; game.results = null; game.wrappingUp = false;

  // everybody who's connected right now races; line them up side by side
  const rs = connected();
  rs.forEach((p, i) => {
    Object.assign(p, { inRace: true, x: Math.round(400 + (i - (rs.length - 1) / 2) * 50), y: 0, score: 0, place: 0 });
    sendTo(p, 'course', { ...game.course, startX: p.x });
  });

  game.phase = 'countdown';
  game.countdownEnd = Date.now() + 3500;
  broadcastState();

  game.timers.push(setTimeout(() => {            // 3... 2... 1... GO!
    game.phase = 'racing';
    game.raceEnd = Date.now() + RACE_MS;
    broadcastState();
    game.timers.push(setTimeout(endRace, RACE_MS));
  }, 3500));
}

function endRace() {
  if (game.phase !== 'racing') return;
  clearTimers();
  game.phase = 'results';
  // most presents wins; if tied, whoever got down the mountain first
  game.results = racers()
    .map((p) => ({ name: p.name, score: p.score, place: p.place }))
    .sort((a, b) => b.score - a.score || (a.place || 99) - (b.place || 99));
  broadcastState();
}

// if every racer has made it to the bottom, wrap it up after a short pause
function checkAllDone() {
  if (game.phase !== 'racing' || game.wrappingUp) return;
  const active = racers().filter((p) => p.connected);
  if (active.length === 0) return endRace();
  if (active.every((p) => p.place > 0)) {
    game.wrappingUp = true;
    game.timers.push(setTimeout(endRace, 2000));
  }
}

// if the host left, give the crown to someone else
function fixHost() {
  if (!players[game.host] || !players[game.host].connected) {
    const next = connected()[0];
    game.host = next ? next.name : null;
  }
}

// ~15 times a second, tell everyone where everybody is
setInterval(() => {
  if (game.phase !== 'countdown' && game.phase !== 'racing') return;
  io.emit('snap', { p: racers().filter((p) => p.connected).map((p) => ({
    n: p.name, x: Math.round(p.x), y: Math.round(p.y), sc: p.score })) });
}, 66);

// ============================================================
//  Sockets - one per player
// ============================================================
io.on('connection', (socket) => {
  // not logged in? get lost :)
  const sess = socket.request.session;
  if (!sess || !sess.authenticated || !sess.name) { socket.emit('unauthorized'); return socket.disconnect(true); }
  const name = sess.name;

  let p = players[name];
  if (p) {                                      // same person opened a second tab -> newest tab wins
    const old = io.sockets.sockets.get(p.socketId);
    p.socketId = socket.id; p.connected = true;
    if (old && old.id !== socket.id) old.disconnect(true);
  } else {
    p = players[name] = { name, order: ++joinCounter, connected: true, socketId: socket.id,
      inRace: false, x: 400, y: 0, score: 0, place: 0 };
  }
  fixHost();
  if (!game.host) game.host = name;
  broadcastState();

  const racing = () => game.phase === 'racing' && p.inRace && p.place === 0;

  // host hits "Start race" (or "Race again")
  socket.on('start', () => {
    if (game.host !== name || (game.phase !== 'lobby' && game.phase !== 'results')) return;
    if (connected().length >= MIN_PLAYERS) startRound();
  });

  // the browser tells us where the dot is
  socket.on('pos', (d) => {
    if (!racing() || !d) return;
    p.x = clamp(d.x, 0, 800);
    p.y = clamp(d.y, 0, TRACK + 400);
  });

  // "I drove over a present!" - first one to ask gets it
  socket.on('grab', (d) => {
    if (!racing() || !d) return;
    const pr = game.course.presents[d.id];
    if (!pr || game.taken.has(pr.id)) return;
    if (Math.abs(p.y - pr.y) > 150 || Math.abs(p.x - pr.x) > 150) return;   // no grabbing from across the map
    game.taken.add(pr.id);
    p.score++;
    io.emit('claimed', { id: pr.id });
  });

  // made it to the bottom of the mountain
  socket.on('finish', () => {
    if (!racing() || p.y < TRACK - 200) return;
    p.place = ++game.finishCount;
    broadcastState();
    checkAllDone();
  });

  socket.on('disconnect', () => {
    const q = players[name];
    if (!q || q.socketId !== socket.id) return;            // that was the old tab, ignore
    q.connected = false;
    if (!q.inRace) delete players[name];                   // lobby people just vanish
    if (connected().length === 0) {                        // everybody left -> reset everything
      clearTimers();
      Object.keys(players).forEach((k) => delete players[k]);
      Object.assign(game, { phase: 'lobby', host: null, course: null, results: null });
      return;
    }
    fixHost();
    broadcastState();
    checkAllDone();
  });
});

server.listen(PORT, '0.0.0.0', () => console.log(`Present Rush is live on http://localhost:${PORT}`));
