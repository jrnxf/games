// Shuffleboard's entry: pass-and-play on one phone, solo against the
// computer, or online with a friend in a party. The court is a canvas. Touch
// where along the start line to throw from, pull back like a slingshot and
// let go: the puck slides the other way, harder the further you pulled.
// Offline, the game saves after every throw, so a reload or a trip to the
// menu picks up where it left off. Online, the host on the server holds the
// game (core/host.ts) and this phone slides the same pucks it does.

import "./styles.css";
import screens from "./screens.html?raw";

import { ConnectionBanner } from "../../../shell/banner.ts";
import type { Channel } from "../../../shell/channel.ts";
import { $, show } from "../../../shell/dom.ts";
import type { GameSession } from "../../../shell/session.ts";
import { store } from "../../../shell/storage.ts";
import { LEVELS, newSeed, think, type Level } from "../core/ai.ts";
import {
  COURT_H,
  COURT_W,
  FOUL_Y,
  MAX_SPEED,
  MIN_SPEED,
  PUCK_R,
  PUCKS_EACH,
  START_Y,
  TARGET,
  ZONES,
  isOver,
  newBoard,
  pucksLeft,
  replay,
  shotFromAim,
  shotSpeed,
  throwPuck,
  type Board,
  type Puck,
  type Seat,
  type Shot,
  type SimResult,
} from "../core/board.ts";
import type { ShuffleClientMessage, ShuffleMatch, ShuffleServerMessage } from "../core/protocol.ts";

document.body.insertAdjacentHTML("beforeend", screens);

const { save, loadJson } = store("shuffleboard.");
const DEFAULT_NAMES = ["Zoe", "Kai"] as const;
/** In solo the player is coral and the computer blue. */
const COMPUTER: Seat = 1;
const COMPUTER_NAME = "Computer";
/** How long the computer waits before it lines up, then how long it shows its aim. */
const THINK_MS = 500;
const AIM_MS = 650;
/** The slide plays at the physics clock. */
const TICK_HZ = 120;
/** A pull shorter than this share of a full pull throws nothing. */
const MIN_DRAG = 0.06;
const LEVEL_LABELS: Record<Level, string> = { easy: "Easy", medium: "Medium", hard: "Hard" };
const COLORS = [
  ["#ff6b57", "#b84a3c"],
  ["#45b6ff", "#2c7fb6"],
] as const;
const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)");

interface Saved {
  names: [string, string];
  first: Seat;
  shots: Shot[];
  wins: [number, number];
  /** Solo only: the computer's level and the seed its throws come from. */
  level?: Level;
  seed?: number;
}

/** A puck sliding right now: the slide, the board it ends on, and when it started. */
interface Slide {
  sim: SimResult;
  seats: Seat[];
  next: Board;
  t0: number;
  done: () => void;
}

let solo = false;
let level: Level = "medium";
let names: [string, string] = [...DEFAULT_NAMES];
let wins: [number, number] = [0, 0];
let board: Board = newBoard();
let seed = 0;
let slide: Slide | null = null;
/** Bumped by every new game, so a puck still sliding from the last one is not put on this court. */
let gameId = 0;
/** True on the computer's turn: input waits until its puck stops. */
let thinking = false;
let thinkTimer = 0;
/** The aim on show: this phone's pull, the computer's, or online the friend's (dimmed). */
let aim: Shot | null = null;
let ghost = false;
let drag: { id: number; x: number; y: number; sx: number } | null = null;
let lastAimSent = 0;
let frame = 0;
/** The round count whose scored pucks have been cleared from the court. */
let clearedRounds = -1;

/** Online: the party's channel for this game, and this phone's seat (coral is 0, blue 1). */
let channel: Channel<ShuffleServerMessage, ShuffleClientMessage> | null = null;
let me: Seat = 0;
/** Online: the last match the host sent. The court catches up with it once any sliding puck stops. */
let latest: ShuffleMatch | null = null;
/** Online: the shot count a throw this phone sent was aimed at, until the host answers it. */
let pending: number | null = null;
let wasMine = false;
let banner: ConnectionBanner | null = null;
let toastTimer = 0;

const busy = () => slide !== null;
/** Online, while the friend is on turn or the host has not sent the game yet. */
const waiting = () => channel !== null && (latest === null || (!isOver(board) && board.turn !== me));
const offline = () => channel !== null && !channel.connected;
/** No pulls from the player right now. */
const locked = () => busy() || thinking || isOver(board) || waiting() || offline();

const canvas = $<HTMLCanvasElement>("sb-court");
const ctx = canvas.getContext("2d")!;
/** Court to canvas: scale and offset in CSS pixels. */
let view = { s: 1, ox: 0, oy: 0, w: 0, h: 0, dpr: 1 };

// ---------- saving ----------

function cleanName(raw: string, fallback: string): string {
  return raw.replace(/\s+/g, " ").trim().slice(0, 12) || fallback;
}

const saveKey = () => (solo ? "solo" : "game");

function persist() {
  if (channel) return;
  const saved: Saved = { names, first: board.first, shots: board.shots, wins };
  if (solo) Object.assign(saved, { level, seed });
  save(saveKey(), JSON.stringify(saved));
}

function savedGame(): (Saved & { board: Board; seed: number }) | null {
  const s = loadJson<Saved>(saveKey());
  if (!s || !Array.isArray(s.names) || !Array.isArray(s.shots) || !Array.isArray(s.wins)) return null;
  if (s.first !== 0 && s.first !== 1) return null;
  if (solo && (!s.level || !Object.hasOwn(LEVELS, s.level) || !Number.isInteger(s.seed))) return null;
  const b = replay(s.first, s.shots);
  if (!b) return null;
  const n = (i: 0 | 1) => cleanName(String(s.names[i] ?? ""), DEFAULT_NAMES[i]);
  const w = (i: 0 | 1) => Math.max(0, Math.floor(Number(s.wins[i]) || 0));
  return {
    names: [n(0), n(1)],
    first: s.first,
    shots: s.shots,
    wins: [w(0), w(1)],
    level: s.level,
    seed: s.seed ?? 0,
    board: b,
  };
}

// ---------- drawing the court ----------

function resize() {
  const r = canvas.getBoundingClientRect();
  if (!r.width || !r.height) return;
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  canvas.width = Math.round(r.width * dpr);
  canvas.height = Math.round(r.height * dpr);
  const pad = 6;
  const s = Math.min((r.width - pad * 2) / COURT_W, (r.height - pad * 2) / COURT_H);
  view = {
    s,
    ox: (r.width - COURT_W * s) / 2,
    oy: (r.height - COURT_H * s) / 2,
    w: r.width,
    h: r.height,
    dpr,
  };
  paint();
}

function drawPuck(x: number, y: number, seat: Seat, alpha = 1, ring = false) {
  const [fill, rim] = COLORS[seat];
  ctx.globalAlpha = alpha;
  ctx.beginPath();
  ctx.arc(x, y + 1.5, PUCK_R, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(60, 35, 10, 0.35)";
  ctx.fill();
  ctx.beginPath();
  ctx.arc(x, y, PUCK_R, 0, Math.PI * 2);
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = 3;
  ctx.strokeStyle = rim;
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(x - 3, y - 3.5, 2.5, 0, Math.PI * 2);
  ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
  ctx.fill();
  if (ring) {
    ctx.beginPath();
    ctx.arc(x, y, PUCK_R + 4, 0, Math.PI * 2);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = "#fff";
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
}

function drawCourt() {
  // The playing surface: pale wood, the scoring end warmer.
  const wood = ctx.createLinearGradient(0, 0, 0, COURT_H);
  wood.addColorStop(0, "#f1d7a6");
  wood.addColorStop(1, "#e3c28a");
  ctx.fillStyle = "#3b2a1a";
  ctx.fillRect(-8, -8, COURT_W + 16, COURT_H + 16);
  ctx.fillStyle = wood;
  ctx.fillRect(0, 0, COURT_W, COURT_H);
  const tints = ["rgba(246, 150, 60, 0.45)", "rgba(246, 184, 79, 0.35)", "rgba(246, 205, 120, 0.3)"];
  let top = 0;
  ZONES.forEach((edge, i) => {
    ctx.fillStyle = tints[i]!;
    ctx.fillRect(0, top, COURT_W, edge - top);
    ctx.fillStyle = "rgba(90, 55, 20, 0.55)";
    ctx.fillRect(0, edge - 1, COURT_W, 2);
    ctx.font = "800 22px 'Outfit Variable', system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillStyle = "rgba(90, 55, 20, 0.45)";
    ctx.fillText(String(3 - i), COURT_W / 2, (top + edge) / 2 + 1);
    top = edge;
  });
  // The foul line: a puck must pass it to stay.
  ctx.setLineDash([6, 5]);
  ctx.strokeStyle = "rgba(90, 55, 20, 0.6)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.moveTo(0, FOUL_Y);
  ctx.lineTo(COURT_W, FOUL_Y);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.fillStyle = "rgba(90, 55, 20, 0.18)";
  ctx.fillRect(0, START_Y - 1, COURT_W, 2);
}

function drawAim(shot: Shot, seat: Seat, dim: boolean) {
  const v = shotSpeed(shot);
  const len = 40 + (v / MAX_SPEED) * 230;
  const ex = shot.x + (shot.vx / v) * len;
  const ey = START_Y + (shot.vy / v) * len;
  ctx.globalAlpha = dim ? 0.45 : 0.9;
  ctx.setLineDash([2, 7]);
  ctx.lineCap = "round";
  ctx.lineWidth = 4;
  ctx.strokeStyle = COLORS[seat][0];
  ctx.beginPath();
  ctx.moveTo(shot.x, START_Y);
  ctx.lineTo(ex, ey);
  ctx.stroke();
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;
  drawPuck(shot.x, START_Y, seat, dim ? 0.5 : 1);
}

/** The pucks to show when nothing slides: this round's, or the last round's until the next round starts. */
function restingPucks(): { pucks: Puck[]; counted: Set<number> } {
  if (board.thrown === 0 && board.last && clearedRounds !== board.rounds)
    return { pucks: board.last.pucks, counted: new Set(board.last.counted) };
  return { pucks: board.pucks, counted: new Set() };
}

function paint(now = performance.now()) {
  const { s, ox, oy, dpr } = view;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, view.w, view.h);
  ctx.setTransform(dpr * s, 0, 0, dpr * s, dpr * ox, dpr * oy);
  drawCourt();
  if (slide) {
    const { sim, seats } = slide;
    const i = Math.min(sim.frames.length - 1, Math.floor(((now - slide.t0) / 1000) * TICK_HZ));
    const f = sim.frames[i]!;
    seats.forEach((seat, k) => {
      const gone = sim.gone[k]!;
      if (gone >= 0 && i >= gone) {
        // A puck going off fades over a few ticks.
        const a = 1 - (i - gone) / 12;
        if (a > 0) drawPuck(f[k * 2]!, f[k * 2 + 1]!, seat, a);
        return;
      }
      drawPuck(f[k * 2]!, f[k * 2 + 1]!, seat);
    });
    return;
  }
  const { pucks, counted } = restingPucks();
  pucks.forEach((p, i) => drawPuck(p.x, p.y, p.seat, 1, counted.has(i)));
  if (aim) drawAim(aim, board.turn, ghost);
  else if (!isOver(board) && !waiting() && !thinking) drawPuck(COURT_W / 2, START_Y, board.turn, 0.35);
}

/** Canvas point (CSS pixels) to court units. */
function toCourt(e: PointerEvent) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left - view.ox) / view.s, y: (e.clientY - r.top - view.oy) / view.s };
}

// ---------- players and the dock ----------

function status(seat: Seat): string {
  if (board.winner === seat) return "Winner";
  if (solo && seat === COMPUTER) return LEVEL_LABELS[level];
  const on = !isOver(board) && board.turn === seat;
  if (!channel) return on ? "Your turn" : "";
  if (seat !== me) return on && latest ? "Their turn" : "";
  return on && latest ? "Your turn" : "You";
}

function drawPlayers() {
  const over = isOver(board);
  for (const seat of [0, 1] as const) {
    const el = $(`sb-pl-${seat}`);
    el.classList.toggle("on", board.winner === seat || (!over && board.turn === seat));
    el.querySelector(".sb-name")!.textContent = names[seat];
    el.querySelector(".sb-sub")!.textContent = status(seat);
    el.querySelector(".sb-score b")!.textContent = String(board.scores[seat]);
    const left = over ? 0 : pucksLeft(board, seat);
    el.querySelector(".sb-left")!.innerHTML = Array.from(
      { length: PUCKS_EACH },
      (_, i) => `<i${i < left ? "" : ' class="used"'}></i>`,
    ).join("");
  }
  $("sb-tally").textContent = wins[0] + wins[1] > 0 ? `Games ${wins[0]}–${wins[1]}` : "";
  const wait = waiting();
  $("sb-hint").hidden = over || thinking || wait || busy();
  $("sb-wait").hidden = over || (!thinking && !wait);
  if (thinking || wait) {
    const waitFor = thinking ? COMPUTER : ((1 - me) as Seat);
    $("sb-wait").style.setProperty("--c", `var(--p${waitFor + 1})`);
    $("sb-wait-text").textContent = thinking
      ? "Computer is lining up"
      : latest
        ? `Waiting for ${names[waitFor]}`
        : "Connecting";
  }
  $("sb-result").hidden = !over;
  if (over) drawResult();
}

function drawResult() {
  const w = board.winner!;
  const score = `${board.scores[w]}–${board.scores[(1 - w) as Seat]}`;
  $("sb-result-title").textContent = channel && w === me ? `You win ${score}!` : `${names[w]} wins ${score}!`;
  const again = $<HTMLButtonElement>("sb-again");
  const note = $("sb-note");
  const friend = names[(1 - me) as Seat];
  const flags = channel && latest ? latest.rematch : [false, false];
  again.disabled = flags[me]!;
  again.textContent = flags[me] ? `Waiting for ${friend}` : "Play again";
  const asked = !flags[me] && flags[1 - me];
  note.hidden = !channel;
  note.style.visibility = asked ? "" : "hidden";
  note.textContent = asked ? `${friend} wants a rematch` : " ";
}

function draw() {
  drawPlayers();
  paint();
}

// ---------- throwing ----------

/** Slides `shot` for the player on turn, then puts the court as it ends. False when a new game started meanwhile. */
function slideShot(shot: Shot): Promise<boolean> {
  const out = throwPuck(board, shot);
  if (!out) return Promise.resolve(false);
  const id = gameId;
  const seats = [...board.pucks.map((p) => p.seat), board.turn];
  aim = null;
  ghost = false;
  return new Promise((resolve) => {
    const s: Slide = {
      sim: out.sim,
      seats,
      next: out.board,
      t0: performance.now(),
      done: () => {
        if (id !== gameId || slide !== s) return resolve(false);
        slide = null;
        const before = board;
        board = out.board;
        if (board.rounds > before.rounds) roundOver();
        else if ("vibrate" in navigator) navigator.vibrate(8);
        resolve(true);
      },
    };
    slide = s;
    drawPlayers();
    let hit = 0;
    const step = (now: number) => {
      if (slide !== s) return;
      const i = Math.floor(((now - s.t0) / 1000) * TICK_HZ);
      while (hit < s.sim.hits.length && s.sim.hits[hit]!.tick <= i) {
        if ("vibrate" in navigator) navigator.vibrate(Math.min(25, 6 + s.sim.hits[hit]!.v / 30));
        hit++;
      }
      paint(now);
      if (reducedMotion.matches || i >= s.sim.frames.length - 1) return s.done();
      frame = requestAnimationFrame(step);
    };
    frame = requestAnimationFrame(step);
  });
}

/** A round has just been scored: say how. */
function roundOver() {
  const last = board.last!;
  if ("vibrate" in navigator) navigator.vibrate(last.scorer !== null ? [20, 40, 20] : 12);
  if (isOver(board)) return;
  // Let the scored pucks show a moment, then sweep them so the new round starts on a clear court.
  const round = board.rounds;
  const id = gameId;
  setTimeout(() => {
    if (id !== gameId || board.rounds !== round || slide) return;
    clearedRounds = round;
    paint();
  }, 1600);
  if (last.scorer === null) return toast("No score this round", board.turn);
  const who = channel && last.scorer === me ? "You score" : `${names[last.scorer]} scores`;
  toast(`${who} ${last.points}`, last.scorer);
}

/** The player on turn throws `shot`. */
async function play(shot: Shot) {
  if (busy() || isOver(board)) return;
  const ch = channel;
  const sent = latest;
  if (ch) {
    if (waiting() || !ch.send({ t: "throw", shot, at: board.shots.length })) return;
    pending = board.shots.length;
  }
  if (!(await slideShot(shot)) || ch !== channel) return;
  if (ch) return void (latest !== sent ? settle() : draw());
  if (board.winner !== null) wins[board.winner] += 1;
  persist();
  takeTurn();
}

/**
 * Draws the court and, on the computer's turn, waits a moment, shows the
 * shot it picked and throws it. The pick comes from the court and the game's
 * seed alone, so a reload mid-wait throws the same shot.
 */
function takeTurn() {
  clearTimeout(thinkTimer);
  thinking = solo && !isOver(board) && board.turn === COMPUTER;
  draw();
  if (!thinking) return;
  const before = board;
  const still = () => board === before && $("sb-game").classList.contains("on");
  thinkTimer = window.setTimeout(() => {
    if (!still()) return;
    const t = think(board, level, seed);
    aim = t.shot;
    ghost = false;
    paint();
    thinkTimer = window.setTimeout(() => {
      if (!still()) return;
      thinking = false;
      void play(t.shot);
    }, AIM_MS);
  }, THINK_MS);
}

function stopThinking() {
  clearTimeout(thinkTimer);
  thinking = false;
}

function stopSlide() {
  cancelAnimationFrame(frame);
  slide = null;
}

function startGame(next: Board) {
  gameId++;
  stopSlide();
  board = next;
  aim = null;
  drag = null;
  show("sb-game");
  // The canvas has a size only once its screen is showing.
  resize();
  takeTurn();
}

function rematch() {
  seed = newSeed();
  startGame(newBoard((1 - board.first) as Seat));
  persist();
}

function ourGame() {
  const saved = savedGame();
  if (!saved || saved.names[0] !== names[0] || saved.names[1] !== names[1]) return null;
  return !solo || saved.level === level ? saved : null;
}

/** Who throws first in a new game: the other player after a game, the same one if nobody threw. */
function nextFirst(saved: ReturnType<typeof ourGame>): Seat {
  if (!saved) return 0;
  return saved.shots.length === 0 ? saved.first : ((1 - saved.first) as Seat);
}

function goHome() {
  stopThinking();
  stopSlide();
  const saved = ourGame();
  const first = nextFirst(saved);
  $("sb-resume").hidden = !saved || isOver(saved.board) || saved.shots.length === 0;
  $("sb-lead").textContent =
    `${solo ? "You against the computer." : "One phone, two players."} Take turns sliding four pucks each. ` +
    `Only the furthest puck's player scores, for each of their pucks beyond the other's best. First to ${TARGET} wins.`;
  const colours = ["Coral", solo ? `Blue · ${LEVEL_LABELS[level]}` : "Blue"];
  for (const seat of [0, 1] as const) {
    $(`sb-name-${seat}`).textContent = names[seat];
    $(`sb-sub-${seat}`).textContent = colours[seat] + (seat === first ? " · throws first" : "");
  }
  show("sb-home");
}

$("sb-form").addEventListener("submit", (e) => {
  e.preventDefault();
  const saved = ourGame();
  wins = saved ? saved.wins : [0, 0];
  seed = newSeed();
  startGame(newBoard(nextFirst(saved)));
  persist();
});

$("sb-resume").addEventListener("click", () => {
  const saved = ourGame();
  if (!saved) return goHome();
  wins = saved.wins;
  seed = saved.seed;
  startGame(saved.board);
});

// ---------- aiming ----------

/** Drag length in CSS pixels for a full-power throw. */
const maxDrag = () => Math.min(220, Math.max(120, view.h * 0.32));

function sendAim(force = false) {
  if (!channel) return;
  const now = performance.now();
  if (!force && now - lastAimSent < 66) return;
  lastAimSent = now;
  channel.send({ t: "aim", aim });
}

canvas.addEventListener("pointerdown", (e) => {
  if (drag || locked()) return;
  const p = toCourt(e);
  drag = {
    id: e.pointerId,
    x: e.clientX,
    y: e.clientY,
    sx: Math.max(PUCK_R, Math.min(COURT_W - PUCK_R, p.x)),
  };
  aim = null;
  ghost = false;
  try {
    canvas.setPointerCapture(e.pointerId);
  } catch {
    // Synthetic pointers in tests cannot be captured.
  }
  e.preventDefault();
});

canvas.addEventListener("pointermove", (e) => {
  const d = drag;
  if (!d || e.pointerId !== d.id) return;
  if (locked()) return cancelDrag();
  // Pull back like a slingshot: the puck goes the opposite way to the drag.
  const dx = d.x - e.clientX;
  const dy = d.y - e.clientY;
  const pull = Math.min(1, Math.sqrt(dx * dx + dy * dy) / maxDrag());
  aim =
    pull >= MIN_DRAG && dy < 0
      ? shotFromAim(d.sx, dx, dy, (MIN_SPEED + pull * (MAX_SPEED - MIN_SPEED)) / MAX_SPEED)
      : null;
  paint();
  sendAim();
});

function release(e: PointerEvent, cancelled: boolean) {
  const d = drag;
  if (!d || e.pointerId !== d.id) return;
  drag = null;
  const shot = aim;
  aim = null;
  if (cancelled || !shot || locked()) {
    sendAim(true);
    return paint();
  }
  void play(shot);
}

function cancelDrag() {
  drag = null;
  aim = null;
  sendAim(true);
  paint();
}

canvas.addEventListener("pointerup", (e) => release(e, false));
canvas.addEventListener("pointercancel", (e) => release(e, true));

// ---------- online ----------

const sameShot = (a: Shot, b: Shot) => a.x === b.x && a.vx === b.vx && a.vy === b.vy;

/**
 * Catches the court up with the host's latest match. The friend's new puck
 * slides as it would on one phone; anything else (a rematch, a reconnect, a
 * refused throw) redraws the court at once.
 */
async function settle() {
  const m = latest;
  const ch = channel;
  if (!ch || !m || busy()) return;
  const target = replay(m.first, m.shots);
  if (!target) return;
  wins = [...m.wins];
  const n = board.shots.length;
  const same = (b: Board) =>
    b.first === target.first && b.shots.every((s, i) => sameShot(s, target.shots[i]!));
  if (target.shots.length === n + 1 && same(board)) {
    if (!(await slideShot(target.shots[n]!)) || ch !== channel) return;
    return settle();
  }
  if (target.shots.length !== n || !same(board)) board = target;
  if (pending !== null) {
    if (target.shots.length <= pending) toast("Connection hiccup · throw that one again", me);
    pending = null;
  }
  if (!waiting()) {
    aim = null;
    ghost = false;
  }
  draw();
  const mine = !isOver(board) && board.turn === me;
  if (mine && !wasMine) yourTurn();
  wasMine = mine;
}

function yourTurn() {
  toast("Your turn", me);
  if ("vibrate" in navigator) navigator.vibrate([30, 60, 30]);
}

function toast(text: string, seat: Seat) {
  const el = $("sb-toast");
  el.textContent = text;
  el.style.setProperty("--c", `var(--p${seat + 1})`);
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("on"), 2200);
}

function setBanner(text: string | null, ok = false) {
  const el = $("sb-banner");
  el.hidden = !text;
  el.textContent = text ?? "";
  el.classList.toggle("ok", ok);
}

function onMessage(msg: ShuffleServerMessage) {
  if (msg.t === "state") {
    latest = msg.match;
    void settle();
  } else if (msg.seat !== me && !busy() && !isOver(board) && board.turn === msg.seat) {
    // The friend's pull, dimmed.
    aim = msg.aim;
    ghost = true;
    paint();
  }
}

function onChange() {
  const ch = channel;
  if (!ch) return;
  const [a, b] = ch.players;
  names = [a.name, b.name];
  banner?.update();
  if (!busy()) draw();
}

function openOnline(ch: Channel<ShuffleServerMessage, ShuffleClientMessage>) {
  channel = ch;
  me = ch.me;
  latest = null;
  pending = null;
  wasMine = false;
  wins = [0, 0];
  const [a, b] = ch.players;
  names = [a.name, b.name];
  banner?.stop();
  banner = new ConnectionBanner(ch, setBanner);
  // An empty court, waiting, until the host sends the game.
  startGame(newBoard());
  ch.listen({ message: onMessage, change: onChange });
}

$("sb-leave").addEventListener("click", () => (channel ? channel.leave() : goHome()));
$("sb-again").addEventListener("click", () => (channel ? channel.send({ t: "rematch" }) : rematch()));

new ResizeObserver(() => {
  if ($("sb-game").classList.contains("on")) resize();
}).observe($("sb-play"));

// For end-to-end tests.
(window as unknown as { __shuffleboard: unknown }).__shuffleboard = {
  state: () => ({
    shots: board.shots,
    first: board.first,
    turn: board.turn,
    thrown: board.thrown,
    scores: board.scores,
    rounds: board.rounds,
    winner: board.winner,
    busy: busy(),
    thinking,
    wins,
    seed,
    level: solo ? level : null,
    me: channel ? me : null,
    locked: locked(),
    rematch: latest?.rematch ?? null,
    ghost,
  }),
  /** Throws a shot as if pulled, for tests. */
  play: (shot: Shot) => void play(shot),
};

// ---------- shell hooks ----------

export function open(_rest: string, session: GameSession): void {
  if (session.mode === "online") {
    solo = false;
    if (!channel) openOnline(session.channel as Channel<ShuffleServerMessage, ShuffleClientMessage>);
    return;
  }
  solo = session.mode === "solo";
  if (session.mode === "solo") {
    names = [cleanName(session.names[0], DEFAULT_NAMES[0]), COMPUTER_NAME];
    level = session.difficulty;
  } else if (session.mode === "pass-and-play") {
    names = [cleanName(session.names[0], DEFAULT_NAMES[0]), cleanName(session.names[1], DEFAULT_NAMES[1])];
  }
  goHome();
}

export function close(): void {
  stopThinking();
  stopSlide();
  drag = null;
  aim = null;
  channel = null;
  latest = null;
  clearTimeout(toastTimer);
  $("sb-toast").classList.remove("on");
  banner?.stop();
  banner = null;
}
