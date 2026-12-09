import { describe, expect, it } from "vitest";
import { think, value, type Level } from "../../src/games/shuffleboard/core/ai.ts";
import {
  isValidShot,
  newBoard,
  throwPuck,
  type Board,
  type Seat,
} from "../../src/games/shuffleboard/core/board.ts";

/** Plays a whole game, `a` for seat 0 and `b` for seat 1. */
function game(a: Level, b: Level, seed: number): Board {
  let board = newBoard((seed % 2) as Seat);
  while (board.winner === null && board.shots.length < 400) {
    const t = think(board, board.turn === 0 ? a : b, seed);
    expect(isValidShot(t.shot)).toBe(true);
    board = throwPuck(board, t.shot, false)!.board;
  }
  return board;
}

describe("the computer", () => {
  it("throws the same shot from the same court and seed", () => {
    const b = newBoard(1);
    expect(think(b, "medium", 7).shot).toEqual(think(b, "medium", 7).shot);
  });

  it("puts its first puck of a hard game in a scoring zone", () => {
    const b = newBoard(0);
    const after = throwPuck(b, think(b, "hard", 3).shot)!.board;
    expect(after.pucks).toHaveLength(1);
    expect(value(after.pucks, 0)).toBeGreaterThan(0);
  });

  it("knocks a scoring puck of the other player off", () => {
    let b = newBoard(0);
    b = throwPuck(b, { x: 120, vx: 0, vy: -574 })!.board;
    expect(value(b.pucks, 1)).toBeLessThan(0);
    const after = throwPuck(b, think(b, "hard", 5).shot)!.board;
    expect(value(after.pucks, 1)).toBeGreaterThan(0);
  });

  it("finishes games, and hard beats easy", () => {
    let hard = 0;
    for (let seed = 1; seed <= 6; seed++) {
      const end = game("hard", "easy", seed);
      expect(end.winner).not.toBeNull();
      if (end.winner === 0) hard++;
    }
    expect(hard).toBeGreaterThanOrEqual(5);
  });
});
