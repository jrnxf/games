import { describe, expect, it } from "vitest";
import {
  COURT_W,
  FOUL_Y,
  MAX_SPEED,
  START_Y,
  isValidShot,
  newBoard,
  pucksLeft,
  replay,
  scoreCourt,
  shotFromAim,
  simulate,
  throwPuck,
  zonePoints,
  type Board,
  type Puck,
  type Shot,
} from "../../src/games/shuffleboard/core/board.ts";
import { shotTo } from "../../src/games/shuffleboard/core/ai.ts";

const straight = (vy: number, x = 120): Shot => ({ x, vx: 0, vy });

describe("physics", () => {
  it("slides the same way every time, to the exact unit", () => {
    // Pinned: a physics change must bump the party protocol, or online games split.
    const r = simulate([], { x: 100, vx: 37, vy: -540 }, 0);
    expect(r.pucks).toEqual([{ x: 133.33863457816975, y: 83.43614399427945, seat: 0 }]);
    expect(simulate([], { x: 100, vx: 37, vy: -540 }, 0, false).pucks).toEqual(r.pucks);
  });

  it("drops a puck that slides past the far edge", () => {
    const r = simulate([], straight(-MAX_SPEED), 0);
    expect(r.pucks).toEqual([]);
    expect(r.gone[0]).toBeGreaterThan(0);
  });

  it("takes away a puck that stops short of the foul line", () => {
    const r = simulate([], straight(-150), 0);
    expect(r.pucks).toEqual([]);
    expect(r.frames.at(-1)![1]).toBeGreaterThan(FOUL_Y);
  });

  it("knocks a puck on: the hit puck moves on and the thrower slows", () => {
    const target: Puck = { x: 120, y: 120, seat: 1 };
    const r = simulate([target], shotTo(120, 120, 120, 120)!, 0);
    expect(r.hits.length).toBeGreaterThan(0);
    const [hit, thrown] = [r.frames.at(-1)!.slice(0, 2), r.frames.at(-1)!.slice(2, 4)];
    expect(hit[1]!).toBeLessThan(120);
    expect(thrown[1]!).toBeGreaterThan(hit[1]!);
  });

  it("lands a shot aimed with shotTo near its target", () => {
    const [p] = simulate([], shotTo(60, 180, 70)!, 0).pucks;
    expect(Math.abs(p!.x - 180)).toBeLessThan(3);
    expect(Math.abs(p!.y - 70)).toBeLessThan(3);
  });
});

describe("shots", () => {
  it("accepts only whole, forward shots from the start line within range", () => {
    expect(isValidShot(straight(-400))).toBe(true);
    expect(isValidShot(straight(400))).toBe(false);
    expect(isValidShot({ x: 120, vx: 0.5, vy: -400 })).toBe(false);
    expect(isValidShot(straight(-50))).toBe(false);
    expect(isValidShot(straight(-MAX_SPEED - 5))).toBe(false);
    expect(isValidShot({ x: 120, vx: 300, vy: -300 })).toBe(false);
    expect(isValidShot(straight(-400, 3))).toBe(false);
    expect(isValidShot(straight(-400, COURT_W))).toBe(false);
  });

  it("bends any aim into an allowed shot", () => {
    for (const [dx, dy, p] of [
      [0, -1, 0],
      [5, -1, 1],
      [-5, -1, 0.5],
      [1, 2, 0.7],
      [0, 0, 1],
    ] as const) {
      expect(isValidShot(shotFromAim(-20 + dx * 50, dx, dy, p)), `${dx},${dy},${p}`).toBe(true);
    }
  });
});

describe("scoring", () => {
  it("gives the zones 3, 2, 1 and 0 from the far end", () => {
    expect([10, 50, 150, 200].map(zonePoints)).toEqual([3, 2, 1, 0]);
  });

  it("scores only the leader's pucks beyond the other player's best", () => {
    const pucks: Puck[] = [
      { x: 100, y: 20, seat: 0 }, // 3, beyond blue's best
      { x: 140, y: 60, seat: 1 }, // blue's best
      { x: 80, y: 50, seat: 0 }, // 2, beyond blue's best
      { x: 60, y: 90, seat: 0 }, // 2, but behind blue's best: no score
    ];
    expect(scoreCourt(pucks)).toEqual({ scorer: 0, points: 5, counted: [0, 2] });
  });

  it("scores nothing for an empty court or a lead outside the zones", () => {
    expect(scoreCourt([]).scorer).toBeNull();
    expect(scoreCourt([{ x: 100, y: 300, seat: 1 }])).toEqual({ scorer: null, points: 0, counted: [] });
  });
});

/** A board after `n` shots that all fall off. */
function wasted(first: 0 | 1, n: number): Board {
  let b = newBoard(first);
  for (let i = 0; i < n; i++) b = throwPuck(b, straight(-MAX_SPEED))!.board;
  return b;
}

describe("rounds", () => {
  it("alternates throws, four pucks each, starting with the first thrower", () => {
    const b = wasted(1, 3);
    expect(b.turn).toBe(0);
    expect(pucksLeft(b, 1)).toBe(2);
    expect(pucksLeft(b, 0)).toBe(3);
  });

  it("after eight pucks with no score, the other player starts the next round", () => {
    const b = wasted(0, 8);
    expect(b.rounds).toBe(1);
    expect(b.last).toEqual({ pucks: [], scorer: null, points: 0, counted: [] });
    expect(b.turn).toBe(1);
    expect(b.thrown).toBe(0);
  });

  it("the scorer of a round throws first in the next, and the round's court shows until then", () => {
    let b = wasted(0, 7);
    // Blue's last puck stops in the 3 zone.
    b = throwPuck(b, shotTo(120, 120, 20)!)!.board;
    expect(b.scores).toEqual([0, 3]);
    expect(b.turn).toBe(1);
    expect(b.last!.pucks).toHaveLength(1);
    b = throwPuck(b, straight(-MAX_SPEED))!.board;
    expect(b.last).toBeNull();
  });

  it("ends at 15, refuses throws after, and replays to the same board", () => {
    let b = newBoard(0);
    const good = shotTo(120, 120, 20)!;
    while (b.winner === null) b = throwPuck(b, b.turn === 0 ? good : straight(-MAX_SPEED))!.board;
    expect(b.winner).toBe(0);
    expect(b.scores[0]).toBeGreaterThanOrEqual(15);
    expect(throwPuck(b, good)).toBeNull();
    expect(replay(0, b.shots)).toEqual(b);
  });

  it("refuses to replay a bad shot", () => {
    expect(replay(0, [straight(-400), { x: 120, vx: 0, vy: 10 }])).toBeNull();
  });

  it("starts the thrown puck on the start line", () => {
    const r = simulate([], straight(-400, 77), 1);
    expect(r.frames[0]).toEqual([77, START_Y]);
  });
});
