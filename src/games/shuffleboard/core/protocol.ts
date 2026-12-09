// Shuffleboard's messages on its party channel, plus the check the server
// runs on them. The party protocol (src/party/protocol.ts) carries them and
// holds the version that must be bumped when they, the rules or the physics
// change.

import { isValidShot, type Seat, type Shot } from "./board.ts";

/** The online game: everything both phones see. The court is `first` plus `shots`, replayed. */
export interface ShuffleMatch {
  /** Who throws first in the first round. */
  first: Seat;
  shots: Shot[];
  /** Games won by each seat since the party first opened Shuffleboard. */
  wins: [number, number];
  /** Who asked for a rematch after this game. */
  rematch: [boolean, boolean];
}

export type ShuffleClientMessage =
  /** The shot this phone is lining up, shown dimmed on the other phone, or null when the finger lifts. */
  | { t: "aim"; aim: Shot | null }
  /** Throws `shot`, aimed at a court with `at` shots on it. */
  | { t: "throw"; shot: Shot; at: number }
  | { t: "rematch" };

export type ShuffleServerMessage =
  { t: "state"; match: ShuffleMatch } | { t: "aim"; seat: Seat; aim: Shot | null };

const pick = (s: Shot): Shot => ({ x: s.x, vx: s.vx, vy: s.vy });

/** Parses a message body from a phone. Returns null for anything malformed. */
export function parseShuffleMessage(raw: unknown): ShuffleClientMessage | null {
  if (typeof raw !== "object" || raw === null) return null;
  const m = raw as Record<string, unknown>;
  switch (m.t) {
    case "aim":
      if (m.aim === null) return { t: "aim", aim: null };
      return isValidShot(m.aim) ? { t: "aim", aim: pick(m.aim) } : null;
    case "throw":
      if (!isValidShot(m.shot) || !Number.isInteger(m.at)) return null;
      return { t: "throw", shot: pick(m.shot), at: m.at as number };
    case "rematch":
      return { t: "rematch" };
    default:
      return null;
  }
}
