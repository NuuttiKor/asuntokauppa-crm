// Taustahaku (käynnistyy kirjautuneen käyttäjän pyynnöstä enintään 3 tunnin välein, ks. maybeBackgroundSync): hakee mainosalustojen ja ActiveCampaignin luvut,
// liittää uutiskirjetapahtumat myöhemmin lisättyihin henkilöihin ja päivittää kohteiden kanavaluvut.
import { ensureMigrated } from "../migrate";
import { linkOrphanEmailEvents } from "./email";
import { runPlatformSync, type PlatformEnv } from "./platforms";
import { remapCampaigns, rollupChannels, setState } from "./store";

export async function runScheduled(env: PlatformEnv) {
  try {
    await ensureMigrated(env.DB);
    await runPlatformSync(env);
    await linkOrphanEmailEvents(env.DB);
    // Uudet kohteet voivat osua jo olemassa oleviin kampanjoihin (myös skriptien tuomiin).
    await remapCampaigns(env.DB);
    await rollupChannels(env.DB);
    await setState(env.DB, "md.cron", "ok");
  } catch (e) {
    console.error("Ajastettu markkinointidatan haku epäonnistui", e);
    await setState(env.DB, "md.cron.error", (e instanceof Error ? e.message : String(e)).slice(0, 500));
  }
}

const BG_INTERVAL_MS = 3 * 60 * 60 * 1000;

/**
 * Cron-triggeri kaatoi Cloudflaren automaattisen julkaisun, joten haku käynnistetään taustalla
 * kirjautuneen käyttäjän pyynnön yhteydessä. Vuoro varataan yhdellä ehdollisella kirjoituksella,
 * joten rinnakkaiset pyynnöt eivät käynnistä hakua kahdesti.
 */
export async function maybeBackgroundSync(env: PlatformEnv, ctx: { waitUntil(p: Promise<unknown>): void }) {
  try {
    const now = new Date();
    const cutoff = new Date(now.getTime() - BG_INTERVAL_MS).toISOString();
    const res = await env.DB.prepare(
      `INSERT INTO integration_state (key, value, updated_at) VALUES ('md.bg', 'running', ?1)
       ON CONFLICT(key) DO UPDATE SET value = 'running', updated_at = ?1 WHERE integration_state.updated_at < ?2`,
    ).bind(now.toISOString(), cutoff).run();
    if (!res.meta?.changes) return;
    ctx.waitUntil(runScheduled(env));
  } catch (e) {
    console.error("Taustahaun varaus epäonnistui", e);
  }
}
