// Ideapankki: yhteiset tyypit ja vakiot (worker/ideas.ts + src/views/ideas).

export const IDEA_STATUSES = ["uusi", "harkinnassa", "tehdaan", "tehty", "hylatty"] as const;
export type IdeaStatus = (typeof IDEA_STATUSES)[number];
export const IDEA_STATUS_LABELS: Record<IdeaStatus, string> = {
  uusi: "Uusi idea",
  harkinnassa: "Harkinnassa",
  tehdaan: "Tehdään",
  tehty: "Toteutettu",
  hylatty: "Ei nyt",
};
/** Tilat, jotka piilotetaan taululta oletuksena ("Näytä myös toteutetut ja hylätyt"). */
export const IDEA_CLOSED: IdeaStatus[] = ["tehty", "hylatty"];

export const IDEA_COLORS = ["keltainen", "vihrea", "sininen", "pinkki", "oranssi", "violetti"] as const;
export type IdeaColor = (typeof IDEA_COLORS)[number];
export const IDEA_COLOR_LABELS: Record<IdeaColor, string> = {
  keltainen: "Keltainen", vihrea: "Vihreä", sininen: "Sininen", pinkki: "Pinkki", oranssi: "Oranssi", violetti: "Violetti",
};

/** Lapun koko taululla (px, taulun koordinaateissa). */
export const NOTE_W = 180;
export const NOTE_H = 132;
export const GROUP_HEAD = 44;
export const GROUP_MIN_W = 240;
export const GROUP_MIN_H = 200;

export interface IdeaGroup {
  id: number;
  title: string;
  color: IdeaColor;
  x: number;
  y: number;
  w: number;
  h: number;
  created_by: number | null;
  created_at: string;
  updated_at: string;
}

export interface Idea {
  id: number;
  title: string;
  body: string | null;
  color: IdeaColor;
  status: IdeaStatus;
  x: number;
  y: number;
  group_id: number | null;
  issue_id: number | null;
  link_url: string | null;
  created_by: number | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
  votes: number;
  voters: number[];
  comment_count: number;
}

export interface IdeaComment {
  id: number;
  idea_id: number;
  user_id: number;
  body: string;
  created_at: string;
}

export interface IdeaBoard {
  groups: IdeaGroup[];
  ideas: Idea[];
}

/** Alue, jonka sisällä lapun keskipiste on (päällimmäinen eli viimeisin voittaa). */
export function groupAt(groups: Pick<IdeaGroup, "id" | "x" | "y" | "w" | "h">[], x: number, y: number): number | null {
  const cx = x + NOTE_W / 2;
  const cy = y + NOTE_H / 2;
  for (let i = groups.length - 1; i >= 0; i--) {
    const g = groups[i];
    if (cx >= g.x && cx <= g.x + g.w && cy >= g.y + GROUP_HEAD / 2 && cy <= g.y + g.h) return g.id;
  }
  return null;
}

/** Vapaa paikka uudelle lapulle alueen sisällä (ruudukko), tai alueiden ulkopuolelta. */
export function freeSpot(
  groups: Pick<IdeaGroup, "id" | "x" | "y" | "w" | "h">[],
  ideas: Pick<Idea, "x" | "y">[],
  groupId: number | null,
): { x: number; y: number } {
  const gap = 16;
  const taken = (x: number, y: number) => ideas.some((i) => Math.abs(i.x - x) < NOTE_W - 20 && Math.abs(i.y - y) < NOTE_H - 20);
  const g = groupId != null ? groups.find((gr) => gr.id === groupId) : undefined;
  if (g) {
    const cols = Math.max(1, Math.floor((g.w - gap) / (NOTE_W + gap)));
    const rows = Math.max(1, Math.floor((g.h - GROUP_HEAD - gap) / (NOTE_H + gap)));
    for (let r = 0; r < rows; r++)
      for (let c = 0; c < cols; c++) {
        const x = g.x + gap + c * (NOTE_W + gap);
        const y = g.y + GROUP_HEAD + gap / 2 + r * (NOTE_H + gap);
        if (!taken(x, y)) return { x, y };
      }
    // Alue on täynnä: limittäin sen sisälle
    const n = ideas.filter((i) => i.x >= g.x && i.x <= g.x + g.w && i.y >= g.y && i.y <= g.y + g.h).length;
    return { x: g.x + gap + (n % 6) * 14, y: g.y + GROUP_HEAD + (n % 6) * 14 };
  }
  // Ilman aluetta: alueiden alapuolelle riviin
  const bottom = Math.max(0, ...groups.map((gr) => gr.y + gr.h)) + 40;
  for (let r = 0; r < 50; r++)
    for (let c = 0; c < 7; c++) {
      const x = 40 + c * (NOTE_W + gap);
      const y = bottom + r * (NOTE_H + gap);
      if (!taken(x, y) && groupAt(groups, x, y) == null) return { x, y };
    }
  return { x: 40, y: bottom };
}
