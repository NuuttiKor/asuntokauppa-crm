// Tapahtumakoukut, joita liidi- ja yhteystietoreitit kutsuvat. Integraatiot (esim. ActiveCampaign)
// toteuttavat nämä. Koukut eivät saa kaataa pyyntöä: virheet kirjataan ja niellään.
// Kutsu c.executionCtx.waitUntil(...)-kääreen kanssa, jotta vastaus ei odota ulkoisia palveluja.

export interface HookEnv {
  DB: D1Database;
  [key: string]: unknown;
}

export async function onContactSaved(_env: HookEnv, _contactId: number): Promise<void> {}
export async function onLeadCreated(_env: HookEnv, _leadId: number): Promise<void> {}
export async function onLeadStageChanged(_env: HookEnv, _leadId: number, _from: string, _to: string): Promise<void> {}
