// Tapahtumakoukut, joita liidi- ja yhteystietoreitit kutsuvat. Integraatiot (esim. ActiveCampaign)
// toteuttavat nämä. Koukut eivät saa kaataa pyyntöä: virheet kirjataan ja niellään.
// Kutsu c.executionCtx.waitUntil(...)-kääreen kanssa, jotta vastaus ei odota ulkoisia palveluja.

import { acContactSaved, acContactTags, acDealBuyers, acLeadCreated, acLeadStageChanged } from "./activecampaign";

export interface HookEnv {
  DB: D1Database;
  [key: string]: unknown;
}

// Viimeinen turvaverkko: yksikään integraatio ei saa heittää virhettä kutsujalle.
async function safe(fn: () => Promise<void>) {
  try {
    await fn();
  } catch (e) {
    console.error("Integraatiokoukku epäonnistui", e);
  }
}

export async function onContactSaved(env: HookEnv, contactId: number): Promise<void> {
  await safe(() => acContactSaved(env, contactId));
}

export async function onLeadCreated(env: HookEnv, leadId: number): Promise<void> {
  await safe(() => acLeadCreated(env, leadId));
}

export async function onLeadStageChanged(env: HookEnv, leadId: number, from: string, to: string): Promise<void> {
  await safe(() => acLeadStageChanged(env, leadId, from, to));
}

/** Toteutunut tai sovittu kauppa: ostajat ja kaupan tägit integraatioihin. */
export async function onDealBuyers(env: HookEnv, contactIds: number[], tags: string[]): Promise<void> {
  await safe(() => acDealBuyers(env, contactIds, tags));
}

/** Henkilölle tunnisteita integraatioihin (esim. hakuvahdin tilaus: crm-hakuvahti). */
export async function onContactTags(env: HookEnv, contactId: number, tags: string[]): Promise<void> {
  await safe(() => acContactTags(env, contactId, tags));
}
