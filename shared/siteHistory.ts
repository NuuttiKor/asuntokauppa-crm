// Kohteen julkaisu- ja tilahistoria WordPress-sivustolta.
//
// Lähteet (lisäosa 4.48.0 lähettää ne CRM:ään, POST /api/ingest/properties/history):
//   first_seen       lisäosan oma muistiinpano siitä, milloin kohde ilmestyi sivuston kohdelistaan
//   source_created   Linearin (Nerio) ilmoituksen luontiaika tai taulukon Lisätty-sarake
//   product_created  verkkokaupan varaustuotteen luontiaika (varauslisäosa luo tuotteen, kun kohde tulee sivuille)
//   reserved_paid    varausmaksun maksupäivä verkkokaupasta -> kohde varattu
//   status           tilan muutos sivustolla (lisäosa 4.48.0 kirjaa tästä eteenpäin)
//   appeared/removed kohde tuli sivuille / poistui sivuilta (4.48.0 alkaen)
//
// precise = 0 tarkoittaa joukkokirjausta: sama aika usealla kohteella (esim. seurannan aloitus tai
// tuonti), jolloin aika kertoo vain, että kohde oli sivuilla viimeistään silloin.

import type { PropertyStatus } from "./constants";

export type SiteEventKind = "first_seen" | "source_created" | "product_created" | "reserved_paid" | "status" | "appeared" | "removed";

export interface SiteEvent {
  kind: SiteEventKind;
  at: string;
  status_from: PropertyStatus | null;
  status_to: PropertyStatus | null;
  precise: number;
  ref: string | null;
}

export const SITE_EVENT_LABELS: Record<SiteEventKind, string> = {
  first_seen: "Ilmestyi sivuston kohdelistaan",
  source_created: "Ilmoitus luotu Linearissa tai taulukossa",
  product_created: "Varaustuote luotu verkkokauppaan",
  reserved_paid: "Varausmaksu maksettu",
  status: "Tila muuttui sivustolla",
  appeared: "Tuli sivuille",
  removed: "Poistui sivuilta",
};

/** Päivät, joista myyntiin tulo voidaan päätellä. */
const LISTING_KINDS: SiteEventKind[] = ["first_seen", "source_created", "product_created", "appeared"];

export interface ListedEstimate {
  on: string;          // YYYY-MM-DD
  at: string;          // ISO
  exact: boolean;      // false = "viimeistään"
  kind: SiteEventKind;
}

/**
 * Paras arvio siitä, milloin kohde tuli sivuille: aikaisin kaikista lähteistä.
 * Joukkokirjaus on yläraja (viimeistään), joten aikaisin päivä on silloinkin paras arvio.
 * Uudelleenjulkaisu (appeared poistumisen jälkeen) ei siirrä myyntiin tuloa.
 */
export function listedEstimate(events: SiteEvent[]): ListedEstimate | null {
  let best: SiteEvent | null = null;
  for (const e of events) {
    if (!LISTING_KINDS.includes(e.kind) || !(e.at >= "2001")) continue;
    if (!best || e.at < best.at || (e.at === best.at && e.precise > best.precise)) best = e;
  }
  if (!best) return null;
  return { on: fiDate(best.at), at: best.at, exact: !!best.precise, kind: best.kind };
}

/** Tilamuutokset sivustolta myyntiajan laskentaan (varattu / myyty / markkinoinnissa). */
export function statusChanges(events: SiteEvent[]): { at: string; to: PropertyStatus }[] {
  const out: { at: string; to: PropertyStatus }[] = [];
  for (const e of events) {
    if (e.kind === "status" && e.status_to) out.push({ at: e.at, to: e.status_to });
    else if (e.kind === "reserved_paid") out.push({ at: e.at, to: "varattu" });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Suomen aikaan päiväksi (YYYY-MM-DD). */
export function fiDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso.slice(0, 10);
  return new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Helsinki" }).format(d);
}

/** Lause kohteen sivulle, esim. "Linearin luontiajasta 19.11.2026". */
export function estimateText(e: ListedEstimate): string {
  const src: Record<string, string> = {
    first_seen: "sivuston kohdelistaan ilmestymisestä",
    source_created: "Linearin tai taulukon luontiajasta",
    product_created: "varaustuotteen luonnista",
    appeared: "sivuille tulosta",
  };
  return e.exact ? src[e.kind] ?? "sivuston historiasta" : "sivuston historiasta, kohde oli sivuilla viimeistään tällöin";
}
