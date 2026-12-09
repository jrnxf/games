// Shuffleboard's server side, run by the party server. It holds the first
// thrower and the shots, and checks every throw with the rules: a throw must
// be on turn, aimed at the latest court (`at`) and an allowed shot, or it is
// refused and the phone gets the true state back. The server slides the puck
// with the same physics as the phones, so both see the same court.
// Plain data and pure functions, unit-tested.

import type { GameHost, HostReply } from "../../../party/host.ts";
import { isOver, replay, throwPuck, type Board, type Seat, type Shot } from "./board.ts";
import {
  parseShuffleMessage,
  type ShuffleClientMessage,
  type ShuffleMatch,
  type ShuffleServerMessage,
} from "./protocol.ts";

type Reply = HostReply<ShuffleMatch, ShuffleServerMessage>;

/** The court a match replays to. Null only for a corrupt match, which the host never stores. */
export const boardOf = (m: ShuffleMatch): Board | null => replay(m.first, m.shots);

/** What the party keeps when it closes Shuffleboard: the running score. */
export const carryShuffle = (m: ShuffleMatch): { wins: [number, number] } => ({ wins: [...m.wins] });

const isCount = (n: unknown): n is number => Number.isSafeInteger(n) && (n as number) >= 0;

/**
 * A fresh match when `by` opens Shuffleboard: they throw first. The score
 * carries over from the last time this party played it, and starts at 0-0
 * when that is missing or corrupt.
 */
export function startShuffle(by: Seat, carried: unknown = null): ShuffleMatch {
  const kept = (carried as { wins?: unknown } | null | undefined)?.wins;
  const wins: [number, number] =
    Array.isArray(kept) && kept.length === 2 && kept.every(isCount)
      ? [kept[0] as number, kept[1] as number]
      : [0, 0];
  return { first: by, shots: [], wins, rematch: [false, false] };
}

/** Throws `seat`'s puck if it is their turn and the phone saw the latest court. */
export function throwShot(m: ShuffleMatch, seat: Seat, shot: Shot, at: number): ShuffleMatch | null {
  const board = boardOf(m);
  if (!board || board.turn !== seat || m.shots.length !== at) return null;
  const next = throwPuck(board, shot, false);
  if (!next) return null;
  const wins: [number, number] = [...m.wins];
  if (next.board.winner !== null) wins[next.board.winner] += 1;
  return { ...m, shots: next.board.shots, wins };
}

/** A player asks for a rematch; a new game starts when both have, with the other player first. */
export function rematch(m: ShuffleMatch, seat: Seat): ShuffleMatch | null {
  const board = boardOf(m);
  if (!board || !isOver(board) || m.rematch[seat]) return null;
  const flags: [boolean, boolean] = [...m.rematch];
  flags[seat] = true;
  if (!flags[0] || !flags[1]) return { ...m, rematch: flags };
  return { first: (1 - m.first) as Seat, shots: [], wins: m.wins, rematch: [false, false] };
}

function receive(m: ShuffleMatch, seat: Seat, msg: ShuffleClientMessage): Reply {
  switch (msg.t) {
    case "aim": {
      // Live aim is cosmetic: relay it to the other phone, never store it.
      const board = boardOf(m);
      if (!board || isOver(board) || board.turn !== seat) return {};
      return { others: { t: "aim", seat, aim: msg.aim } };
    }
    case "throw": {
      const next = throwShot(m, seat, msg.shot, msg.at);
      // A refused throw means this phone is out of date: send it the truth.
      if (!next) return { me: { t: "state", match: m } };
      return { state: next, all: { t: "state", match: next } };
    }
    case "rematch": {
      const next = rematch(m, seat);
      return next ? { state: next, all: { t: "state", match: next } } : {};
    }
  }
}

export const shuffleHost: GameHost<ShuffleMatch, ShuffleClientMessage, ShuffleServerMessage> = {
  start: startShuffle,
  parse: parseShuffleMessage,
  receive,
  sync: (match) => ({ t: "state", match }),
  carry: carryShuffle,
};
