import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { fmtRelative } from "../../components/ui";
import { MarketingIntegrations } from "../mdata/MarketingIntegrations";
import { AcImportBox } from "./AcImport";

// Integraatioiden tila. Palvelin palauttaa vain totuusarvoja ja lukuja, ei salaisuuksien arvoja.
interface StatusResponse {
  wordpress: { ingest_token_set: boolean; events_24h: number; last_event_at: string | null; leads_7d: number; calls_7d: number;
    properties_sync: { at: string; result: string | null } | null; properties_history?: { at: string; result: string | null } | null; notify: { at: string; result: string | null } | null };
  activecampaign: {
    configured: boolean; api_url_set: boolean; api_key_set: boolean; list_set: boolean; synced_contacts: number;
    last_sync: { at: string; what: string | null } | null;
    last_error: { at: string; message: string | null } | null;
  };
  imports: {
    properties: Record<string, number>; issues: Record<string, number>; contacts: Record<string, number>;
    last_import_at: string | null;
  };
  access: { team_domain_set: boolean; aud_set: boolean; dev_mode: boolean };
}

export const CRM_URL = "https://asuntokauppa-crm.ap-kodit.workers.dev";

export type Tone = "ok" | "warn" | "off" | "soon";
const TONE_LABEL: Record<Tone, string> = { ok: "Käytössä", warn: "Tarkista", off: "Ei käytössä", soon: "Tulossa" };

export function Pill({ tone, children }: { tone: Tone; children?: ReactNode }) {
  return <span className={`integ-pill integ-pill-${tone}`}>{children ?? TONE_LABEL[tone]}</span>;
}

export const VARS_STEP = (
  <>
    Cloudflaressa: <b>Workers &amp; Pages → asuntokauppa-crm → Settings → Variables and Secrets</b>. Osio on
    asetussivun <b>yläosassa</b>. Älä käytä alempana olevaa <i>Build</i>-osion muuttujia, ne eivät näy CRM:lle.
  </>
);

export function Card({ name, logo, tone, pill, children, steps, stepsOpen, wide }: {
  name: string; logo: string; tone: Tone; pill?: ReactNode; children?: ReactNode;
  steps?: ReactNode[]; stepsOpen?: boolean; wide?: boolean;
}) {
  return (
    <section className={`integ-card ${wide ? "integ-card-wide" : ""} ${tone === "soon" ? "integ-card-soon" : ""}`}>
      <div className="integ-card-head">
        <span className="integ-logo" aria-hidden>{logo}</span>
        <h2>{name}</h2>
        <Pill tone={tone}>{pill}</Pill>
      </div>
      {children && <div className="integ-card-body">{children}</div>}
      {steps && (
        <details className="integ-steps" open={stepsOpen}>
          <summary>Näin otat käyttöön</summary>
          <ol>{steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
        </details>
      )}
    </section>
  );
}

export function Metric({ label, value, warn }: { label: string; value: ReactNode; warn?: boolean }) {
  return (
    <div className="integ-metric">
      <span className="integ-metric-label">{label}</span>
      <span className={`integ-metric-value ${warn ? "integ-warn-text" : ""}`}>{value}</span>
    </div>
  );
}

const yesNo = (b: boolean) => (b ? "Asetettu" : "Puuttuu");
const sum = (o: Record<string, number>, key: string) => o[key] ?? 0;

export function Copy({ text }: { text: string }) {
  const { toast } = useStore();
  return (
    <button className="btn btn-small" onClick={() => navigator.clipboard?.writeText(text).then(() => toast("Kopioitu"), () => toast("Kopiointi ei onnistunut"))}>
      Kopioi
    </button>
  );
}

function Endpoint({ method, path, note }: { method: string; path: string; note: string }) {
  const url = `${CRM_URL}${path}`;
  return (
    <div className="integ-endpoint">
      <div className="integ-endpoint-top">
        <span className="integ-method">{method}</span>
        <code className="integ-url">{url}</code>
        <Copy text={url} />
      </div>
      <div className="muted small">{note}</div>
    </div>
  );
}

export function StatusPage() {
  const { me } = useStore();
  const [s, setS] = useState<StatusResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    api.get<StatusResponse>("/integrations/status").then(setS, (e) => setErr((e as Error).message));
  }, []);

  if (err) return <div className="page-pad"><p className="integ-error">{err}</p></div>;
  if (!s) return <div className="page-pad muted">Ladataan…</div>;

  const wp = s.wordpress;
  const syncHeld = (() => { try { return Number(JSON.parse(wp.properties_sync?.result ?? "{}").held ?? 0); } catch { return 0; } })();
  const ac = s.activecampaign;
  const acErrorNewer = ac.last_error && (!ac.last_sync || ac.last_error.at > ac.last_sync.at);
  const wpTone: Tone = !wp.ingest_token_set ? "off" : wp.last_event_at ? "ok" : "warn";
  const acTone: Tone = !ac.configured ? "off" : acErrorNewer ? "warn" : "ok";
  const accessTone: Tone = s.access.dev_mode ? "warn" : s.access.aud_set && s.access.team_domain_set ? "ok" : "warn";
  const sheetsCount = sum(s.imports.properties, "sheets") + sum(s.imports.contacts, "sheets");
  const linearCount = sum(s.imports.issues, "linear");

  return (
    <div className="integ-page">
      <p className="integ-lead">
        Täältä näet, mitkä palvelut on kytketty CRM:ään ja toimivatko ne. Jokaisessa kortissa on ohjeet käyttöönottoon.
        Salaisia avaimia ei näytetä koskaan, vain tieto siitä, onko ne asetettu.
      </p>

      <h3 className="integ-section">Kytkennät</h3>
      <div className="integ-grid">
        <Card name="WordPress (asuntokauppa.com)" logo="W" tone={wpTone}
          pill={wpTone === "warn" ? "Ei tapahtumia vielä" : undefined}
          stepsOpen={!wp.ingest_token_set}
          steps={[
            <>{VARS_STEP} Lisää <b>Add</b> → tyyppi <b>Secret</b>, nimi <code>INGEST_TOKEN</code>, arvoksi pitkä satunnainen merkkijono (esim. 40 merkkiä). Paina <b>Deploy</b>.</>,
            <>Avaa <b>Zero Trust → Access → Applications → Add an application → Self-hosted</b>. Osoite <code>asuntokauppa-crm.ap-kodit.workers.dev</code>, polku <code>api/ingest</code>, sääntö <b>Bypass → Everyone</b>. Näin WordPress pääsee lähettämään tietoja ilman kirjautumista.</>,
            <>Asenna lisäosa 4.43.0 ja avaa WordPressissä <b>AK Unified → CRM-silta</b>. Laita silta päälle ja liitä sama tunniste kuin yllä. Paina <b>Testaa yhteys</b> ja <b>Synkkaa kohteet nyt</b>.</>,
            <>Avaa jokin kohdesivu sivustolla ja päivitä tämä sivu: <i>Tapahtumia 24 h</i> -luvun pitäisi kasvaa.</>,
          ]}>
          <Metric label="Tunniste (INGEST_TOKEN)" value={yesNo(wp.ingest_token_set)} warn={!wp.ingest_token_set} />
          <Metric label="Tapahtumia 24 h" value={wp.events_24h.toLocaleString("fi-FI")} />
          <Metric label="Viimeisin tapahtuma" value={wp.last_event_at ? fmtRelative(wp.last_event_at) : "–"} />
          <Metric label="Liidejä sivustolta 7 pv" value={wp.leads_7d} />
          <Metric label="Puhelinklikkauksia 7 pv" value={wp.calls_7d} />
          <Metric label="Kohteet sivustolta" value={wp.properties_sync ? `${fmtRelative(wp.properties_sync.at)} (${JSON.parse(wp.properties_sync.result ?? "{}").count ?? 0} kohdetta)` : "Ei vielä"} />
          {syncHeld > 0 && <Metric label="Poistuneet odottavat" value={`${syncHeld} kohdetta puuttui kerralla, ei arkistoitu (tarkista Linear / taulukko)`} warn />}
          <Metric label="Kohdehistoria sivustolta" value={wp.properties_history ? `${fmtRelative(wp.properties_history.at)} (${JSON.parse(wp.properties_history.result ?? "{}").total ?? 0} merkintää)` : "Ei vielä (lisäosa 4.48.0)"} />
          <Metric label="Muutosilmoitus sivustolle" value={wp.notify ? `${fmtRelative(wp.notify.at)} · HTTP ${JSON.parse(wp.notify.result ?? "{}").status ?? "?"}` : "–"} />
        </Card>

        <Card name="ActiveCampaign" logo="AC" tone={acTone}
          pill={acTone === "warn" ? "Virhe" : undefined}
          stepsOpen={!ac.configured}
          steps={[
            <>Kirjaudu ActiveCampaigniin ja avaa <b>Settings → Developer</b>. Sivulla näkyvät <i>URL</i> (esim. <code>https://yritys.api-us1.com</code>) ja <i>Key</i>.</>,
            <>{VARS_STEP} Lisää kolme muuttujaa: <code>AC_API_URL</code> (tyyppi <b>Text</b>) = URL, <code>AC_API_KEY</code> (tyyppi <b>Secret</b>) = Key ja halutessasi <code>AC_LIST_ID</code> (Text) = markkinointilistan numero. Numero näkyy, kun avaat listan kohdasta <b>Lists</b>: osoiterivillä <code>listid=…</code>. Paina <b>Deploy</b>.</>,
            <>Peruutukset takaisin CRM:ään: ActiveCampaignissa <b>Settings → Developer → Manage Webhooks → Add</b>. Osoitteeksi <code>{CRM_URL}/api/ingest/activecampaign?token=</code> ja perään INGEST_TOKEN-arvo. Valitse tapahtumiksi <b>Unsubscribes</b>, <b>Opens</b> ja <b>Clicks a link</b> (avaukset ja klikit näkyvät henkilön kortilla ja nostavat lämpöpisteitä) sekä <b>Subscribes</b>, <b>Contact Updates</b>, <b>Contact Tag Added</b> ja <b>Contact Tag Removed</b> (uudet tilaajat ja muutokset tulevat CRM:ään itsestään). Lähteiksi kaikki. Jos webhook on jo olemassa, avaa se ja lisää ruksit.</>,
            <>Tallenna jokin henkilö CRM:ssä. <i>Viimeisin synkronointi</i> päivittyy tälle kortille muutamassa sekunnissa.</>,
          ]}>
          <Metric label="API-osoite ja avain" value={ac.configured ? "Asetettu" : !ac.api_url_set && !ac.api_key_set ? "Puuttuu" : !ac.api_url_set ? "AC_API_URL puuttuu" : "AC_API_KEY puuttuu"} warn={!ac.configured} />
          <Metric label="Markkinointilista" value={ac.list_set ? "Asetettu" : "Ei asetettu (valinnainen)"} />
          <Metric label="Synkronoituja henkilöitä" value={ac.synced_contacts} />
          <Metric label="Viimeisin synkronointi" value={ac.last_sync ? `${fmtRelative(ac.last_sync.at)} · ${ac.last_sync.what ?? ""}` : "–"} />
          {ac.last_error && (
            <div className={`integ-errorbox ${acErrorNewer ? "" : "integ-errorbox-old"}`}>
              <b>Viimeisin virhe {fmtRelative(ac.last_error.at)}</b>
              <span>{ac.last_error.message}</span>
            </div>
          )}
          <AcImportBox />
          <p className="muted small integ-note">
            Henkilöt, joilla on sähköposti, siirtyvät tunnisteilla <code>asuntokauppa-crm</code> ja <code>crm-ostaja</code>/<code>crm-myyja</code>.
            Listalle liitetään vain markkinointiluvan antaneet. Liideistä lisätään lähde-, kaupunki- ja vaihetunnisteet.
          </p>
        </Card>

        <Card name="Google Sheets" logo="GS" tone={sheetsCount ? "ok" : "off"} pill={sheetsCount ? "Tuotu" : "Ei tuotu"}
          steps={[
            <>Avaa taulukko Google Sheetsissä ja valitse <b>Tiedosto → Lataa → Pilkuilla erotetut arvot (.csv)</b>.</>,
            <>Avaa CRM:ssä <b>Asetukset → Tuonti</b> ja valitse <i>Kohteet</i> tai <i>Henkilöt</i>.</>,
            <>Valitse ladattu tiedosto tai liitä sisältö. Tarkista sarakkeet ja esikatselu ja paina <b>Tuo</b>.</>,
            <>Saman rivin voi tuoda uudelleen huoletta: jo tuodut rivit ohitetaan.</>,
          ]}>
          <Metric label="Tuotuja kohteita" value={sum(s.imports.properties, "sheets")} />
          <Metric label="Tuotuja henkilöitä" value={sum(s.imports.contacts, "sheets")} />
          <Metric label="Viimeisin tuonti" value={s.imports.last_import_at ? fmtRelative(s.imports.last_import_at) : "–"} />
        </Card>

        <Card name="Linear" logo="L" tone={linearCount ? "ok" : "off"} pill={linearCount ? "Tuotu" : "Ei tuotu"}
          steps={[
            <>Linearissa avaa <b>Settings → Import / Export</b> ja valitse <b>Export CSV</b>. Tiedosto ladataan tai tulee sähköpostiisi.</>,
            <>Avaa CRM:ssä <b>Asetukset → Tuonti → Tehtävät (Linear)</b> ja valitse tiedosto.</>,
            <>Vastuuhenkilö yhdistetään CRM:n käyttäjään sähköpostin perusteella. Pyydä tiimiä kirjautumaan CRM:ään ennen tuontia, jotta heidät löydetään.</>,
            <>Halutessasi tehtävä kytketään kohteeseen, jos sen tunniste tai projekti on sama kuin kohteen nimi.</>,
          ]}>
          <Metric label="Tuotuja tehtäviä" value={linearCount} />
        </Card>

        <Card name="Cloudflare Access (kirjautuminen)" logo="CF" tone={accessTone}
          pill={s.access.dev_mode ? "Kehitystila" : !s.access.aud_set ? "AUD puuttuu" : undefined}
          stepsOpen={!s.access.aud_set && !s.access.dev_mode}
          steps={[
            <>Avaa <b>Zero Trust → Access → Applications</b> ja CRM:n sovellus (syntyi, kun Workerin Access-välilehdeltä valittiin <i>Protect this Worker behind Access</i>).</>,
            <>Kopioi sovelluksen tiedoista <b>Application Audience (AUD) Tag</b>.</>,
            <>{VARS_STEP} Lisää <code>ACCESS_AUD</code> (Text tai Secret) = kopioitu arvo ja paina <b>Deploy</b>.</>,
          ]}>
          <Metric label="Tiimin osoite (ACCESS_TEAM_DOMAIN)" value={yesNo(s.access.team_domain_set)} warn={!s.access.team_domain_set} />
          <Metric label="Sovelluksen tunniste (ACCESS_AUD)" value={yesNo(s.access.aud_set)} warn={!s.access.aud_set} />
          {s.access.dev_mode && <p className="integ-warn-text small">Kehitystila: DEV_USER_EMAIL on asetettu, joten kirjautuminen ohitetaan. Älä aseta sitä tuotannossa.</p>}
          {!s.access.aud_set && !s.access.dev_mode && (
            <p className="integ-warn-text small">Ilman ACCESS_AUD-arvoa CRM hyväksyy kirjautumisen mistä tahansa saman Zero Trust -tiimin sovelluksesta.</p>
          )}
        </Card>
      </div>

      <h3 className="integ-section">WordPress-yhteyden tiedot</h3>
      <section className="integ-card integ-card-wide">
        <p className="integ-lead small">
          WordPress-lisäosa lähettää tiedot palvelimelta otsakkeella <code>Authorization: Bearer &lt;INGEST_TOKEN&gt;</code>.
        </p>
        <Endpoint method="POST" path="/api/ingest/events" note="Kävijätapahtumat: sivun ja kohteen katselut, puhelin- ja sähköpostiklikkaukset (enintään 50 kerralla)." />
        <Endpoint method="POST" path="/api/ingest/lead" note="Yhteydenottolomakkeet: luo henkilön ja liidin." />
        <Endpoint method="POST" path="/api/ingest/view" note="Vanha katselulaskuri. Toimii edelleen." />
        <Endpoint method="POST" path="/api/ingest/activecampaign?token=" note="ActiveCampaignin webhook. Lisää loppuun INGEST_TOKEN-arvo (ActiveCampaign ei osaa lähettää otsaketta)." />
        <ul className="integ-reminders">
          <li>Tunniste on salainen: se asetetaan vain lisäosan asetuksiin, ei koskaan sivun HTML:ään tai JavaScriptiin.</li>
          <li>Jos vaihdat tunnisteen Cloudflaressa, vaihda se samalla WordPressiin ja ActiveCampaignin webhookiin.</li>
          <li>Polulla <code>api/ingest</code> pitää olla Accessin <b>Bypass</b>-sääntö, muuten WordPress saa kirjautumissivun vastaukseksi.</li>
          <li>Kohteen <i>Sivustotunniste</i> CRM:ssä pitää olla sama kuin WordPressin kohteella, jotta katselut kohdistuvat oikein.</li>
        </ul>
      </section>

      <MarketingIntegrations />
      {!me?.is_admin && <p className="muted small">Asetuksia muuttaa ylläpitäjä Cloudflaren hallinnassa.</p>}
    </div>
  );
}
