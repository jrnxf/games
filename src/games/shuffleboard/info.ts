import type { GameInfo } from "../../shell/games.ts";

export default {
  id: "shuffleboard",
  title: "Shuffleboard",
  modes: { solo: "computer", "pass-and-play": true, online: true },
  themeColor: "#1b1712",
  tile: ["#c98a4b", "#7a4b22"],
  art: `<rect x="36" y="4" width="28" height="62" rx="3" fill="#ecd2a0"/>
    <rect x="36" y="4" width="28" height="9" fill="#f6b84f"/>
    <rect x="36" y="13" width="28" height="9" fill="#f1c77c"/>
    <path d="M36 22h28M36 48h28" stroke="#8a5a2b" stroke-width="1.5" stroke-dasharray="3 2"/>
    <circle cx="45" cy="10" r="5" fill="#ff6b57" stroke="#b84a3c" stroke-width="2"/>
    <circle cx="56" cy="18" r="5" fill="#45b6ff" stroke="#2c7fb6" stroke-width="2"/>
    <circle cx="50" cy="58" r="5" fill="#ff6b57" stroke="#b84a3c" stroke-width="2"/>`,
  load: () => import("./client/main.ts"),
} satisfies GameInfo;
