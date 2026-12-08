// Integraatiot-sivun markkinointikortit: Meta, Google Ads, ChatGPT Ads, Google Analytics 4 + Search Console
// ja uutiskirjeiden avaukset. Näyttää, mikä toimii ja mikä puuttuu, ja antaa valmiit skriptit kopioitavaksi.
import "./mdata.css";
import { useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { fmtRelative } from "../../components/ui";
import { CRM_URL, Card, Copy, Metric, VARS_STEP, type Tone } from "../integrations/Status";
import { APPS_SCRIPT_MANIFEST, googleAdsScript, googleAppsScript } from "../../../shared/marketingScripts";



interface Run { last_sync: string | null; result: Record<string, unknown> | null; last_error: { at: string; message: string | null } | null }
interface MdStatus {
  meta: Run & { configured: boolean; token_set: boolean; account_set: boolean; campaigns?: number; mapped?: number };
  google_ads: Run & { campaigns?: number; mapped?: number };
  chatgpt_ads: Run & { configured: boolean; campaigns?: number; mapped?: number };
  ga: Run;
  gsc: Run;
  ac_stats: Run & { configured: boolean };
  ac_events: { opens_7d: number; clicks_7d: number; last_at: string | null };
  script_key_set: boolean;
  cron_last: string | null;
}

const toneOf = (r: Run, configured: boolean): Tone => (r.last_error ? "warn" : r.last_sync ? "ok" : configured ? "warn" : "off");
const pillOf = (r: Run, configured: boolean) => (r.last_error ? "Virhe" : !r.last_sync && configured ? "Odottaa ensimmäistä hakua" : undefined);
const when = (r: Run) => (r.last_sync ? fmtRelative(r.last_sync) : "Ei vielä");

function ErrorBox({ r }: { r: Run }) {
  if (!r.last_error) return null;
  return (
    <div className="integ-errorbox">
      <b>Virhe {fmtRelative(r.last_error.at)}</b>
      <span>{r.last_error.message}</span>
    </div>
  );
}

function ScriptBlock({ title, text, note }: { title: string; text: string; note?: string }) {
  return (
    <div className="md-script">
      <div className="md-script-top"><b>{title}</b><Copy text={text} />{note && <span className="md-muted">{note}</span>}</div>
      <pre>{text.split("\n").slice(0, 8).join("\n")}{"\n…"}</pre>
    </div>
  );
}

const campaigns = (r: { campaigns?: number; mapped?: number }) =>
  r.campaigns ? `${r.campaigns} (kohteeseen kytketty ${r.mapped ?? 0})` : "–";

export function MarketingIntegrations() {
  const { me, toast } = useStore();
  const [s, setS] = useState<MdStatus | null>(null);
  const [key, setKey] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const load = () => api.get<MdStatus>("/mdata/status").then(setS, () => setS(null));
  useEffect(() => {
    load();
    if (me?.is_admin) api.get<{ key: string }>("/mdata/script-key").then((r) => setKey(r.key), () => setKey(null));
  }, [me?.is_admin]);

  const syncNow = async () => {
    setBusy(true);
    try {
      await api.post("/mdata/sync", {});
      toast("Haku tehty");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
      load();
    }
  };
  const rotate = async () => {
    if (!window.confirm("Vaihdetaanko avain? Vanhat skriptit lakkaavat toimimasta, kunnes liität niihin uuden version.")) return;
    const r = await api.post<{ key: string }>("/mdata/script-key/rotate", {});
    setKey(r.key);
    toast("Uusi avain luotu. Kopioi skriptit uudelleen.");
  };

  if (!s) return null;
  const ads = key ? googleAdsScript(CRM_URL, key) : null;
  const gas = key ? googleAppsScript(CRM_URL, key) : null;
  const adminOnly = <span className="md-muted">Skriptin näkee ylläpitäjä, koska siinä on CRM:n avain.</span>;
  const webTone: Tone = s.ga.last_error || s.gsc.last_error ? "warn" : s.ga.last_sync || s.gsc.last_sync ? "ok" : "off";
  const acTone: Tone = s.ac_events.last_at ? "ok" : s.ac_stats.configured ? "warn" : "off";

  return (
    <>
      <div className="md-toolbar">
        <h3 className="integ-section" style={{ margin: 0 }}>Markkinointidata</h3>
        <span className="spacer" />
        <span className="md-muted">Haku taustalla 3 tunnin välein CRM:n ollessa käytössä{s.cron_last ? `, viimeksi ${fmtRelative(s.cron_last)}` : ""}</span>
        <button className="btn btn-small" onClick={syncNow} disabled={busy}>{busy ? "Haetaan…" : "Hae luvut nyt"}</button>
      </div>
      <p className="integ-lead small">
        Luvut näkyvät sivulla <Link to="/markkinointi/mainonta">Markkinointi → Mainonta ja haku</Link>, kohteen sivulla ja raporteissa.
        Liidin ja henkilön kortilla näkyy, mistä mainoksesta tai hausta hän tuli ja mitä kohteita hän on katsonut.
      </p>

      <div className="integ-grid">
        <Card name="Meta (Facebook ja Instagram)" logo="M" tone={toneOf(s.meta, s.meta.configured)} pill={pillOf(s.meta, s.meta.configured)}
          stepsOpen={!s.meta.configured}
          steps={[
            <>Avaa <b>business.facebook.com → Asetukset</b> (Business settings). Valitse <b>Tilit → Sovellukset</b>. Jos listassa ei ole sovellusta, avaa <b>developers.facebook.com/apps → Luo sovellus</b>, valitse käyttötavaksi <i>Muu</i> ja tyypiksi <i>Yritys</i>, nimeksi <i>Asuntokauppa CRM</i> ja liitä se yritystiliisi. Sovellusta ei tarvitse julkaista.</>,
            <>Business-asetuksissa <b>Käyttäjät → Järjestelmäkäyttäjät → Lisää</b>. Nimi <i>CRM</i>, rooli <i>Työntekijä</i>.</>,
            <>Valitse uusi järjestelmäkäyttäjä ja <b>Määritä resursseja</b> (Assign assets): <b>Mainostilit</b> → valitse mainostilisi → oikeus <i>Näytä tulokset</i> riittää.</>,
            <>Paina <b>Luo uusi tunnus</b> (Generate new token). Valitse sovellus, vanhenemiseksi <b>Ei koskaan</b> ja oikeudeksi <code>ads_read</code>. Kopioi tunnus talteen heti: Meta näyttää sen vain kerran.</>,
            <>{VARS_STEP} Lisää <code>META_ACCESS_TOKEN</code> (tyyppi <b>Secret</b>) = tunnus ja <code>META_AD_ACCOUNT_ID</code> (tyyppi <b>Text</b>) = mainostilin numero. Numero näkyy Ads Managerin osoiterivillä kohdassa <code>act=</code>. Paina <b>Deploy</b>.</>,
            <>Paina tällä sivulla <b>Hae luvut nyt</b>. Kortin pitäisi muuttua vihreäksi ja näyttää kampanjoiden määrä.</>,
            <>Jotta liidi yhdistyy oikeaan mainokseen: Ads Managerissa mainoksen kohdassa <b>Seuranta → URL-parametrit</b> lisää <code>utm_source=facebook&amp;utm_medium=paid&amp;utm_campaign={"{{campaign.id}}"}&amp;utm_content={"{{ad.id}}"}</code>. CRM näyttää tunnusten tilalla kampanjan ja mainoksen nimen.</>,
          ]}>
          <Metric label="Pääsytunnus (META_ACCESS_TOKEN)" value={s.meta.token_set ? "Asetettu" : "Puuttuu"} warn={!s.meta.token_set} />
          <Metric label="Mainostili (META_AD_ACCOUNT_ID)" value={s.meta.account_set ? "Asetettu" : "Puuttuu"} warn={!s.meta.account_set} />
          <Metric label="Kampanjat" value={campaigns(s.meta)} />
          <Metric label="Viimeisin haku" value={when(s.meta)} />
          <ErrorBox r={s.meta} />
        </Card>

        <Card name="Google Ads" logo="G" tone={toneOf(s.google_ads, false)} pill={pillOf(s.google_ads, false)}
          stepsOpen={!s.google_ads.last_sync}
          steps={[
            <>Google Adsissa avaa <b>Työkalut → Joukkotoiminnot → Skriptit</b> (Tools → Bulk actions → Scripts) ja paina <b>+ → Uusi skripti</b>.</>,
            <>Poista editorin valmis teksti ja liitä tilalle alla oleva skripti painamalla <b>Kopioi</b>. Anna nimeksi <i>Asuntokauppa CRM</i>.</>,
            <>Paina <b>Valtuuta</b> (Authorize) ja hyväksy omalla Google-tunnuksellasi.</>,
            <>Paina <b>Suorita</b> (Run). Lokiin tulee rivi <i>CRM vastasi 200</i>, ja tämä kortti muuttuu vihreäksi.</>,
            <>Tallenna ja aseta skriptiluettelossa <b>Tiheys: Päivittäin</b>.</>,
            <>Jotta liidi yhdistyy oikeaan kampanjaan: <b>Tilin asetukset → Seuranta → Lopullisen URL:n liite</b> (Final URL suffix) = <code>utm_source=google&amp;utm_medium=cpc&amp;utm_campaign={"{campaignid}"}&amp;utm_content={"{creative}"}</code>. Pidä automaattinen tagitus päällä.</>,
          ]}>
          <Metric label="Kampanjat" value={campaigns(s.google_ads)} />
          <Metric label="Viimeisin lähetys" value={when(s.google_ads)} />
          <ErrorBox r={s.google_ads} />
          {ads ? <ScriptBlock title="Google Ads -skripti" text={ads} /> : adminOnly}
        </Card>

        <Card name="ChatGPT Ads" logo="AI" tone={toneOf(s.chatgpt_ads, s.chatgpt_ads.configured)} pill={pillOf(s.chatgpt_ads, s.chatgpt_ads.configured)}
          stepsOpen={!s.chatgpt_ads.configured}
          steps={[
            <>Kirjaudu ChatGPT Ads Manageriin (<b>ads.openai.com</b>) ja avaa <b>Settings → API keys</b>. Luo uusi avain ja kopioi se.</>,
            <>{VARS_STEP} Lisää <code>CHATGPT_ADS_API_KEY</code> (tyyppi <b>Secret</b>) = avain. Paina <b>Deploy</b> ja sitten tällä sivulla <b>Hae luvut nyt</b>.</>,
            <>Lisää mainosten linkkeihin <code>utm_source=chatgpt&amp;utm_medium=paid&amp;utm_campaign=</code> ja kampanjan nimi, niin liidit merkitään ChatGPT-mainonnalle.</>,
            <>Jos avainta ei voi vielä luoda tilillesi, kirjaa kulut käsin kohteen <i>Markkinointi</i>-osion ChatGPT Ads -kanavalle. Ne näkyvät raporteissa samalla tavalla.</>,
          ]}>
          <Metric label="API-avain (CHATGPT_ADS_API_KEY)" value={s.chatgpt_ads.configured ? "Asetettu" : "Puuttuu"} warn={!s.chatgpt_ads.configured} />
          <Metric label="Kampanjat" value={campaigns(s.chatgpt_ads)} />
          <Metric label="Viimeisin haku" value={when(s.chatgpt_ads)} />
          <ErrorBox r={s.chatgpt_ads} />
        </Card>

        <Card name="Uutiskirjeiden avaukset ja klikit" logo="AC" tone={acTone}
          pill={acTone === "warn" ? "Webhook puuttuu" : undefined}
          stepsOpen={!s.ac_events.last_at}
          steps={[
            <>ActiveCampaignissa avaa <b>Settings → Developer → Manage Webhooks</b> ja CRM:n webhook (osoite päättyy <code>/api/ingest/activecampaign?token=…</code>). Jos sitä ei ole, tee se ActiveCampaign-kortin ohjeella.</>,
            <>Ruksi tapahtumiksi <b>Unsubscribes</b>, <b>Opens</b> ja <b>Clicks a link</b> ja lähteiksi kaikki. Tallenna.</>,
            <>Lähetyksen kokonaisluvut (vastaanottajat, avaukset, klikit) päivittyvät itsestään, kun lisäät ActiveCampaignin kampanjan numeron lähetykseen sivulla <Link to="/markkinointi/sahkoposti">Markkinointi → Sähköpostilista</Link>. Numero näkyy kampanjan raportin osoiterivillä (<code>id=…</code>).</>,
          ]}>
          <Metric label="Avauksia 7 pv" value={s.ac_events.opens_7d} />
          <Metric label="Linkkiklikkejä 7 pv" value={s.ac_events.clicks_7d} />
          <Metric label="Viimeisin tapahtuma" value={s.ac_events.last_at ? fmtRelative(s.ac_events.last_at) : "–"} />
          <Metric label="Lähetysten luvut" value={s.ac_stats.configured ? when(s.ac_stats) : "ActiveCampaignin avain puuttuu"} />
          <ErrorBox r={s.ac_stats} />
        </Card>

        <Card name="Google Analytics 4 ja Search Console" logo="GA" tone={webTone} pill={webTone === "warn" ? "Virhe" : undefined} wide
          stepsOpen={!s.ga.last_sync && !s.gsc.last_sync}
          steps={[
            <>Kirjaudu Googleen tunnuksella, jolla näet sekä Google Analyticsin että Search Consolen. Avaa <b>script.google.com</b> ja paina <b>Uusi projekti</b>. Nimeä se <i>Asuntokauppa CRM</i>.</>,
            <>Vasemmalta <b>Projektin asetukset</b> (ratas) → ruksi <b>Näytä appsscript.json-manifestitiedosto editorissa</b>.</>,
            <>Palaa <b>Editoriin</b>, avaa tiedosto <code>appsscript.json</code> ja korvaa sen sisältö alla olevalla manifestilla (<b>Kopioi</b>).</>,
            <>Avaa tiedosto <code>Koodi.gs</code> ja korvaa sen sisältö alla olevalla skriptillä (<b>Kopioi</b>). Tallenna (Ctrl+S tai ⌘S).</>,
            <>Valitse yläpalkin funktiovalikosta <b>asenna</b> ja paina <b>Suorita</b>. Hyväksy oikeudet. Jos Google varoittaa tarkistamattomasta sovelluksesta, valitse <b>Lisäasetukset → Siirry projektiin</b>: skripti on oma ja lukee vain tilastoja.</>,
            <>Päivitä tämä sivu. Kortti näyttää ensimmäisen haun (90 päivää). Jatkossa tiedot päivittyvät joka aamu kello 6 ja 7 välillä.</>,
            <>Jos Search Consolen kohdalla lukee <i>has not been used in project</i>: avaa <b>console.cloud.google.com</b>, luo projekti, ota siinä käyttöön <i>Google Search Console API</i> ja <i>Google Analytics Data API</i>, kopioi projektin numero ja liitä se Apps Scriptin <b>Projektin asetukset → Google Cloud Platform -projekti → Vaihda projektia</b> -kohtaan. Aja <b>asenna</b> uudelleen.</>,
          ]}>
          <Metric label="Google Analytics, viimeisin haku" value={when(s.ga)} />
          {s.ga.result && <Metric label="Kohdesivujen rivejä" value={String(s.ga.result.matched_pages ?? 0)} />}
          <Metric label="Search Console, viimeisin haku" value={when(s.gsc)} />
          {s.gsc.result && <Metric label="Hakusanoja tallennettu" value={String(s.gsc.result.terms ?? 0)} />}
          <ErrorBox r={s.ga} />
          <ErrorBox r={s.gsc} />
          {gas ? (
            <>
              <ScriptBlock title="1. Manifesti (appsscript.json)" text={APPS_SCRIPT_MANIFEST} />
              <ScriptBlock title="2. Skripti (Koodi.gs)" text={gas} note="Skripti etsii GA4-kiinteistön ja Search Console -sivuston itse." />
            </>
          ) : adminOnly}
        </Card>
      </div>

      {me?.is_admin && (
        <section className="integ-card integ-card-wide">
          <div className="md-toolbar">
            <b>Skriptien avain</b>
            <span className="md-muted">{key ? `${key.slice(0, 8)}…` : "–"}</span>
            <span className="spacer" />
            <button className="btn btn-small" onClick={rotate}>Vaihda avain</button>
          </div>
          <p className="md-muted" style={{ margin: 0 }}>
            Avain on valmiiksi skripteissä, joten sitä ei tarvitse kopioida erikseen. Vaihda se, jos skripti on joutunut vääriin käsiin.
            Vaihdon jälkeen kopioi skriptit uudelleen Google Adsiin ja Apps Scriptiin.
          </p>
        </section>
      )}
    </>
  );
}
