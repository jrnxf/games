// Shuffleboard rules and physics with no DOM. Two players slide pucks, turn
// about, up a long court; four each make a round. After the eighth puck,
// only the player with the furthest puck scores: each of their pucks beyond
// the other player's furthest one earns its zone's points (3, 2 or 1). A
// puck past an edge falls off, and one short of the foul line is taken away.
// The first to 15 wins.
//
// A game is its first thrower plus the list of shots, so it saves and
// replays exactly. Like golf's physics, the step uses only + - * / and
// Math.sqrt on a fixed clock, so every phone and the party server get the
// same court from the same shots.

export type Seat = 0 | 1;

/** Court size in court units. Far end (the scoring end) at y = 0. */
export const COURT_W = 240;
export const COURT_H = 600;
export const PUCK_R = 11;
/** Where a puck starts its slide. */
export const START_Y = 570;
/** A puck that ends nearer the thrower than this is taken off the court. */
export const FOUL_Y = 420;
/** The lower edge of each scoring zone, far end first: 3, 2 and 1 points. */
export const ZONES = [40, 100, 170] as const;
export const PUCKS_EACH = 4;
export const TARGET = 15;

/** Linear friction, in court units per second squared. */
export const DECEL = 300;
/** The fastest and slowest shots, in court units per second. */
export const MAX_SPEED = 660;
export const MIN_SPEED = 100;
/** A shot may lean sideways at most this much per unit forward. */
export const MAX_LEAN = 0.6;
/** Bounce between pucks. */
const PUCK_E = 0.9;
const STOP_SPEED = 3;
const SUBSTEPS = 4;
const TICK_HZ = 120;
const H = 1 / (TICK_HZ * SUBSTEPS);
/** Safety cap so a shot always ends: 20 seconds. */
const MAX_TICKS = TICK_HZ * 20;

/** A throw: where along the start line the puck sets off, and its velocity in whole court units per second. */
export interface Shot {
  x: number;
  vx: number;
  vy: number;
}

export interface Puck {
  x: number;
  y: number;
  seat: Seat;
}

/** How a finished round scored, with the court as it stood. */
export interface RoundEnd {
  pucks: Puck[];
  scorer: Seat | null;
  points: number;
  /** Indexes into `pucks` of the pucks that scored. */
  counted: number[];
}

export interface Board {
  /** Who throws first in the first round. */
  first: Seat;
  shots: Shot[];
  /** Who throws first in this round. */
  roundFirst: Seat;
  /** Pucks thrown so far this round. */
  thrown: number;
  /** The pucks on the court this round. */
  pucks: Puck[];
  turn: Seat;
  scores: [number, number];
  /** Rounds finished. */
  rounds: number;
  /** The last finished round, shown until the next round's first puck. */
  last: RoundEnd | null;
  winner: Seat | null;
}

export interface SimResult {
  /** The pucks left on the court, the thrown one last if it stayed. */
  pucks: Puck[];
  /** Every puck's place after each tick, flattened x0, y0, x1, y1, ...; the thrown puck is the last one. Start included. */
  frames: number[][];
  /** The tick each puck left the court (off an edge, or short of the foul line once all stopped), or -1. */
  gone: number[];
  /** Ticks with a puck-on-puck hit, and the impact speed. */
  hits: { tick: number; v: number }[];
}

const other = (s: Seat) => (1 - s) as Seat;

/** The points a puck at height `y` earns: 3, 2, 1 or 0. */
export function zonePoints(y: number): number {
  for (let i = 0; i < ZONES.length; i++) if (y < ZONES[i]!) return 3 - i;
  return 0;
}

export function shotSpeed(s: Shot): number {
  return Math.sqrt(s.vx * s.vx + s.vy * s.vy);
}

/** True for a shot a player could really make: whole numbers, on the start line, forward and within the power range. */
export function isValidShot(raw: unknown): raw is Shot {
  if (typeof raw !== "object" || raw === null) return false;
  const { x, vx, vy } = raw as Record<string, unknown>;
  if (!Number.isInteger(x) || !Number.isInteger(vx) || !Number.isInteger(vy)) return false;
  const s = raw as Shot;
  if (s.x < PUCK_R || s.x > COURT_W - PUCK_R || s.vy >= 0) return false;
  if (Math.abs(s.vx) > -s.vy * MAX_LEAN) return false;
  const v = shotSpeed(s);
  return v >= MIN_SPEED && v <= MAX_SPEED + 1;
}

/**
 * Turns an aim (a start x, a direction and a power from 0 to 1) into a
 * whole-unit shot, bent into range: forward, not too far sideways, and not
 * too weak or strong.
 */
export function shotFromAim(x: number, dx: number, dy: number, power: number): Shot {
  const sx = Math.round(Math.max(PUCK_R, Math.min(COURT_W - PUCK_R, x)));
  // Lean no further than the limit, a hair inside it so rounding keeps the shot valid.
  const lean = MAX_LEAN * 0.98;
  let fx = dx;
  let fy = dy < 0 ? -dy : 0;
  if (fy <= 0) {
    fy = 1;
    fx = Math.sign(fx) * lean;
  } else if (Math.abs(fx) > fy * lean) {
    fx = Math.sign(fx) * fy * lean;
  }
  const len = Math.sqrt(fx * fx + fy * fy);
  const p = Math.max(MIN_SPEED + 1, Math.min(MAX_SPEED, Math.max(0, Math.min(1, power)) * MAX_SPEED));
  return { x: sx, vx: Math.round((fx / len) * p), vy: -Math.round((fy / len) * p) };
}

interface Body {
  x: number;
  y: number;
  vx: number;
  vy: number;
  seat: Seat;
  on: boolean;
}

const offCourt = (b: Body) => b.x < 0 || b.x > COURT_W || b.y < 0 || b.y > COURT_H;

/** Slides one puck for `seat` among the pucks already on the court until everything stops. */
export function simulate(pucks: readonly Puck[], shot: Shot, seat: Seat, trace = true): SimResult {
  const bodies: Body[] = pucks.map((p) => ({ x: p.x, y: p.y, vx: 0, vy: 0, seat: p.seat, on: true }));
  bodies.push({ x: shot.x, y: START_Y, vx: shot.vx, vy: shot.vy, seat, on: true });
  const n = bodies.length;
  const gone = Array<number>(n).fill(-1);
  const hits: { tick: number; v: number }[] = [];
  const snap = () => bodies.flatMap((b) => [b.x, b.y]);
  const frames: number[][] = trace ? [snap()] : [];
  const min = PUCK_R * 2;
  let tick = 0;
  let moving = true;
  while (moving && tick < MAX_TICKS) {
    tick += 1;
    for (let s = 0; s < SUBSTEPS; s++) {
      for (let i = 0; i < n; i++) {
        const b = bodies[i]!;
        if (!b.on || (b.vx === 0 && b.vy === 0)) continue;
        const speed = Math.sqrt(b.vx * b.vx + b.vy * b.vy);
        const next = speed - DECEL * H;
        if (next < STOP_SPEED) {
          b.vx = 0;
          b.vy = 0;
          continue;
        }
        b.vx *= next / speed;
        b.vy *= next / speed;
        b.x += b.vx * H;
        b.y += b.vy * H;
        if (offCourt(b)) {
          b.on = false;
          b.vx = 0;
          b.vy = 0;
          gone[i] = tick;
        }
      }
      for (let i = 0; i < n; i++) {
        const a = bodies[i]!;
        if (!a.on) continue;
        for (let j = i + 1; j < n; j++) {
          const b = bodies[j]!;
          if (!b.on) continue;
          let nx = a.x - b.x;
          let ny = a.y - b.y;
          const d2 = nx * nx + ny * ny;
          if (d2 >= min * min) continue;
          const d = Math.sqrt(d2);
          if (d === 0) {
            nx = 0;
            ny = 1;
          } else {
            nx /= d;
            ny /= d;
          }
          // Push them apart evenly, then trade the push along the line between them.
          const push = (min - d) / 2;
          a.x += nx * push;
          a.y += ny * push;
          b.x -= nx * push;
          b.y -= ny * push;
          const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
          if (rel >= 0) continue;
          const k = (-(1 + PUCK_E) * rel) / 2;
          a.vx += k * nx;
          a.vy += k * ny;
          b.vx -= k * nx;
          b.vy -= k * ny;
          const last = hits[hits.length - 1];
          if (last && last.tick === tick) last.v = Math.max(last.v, -rel);
          else hits.push({ tick, v: -rel });
        }
      }
    }
    if (trace) frames.push(snap());
    moving = bodies.some((b) => b.on && (b.vx !== 0 || b.vy !== 0));
  }
  // Once everything rests, a puck short of the foul line comes off.
  bodies.forEach((b, i) => {
    if (b.on && b.y > FOUL_Y) {
      b.on = false;
      gone[i] = tick;
    }
  });
  return {
    pucks: bodies.filter((b) => b.on).map((b) => ({ x: b.x, y: b.y, seat: b.seat })),
    frames,
    gone,
    hits,
  };
}

/**
 * How the court scores as it stands: the player with the furthest puck scores
 * the zone points of each of their pucks beyond the other player's furthest.
 * Two pucks exactly level at the front score nothing.
 */
export function scoreCourt(pucks: readonly Puck[]): Omit<RoundEnd, "pucks"> {
  const best = [Infinity, Infinity];
  for (const p of pucks) best[p.seat] = Math.min(best[p.seat]!, p.y);
  if (best[0] === best[1]) return { scorer: null, points: 0, counted: [] };
  const lead: Seat = best[0]! < best[1]! ? 0 : 1;
  const counted: number[] = [];
  let points = 0;
  pucks.forEach((p, i) => {
    if (p.seat !== lead || p.y >= best[other(lead)]!) return;
    const z = zonePoints(p.y);
    if (z > 0) {
      counted.push(i);
      points += z;
    }
  });
  return points > 0 ? { scorer: lead, points, counted } : { scorer: null, points: 0, counted: [] };
}

export function newBoard(first: Seat = 0): Board {
  return {
    first,
    shots: [],
    roundFirst: first,
    thrown: 0,
    pucks: [],
    turn: first,
    scores: [0, 0],
    rounds: 0,
    last: null,
    winner: null,
  };
}

export const isOver = (b: Board) => b.winner !== null;

/** Pucks each player still has to throw this round. */
export function pucksLeft(b: Board, seat: Seat): number {
  const mine = seat === b.roundFirst ? Math.ceil(b.thrown / 2) : Math.floor(b.thrown / 2);
  return PUCKS_EACH - mine;
}

/**
 * Throws the current player's puck. Returns the new board and the slide, or
 * null for a shot that isn't allowed. After the round's last puck the court
 * is scored and cleared: the player who scored throws first next round, and
 * when nobody scored, the other player does.
 */
export function throwPuck(b: Board, shot: Shot, trace = true): { board: Board; sim: SimResult } | null {
  if (isOver(b) || !isValidShot(shot)) return null;
  const sim = simulate(b.pucks, shot, b.turn, trace);
  const shots = [...b.shots, { x: shot.x, vx: shot.vx, vy: shot.vy }];
  const thrown = b.thrown + 1;
  if (thrown < PUCKS_EACH * 2) {
    const board: Board = {
      ...b,
      shots,
      thrown,
      pucks: sim.pucks,
      turn: other(b.turn),
      last: thrown === 1 ? null : b.last,
    };
    return { board, sim };
  }
  const end: RoundEnd = { pucks: sim.pucks, ...scoreCourt(sim.pucks) };
  const scores: [number, number] = [...b.scores];
  if (end.scorer !== null) scores[end.scorer] += end.points;
  const winner = scores[0] >= TARGET ? 0 : scores[1] >= TARGET ? 1 : null;
  const roundFirst = end.scorer ?? other(b.roundFirst);
  const board: Board = {
    first: b.first,
    shots,
    roundFirst,
    thrown: 0,
    pucks: [],
    turn: roundFirst,
    scores,
    rounds: b.rounds + 1,
    last: end,
    winner,
  };
  return { board, sim };
}

/** Rebuilds a game from its first thrower and shots. Returns null if any shot is not allowed. */
export function replay(first: Seat, shots: readonly Shot[]): Board | null {
  let b = newBoard(first);
  for (const s of shots) {
    const next = throwPuck(b, s, false);
    if (!next) return null;
    b = next.board;
  }
  return b;
}
