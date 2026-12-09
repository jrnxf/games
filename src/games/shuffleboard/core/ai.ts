// The computer player, with no DOM. It tries a fan of shots through the real
// physics: slides that stop in each part of the scoring end, from three
// places on the start line, plus hard shots at each of the other player's
// pucks to knock them off. It keeps the shot that leaves the court scoring
// best for it, then its hand shakes by its level. All randomness comes from a
// seed stored with the game, so a throw is a pure function of the board, the
// level and the seed: a reload replays the same throw.

import { rng } from "../../connect-four/core/ai.ts";
import {
  COURT_W,
  DECEL,
  MAX_LEAN,
  MAX_SPEED,
  MIN_SPEED,
  PUCK_R,
  START_Y,
  isValidShot,
  scoreCourt,
  simulate,
  zonePoints,
  type Board,
  type Puck,
  type Seat,
  type Shot,
} from "./board.ts";

export type Level = "easy" | "medium" | "hard";

/** `share` is the part of the fan it looks at; `shake` how far off (court units a second) its hand may land. */
export const LEVELS: Record<Level, { share: number; shake: number }> = {
  easy: { share: 0.3, shake: 60 },
  medium: { share: 1, shake: 24 },
  hard: { share: 1, shake: 7 },
};

export const newSeed = () => Math.floor(Math.random() * 4294967296);

const STARTS = [60, 120, 180] as const;
const AIM_X = [35, 65, 95, 120, 145, 175, 205] as const;
const AIM_Y = [12, 28, 55, 80, 125, 200] as const;

export interface Thought {
  shot: Shot;
  /** Shots it slid in its head. */
  tried: number;
  ms: number;
}

/** A shot from (x, start line) that slides to rest at (tx, ty), or past it by `extra`. Null when no allowed shot does. */
export function shotTo(x: number, tx: number, ty: number, extra = 0): Shot | null {
  const dx = tx - x;
  const dy = ty - START_Y;
  const d = Math.sqrt(dx * dx + dy * dy);
  if (d === 0) return null;
  // Friction alone slows it: it stops after v^2 / (2 * DECEL).
  const v = Math.sqrt(2 * DECEL * (d + extra));
  const shot = { x, vx: Math.round((dx / d) * v), vy: Math.round((dy / d) * v) };
  return isValidShot(shot) ? shot : null;
}

/** How good the court is for `me`: the points it would score now, a little for each puck of theirs in a zone. */
export function value(pucks: readonly Puck[], me: Seat): number {
  const s = scoreCourt(pucks);
  let v = s.scorer === null ? 0 : s.scorer === me ? s.points : -s.points;
  for (const p of pucks) v += (p.seat === me ? 0.15 : -0.15) * zonePoints(p.y);
  return v;
}

/** Every shot the computer considers on `b`. */
export function candidates(b: Board): Shot[] {
  const out: Shot[] = [];
  for (const x of STARTS) {
    for (const tx of AIM_X)
      for (const ty of AIM_Y) {
        const s = shotTo(x, tx, ty);
        if (s) out.push(s);
      }
    for (const p of b.pucks) {
      if (p.seat === b.turn) continue;
      for (const extra of [80, 220]) {
        const s = shotTo(x, p.x, p.y, extra);
        if (s) out.push(s);
      }
    }
  }
  return out;
}

/** Bends a shaken shot back into range. */
function tidy(s: Shot): Shot {
  let vy = Math.min(-1, s.vy);
  const lean = Math.floor(-vy * MAX_LEAN * 0.98);
  let vx = Math.max(-lean, Math.min(lean, s.vx));
  const v = Math.sqrt(vx * vx + vy * vy);
  const want = Math.max(MIN_SPEED + 1, Math.min(MAX_SPEED, v));
  vx = Math.round((vx / v) * want);
  vy = Math.round((vy / v) * want);
  const x = Math.max(PUCK_R, Math.min(COURT_W - PUCK_R, s.x));
  return { x, vx, vy };
}

export function think(b: Board, level: Level, seed: number): Thought {
  const t0 = performance.now();
  const { share, shake } = LEVELS[level];
  const r = rng((seed + Math.imul(b.shots.length + 1, 0x9e3779b9)) >>> 0);
  const all = candidates(b);
  const pool = share >= 1 ? all : all.filter(() => r() < share);
  if (pool.length === 0) pool.push(all[0] ?? { x: 120, vx: 0, vy: -500 });
  let best = pool[0]!;
  let bestV = -Infinity;
  for (const s of pool) {
    const v = value(simulate(b.pucks, s, b.turn, false).pucks, b.turn);
    if (v > bestV) {
      bestV = v;
      best = s;
    }
  }
  // A shaky hand: about `shake` either way, more often small than large.
  const wobble = () => (r() + r() + r() - 1.5) * shake;
  const shot = tidy({ x: best.x, vx: Math.round(best.vx + wobble()), vy: Math.round(best.vy + wobble()) });
  return { shot, tried: pool.length, ms: performance.now() - t0 };
}
