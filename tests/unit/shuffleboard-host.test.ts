import { describe, expect, it } from "vitest";
import { MAX_SPEED, type Shot } from "../../src/games/shuffleboard/core/board.ts";
import { shotTo } from "../../src/games/shuffleboard/core/ai.ts";
import {
  boardOf,
  carryShuffle,
  rematch,
  shuffleHost,
  startShuffle,
} from "../../src/games/shuffleboard/core/host.ts";
import { parseShuffleMessage, type ShuffleMatch } from "../../src/games/shuffleboard/core/protocol.ts";

const OFF: Shot = { x: 120, vx: 0, vy: -MAX_SPEED };
const GOOD = shotTo(120, 120, 20)!;

/** Throws through the host until the game ends: seat 0 lands in the 3 zone, seat 1 slides off. */
function playOut(first: 0 | 1 = 0): ShuffleMatch {
  let m = startShuffle(first);
  for (let b = boardOf(m)!; b.winner === null; b = boardOf(m)!) {
    m = shuffleHost.receive(m, b.turn, {
      t: "throw",
      shot: b.turn === 0 ? GOOD : OFF,
      at: m.shots.length,
    }).state!;
  }
  return m;
}

describe("throws", () => {
  it("starts with the player who opened the game", () => {
    expect(startShuffle(1)).toEqual({ first: 1, shots: [], wins: [0, 0], rematch: [false, false] });
    expect(boardOf(startShuffle(1))!.turn).toBe(1);
  });

  it("takes a throw on turn and tells both phones", () => {
    const m = startShuffle(0);
    const reply = shuffleHost.receive(m, 0, { t: "throw", shot: GOOD, at: 0 });
    expect(reply.state).toEqual({ ...m, shots: [GOOD] });
    expect(reply.all).toEqual({ t: "state", match: reply.state });
    expect(boardOf(reply.state!)!.pucks).toHaveLength(1);
  });

  it("refuses a throw out of turn or at a stale court, and resyncs only that phone", () => {
    const m = shuffleHost.receive(startShuffle(0), 0, { t: "throw", shot: GOOD, at: 0 }).state!;
    expect(shuffleHost.receive(m, 0, { t: "throw", shot: GOOD, at: 1 })).toEqual({
      me: { t: "state", match: m },
    });
    expect(shuffleHost.receive(m, 1, { t: "throw", shot: GOOD, at: 0 })).toEqual({
      me: { t: "state", match: m },
    });
  });

  it("counts a win, refuses throws after it, and carries the score", () => {
    const m = playOut();
    expect(boardOf(m)!.winner).toBe(0);
    expect(m.wins).toEqual([1, 0]);
    const at = m.shots.length;
    expect(shuffleHost.receive(m, 1, { t: "throw", shot: GOOD, at }).me).toEqual({ t: "state", match: m });
    expect(startShuffle(1, carryShuffle(m)).wins).toEqual([1, 0]);
    expect(startShuffle(1, { wins: [1, -2] }).wins).toEqual([0, 0]);
  });

  it("starts a rematch once both ask, with the other player first", () => {
    const m = playOut();
    expect(rematch(startShuffle(0), 0)).toBeNull();
    const one = rematch(m, 1)!;
    expect(one.rematch).toEqual([false, true]);
    expect(rematch(one, 1)).toBeNull();
    expect(rematch(one, 0)).toEqual({ first: 1, shots: [], wins: [1, 0], rematch: [false, false] });
  });

  it("relays live aim to the other phone only, on turn", () => {
    const m = startShuffle(0);
    expect(shuffleHost.receive(m, 0, { t: "aim", aim: GOOD })).toEqual({
      others: { t: "aim", seat: 0, aim: GOOD },
    });
    expect(shuffleHost.receive(m, 0, { t: "aim", aim: null })).toEqual({
      others: { t: "aim", seat: 0, aim: null },
    });
    expect(shuffleHost.receive(m, 1, { t: "aim", aim: GOOD })).toEqual({});
  });

  it("parses only allowed shots, and drops extra fields", () => {
    expect(parseShuffleMessage({ t: "throw", shot: { ...GOOD, extra: 1 }, at: 0 })).toEqual({
      t: "throw",
      shot: GOOD,
      at: 0,
    });
    expect(parseShuffleMessage({ t: "throw", shot: { x: 120, vx: 0, vy: 50 }, at: 0 })).toBeNull();
    expect(parseShuffleMessage({ t: "throw", shot: GOOD, at: 0.5 })).toBeNull();
    expect(parseShuffleMessage({ t: "aim", aim: null })).toEqual({ t: "aim", aim: null });
    expect(parseShuffleMessage({ t: "aim", aim: "x" })).toBeNull();
    expect(parseShuffleMessage({ t: "rematch" })).toEqual({ t: "rematch" });
    expect(parseShuffleMessage({ t: "nope" })).toBeNull();
  });
});
