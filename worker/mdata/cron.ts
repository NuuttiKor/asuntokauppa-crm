// Ajastettu ajo (Cloudflaren cron, ks. wrangler.jsonc): hakee mainosalustojen ja ActiveCampaignin luvut,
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
