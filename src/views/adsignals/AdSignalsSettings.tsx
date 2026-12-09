// Asetukset → Mainosalustat: CRM:n näytöt, tarjoukset ja kaupat konversioina Google Adsiin ja Metaan
// sekä mainosyleisöt aiemmista ostajista ja sijoittajista. Kaikki on pois päältä, kunnes ylläpitäjä kytkee.
import "./adsignals.css";
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { fmtRelative } from "../../components/ui";
import { Pill, VARS_STEP, type Tone } from "../integrations/Status";
import { Switch, fmtDateTime } from "../digests/common";
import {
  AUDIENCES, AUDIENCE_HELP, AUDIENCE_LABELS, AUDIENCE_PLATFORM_NAMES, META_EVENT_NAMES, SIGNAL_HELP, SIGNAL_KINDS, SIGNAL_LABELS,
  SIGNAL_PLATFORM_LABELS, type SignalConfig, type SignalStatus,
} from "../../../shared/adSignals";

const GCP = "asuntokauppa-crm";

function CopyCode({ text }: { text: string }) {
  const { toast } = useStore();
  return (
    <span className="as-copy">
      <code>{text}</code>
      <button type="button" className="btn btn-small" onClick={() => navigator.clipboard?.writeText(text).then(() => toast("Kopioitu"), () => {})}>Kopioi</button>
    </span>
  );
}

function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <label className="as-field">
      <span className="as-field-label">{label}</span>
      {children}
      {help && <span className="as-muted">{help}</span>}
    </label>
  );
}

function Steps({ open, items }: { open?: boolean; items: ReactNode[] }) {
  return (
    <details className="integ-steps" open={open}>
      <summary>Näin otat käyttöön</summary>
      <ol>{items.map((s, i) => <li key={i}>{s}</li>)}</ol>
    </details>
  );
}

export function AdSignalsSettingsPage() {
  const { me, toast } = useStore();
  const [s, setS] = useState<SignalStatus | null>(null);
  const [cfg, setCfg] = useState<SignalConfig | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [check, setCheck] = useState<{ google?: string; meta?: string } | null>(null);
  const admin = !!me?.is_admin;

  const load = () => api.get<SignalStatus>("/ad-signals/status").then((r) => { setS(r); setCfg(r.config); setDirty(false); }).catch((e) => toast((e as Error).message));
  useEffect(() => { load(); }, []);
  if (!s || !cfg) return <div className="integ-page"><p className="integ-lead">Ladataan…</p></div>;

  const edit = (fn: (c: SignalConfig) => void) => {
    const next = structuredClone(cfg);
    fn(next);
    setCfg(next);
    setDirty(true);
  };
  const save = async () => {
    setBusy("save");
    try { await api.patch("/ad-signals/config", cfg); toast("Tallennettu"); await load(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(null); }
  };
  const ack = async (confirm: boolean) => {
    if (dirty) { toast("Tallenna ensin muutokset"); return; }
    setBusy("ack");
    try { await api.post("/ad-signals/ack", { confirm }); await load(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(null); }
  };
  const runNow = async () => {
    if (dirty) { toast("Tallenna ensin muutokset"); return; }
    setBusy("run");
    try { await api.post("/ad-signals/run", {}); toast("Lähetys tehty"); await load(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(null); }
  };
  const tryConn = async () => {
    if (dirty) { toast("Tallenna ensin muutokset"); return; }
    setBusy("check");
    try { setCheck(await api.post("/ad-signals/check", {})); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(null); }
  };

  const g = cfg.google;
  const m = cfg.meta;
  const ro = !admin;
  const anyOn = g.conversions || g.audiences || m.conversions || m.audiences;
  const mainTone: Tone = s.config.enabled && anyOn ? (s.last_error ? "warn" : "ok") : "off";
  const gTone: Tone = !s.config.enabled || !(s.config.google.conversions || s.config.google.audiences) ? "off" : s.last_run?.google?.message ? "warn" : "ok";
  const mTone: Tone = !s.config.enabled || !(s.config.meta.conversions || s.config.meta.audiences) ? "off" : s.last_run?.meta?.message ? "warn" : "ok";
  const sa = s.env.google_sa_email;

  return (
    <div className="integ-page">
      <p className="integ-lead">
        Kun tämä on päällä, CRM kertoo Google Adsille ja Metalle, kuka mainoksista tulleista kävi näytöllä, teki tarjouksen tai osti.
        Mainokset oppivat silloin hakemaan ostajia eivätkä pelkkiä klikkaajia. Lisäksi CRM pitää alustoilla ajan tasalla kaksi yleisöä,
        aiemmat ostajat ja sijoittajat, joiden pohjalta alustat löytävät samankaltaisia ihmisiä.
        Mitään ei lähde ennen kuin ylläpitäjä kytkee lähetyksen päälle.
      </p>

      {/* Tietosuoja ja pääkytkin */}
      <section className="integ-card integ-card-wide">
        <div className="integ-card-head">
          <span className="integ-logo">🔒</span>
          <h2>Tietosuoja ja pääkytkin</h2>
          <Pill tone={mainTone}>{mainTone === "ok" ? "Lähetys päällä" : mainTone === "warn" ? "Päällä, tarkista virhe" : "Ei lähetetä"}</Pill>
        </div>
        <div className="as-two">
          <div>
            <p className="as-text"><b>Mitä lähtee:</b> vain henkilöt, joilla on CRM:ssä markkinointilupa. Sähköposti ja puhelinnumero lähtevät tiivistettyinä (SHA-256), joista alusta pystyy vain tunnistamaan omat käyttäjänsä. Nimiä, osoitteita, viestejä tai muistiinpanoja ei lähetetä. Tapahtumista lähtee laji, aika, kohteen numero ja kaupan hinta, jos niin valitset.</p>
            <p className="as-text"><b>Tarkista ennen päälle kytkemistä</b> (en voi tulkita juridiikkaa puolestanne, joten nämä kannattaa käydä läpi itse tai juristin kanssa):</p>
            <ul className="as-list">
              <li>Tietosuojaseloste kertoo, että asiakastietoja käytetään mainonnan kohdentamiseen ja mittaamiseen ja että tiivistettyjä tietoja luovutetaan Googlelle ja Metalle.</li>
              <li>Lomakkeiden ja uutiskirjeen markkinointilupa kattaa myös kohdennetun mainonnan, ei pelkkiä sähköposteja. Jos ei kata, päivitä lupateksti ennen kuin kytket yleisöt päälle.</li>
              <li>Googlen asiakastietokäytännöt ja Customer Match -ehdot sekä Metan Custom Audience -ehdot on hyväksytty alustoilla. Ne sisältävät käsittelijäsopimuksen ehdot.</li>
              <li>Ihmisellä on keino kieltää käyttö: kun markkinointilupa poistuu CRM:stä (myös ActiveCampaignin listalta poistuminen), CRM poistaa hänet yleisöistä seuraavalla ajolla eikä lähetä hänen tapahtumiaan.</li>
            </ul>
          </div>
          <div className="as-side">
            {s.config.privacy_ack ? (
              <div className="as-ack">
                ✓ Tarkistuksen vahvisti <b>{s.config.privacy_ack.by}</b> {fmtDateTime(s.config.privacy_ack.at)}
                {admin && <button className="btn btn-small" disabled={!!busy} onClick={() => ack(false)}>Peru vahvistus</button>}
              </div>
            ) : admin ? (
              <button className="btn" disabled={!!busy} onClick={() => ack(true)}>Olen tarkistanut nämä</button>
            ) : <span className="as-muted">Ylläpitäjä vahvistaa tarkistuksen.</span>}
            <Switch checked={cfg.enabled} disabled={ro || !s.config.privacy_ack} label={cfg.enabled ? "Lähetys päällä" : "Lähetys pois päältä"}
              onChange={(v) => edit((c) => { c.enabled = v; })} />
            <Field label="Kaupan arvo" help="Kauppahinta auttaa alustoja hakemaan arvokkaampia kauppoja. Kohteen tietoja ei lähetetä.">
              <select value={cfg.deal_value} disabled={ro} onChange={(e) => edit((c) => { c.deal_value = e.target.value === "none" ? "none" : "price"; })}>
                <option value="price">Lähetä kauppahinta</option>
                <option value="none">Ei arvoa</option>
              </select>
            </Field>
            <div className="as-actions">
              {admin && <button className="btn btn-small" disabled={!!busy} onClick={tryConn}>{busy === "check" ? "Kokeillaan…" : "Kokeile yhteyttä"}</button>}
              {admin && <button className="btn btn-small" disabled={!!busy || !s.config.enabled} onClick={runNow}>{busy === "run" ? "Lähetetään…" : "Lähetä nyt"}</button>}
            </div>
            <span className="as-muted">
              Lähetys tapahtuu taustalla 3 tunnin välein, kun CRM on käytössä.
              {s.last_run ? ` Viimeksi ${fmtRelative(s.last_run.at)}.` : ""}
            </span>
          </div>
        </div>
        {check && (
          <div className="as-check">
            {check.google && <div><b>Google Ads:</b> {check.google}</div>}
            {check.meta && <div><b>Meta:</b> {check.meta}</div>}
          </div>
        )}
        {s.last_error && <div className="integ-errorbox"><b>Viimeisin ongelma {fmtRelative(s.last_error.at)}</b><span>{s.last_error.message}</span></div>}
      </section>

      {/* Esikatselu */}
      <section className="integ-card integ-card-wide">
        <div className="integ-card-head">
          <span className="integ-logo">👁</span>
          <h2>Mitä CRM:stä lähtisi</h2>
        </div>
        <p className="as-muted" style={{ margin: 0 }}>
          Viimeisen 60 päivän tapahtumat. Meta ottaa vastaan vain viikon sisällä tapahtuneet, Google 60 päivän. Henkilöiden tietoja ei näytetä tässä.
        </p>
        <div className="integ-table-wrap">
          <table className="integ-table as-table">
            <thead><tr><th>Tapahtuma</th><th>60 pv</th><th>Luvalla ja tunnistettavissa</th><th>Lähetetty Googlelle</th><th>Lähetetty Metalle</th></tr></thead>
            <tbody>
              {s.preview.map((p) => (
                <tr key={p.kind}>
                  <td><b>{SIGNAL_LABELS[p.kind]}</b><span className="as-sub">{SIGNAL_HELP[p.kind]}</span></td>
                  <td>{p.total}</td><td>{p.eligible}</td><td>{p.sent_google}</td><td>{p.sent_meta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="integ-table-wrap">
          <table className="integ-table as-table">
            <thead><tr><th>Yleisö</th><th>Henkilöitä</th><th>Joista markkinointilupa</th><th>Google Adsissa</th><th>Metassa</th></tr></thead>
            <tbody>
              {s.audiences.map((a) => (
                <tr key={a.key}>
                  <td><b>{AUDIENCE_LABELS[a.key]}</b><span className="as-sub">{AUDIENCE_HELP[a.key]}</span></td>
                  <td>{a.total}</td><td>{a.with_consent}</td><td>{a.synced_google}</td><td>{a.synced_meta}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="as-muted" style={{ margin: 0 }}>
          Vanhoja ostajia saa lisää kohdasta <Link to="/asiakkaat/ostaneet">Asiakkaat → Ostaneet → Tuo vanhat kaupat</Link>. Alustat tarvitsevat yleensä vähintään 100 tunnistettua henkilöä, ennen kuin yleisön pohjalta voi hakea samankaltaisia.
        </p>
      </section>

      <div className="integ-grid as-grid">
        {/* Google Ads */}
        <section className="integ-card">
          <div className="integ-card-head">
            <span className="integ-logo">G</span>
            <h2>Google Ads</h2>
            <Pill tone={gTone} />
          </div>
          <Switch checked={g.conversions} disabled={ro} label="Lähetä konversiot" onChange={(v) => edit((c) => { c.google.conversions = v; })} />
          <Switch checked={g.audiences} disabled={ro} label="Päivitä asiakaslistat (Customer Match)" onChange={(v) => edit((c) => { c.google.audiences = v; })} />
          <Field label="Google Ads -asiakastunnus" help="Oikeassa yläkulmassa, muotoa 123-456-7890.">
            <input value={g.customer_id} disabled={ro} placeholder="123-456-7890" onChange={(e) => edit((c) => { c.google.customer_id = e.target.value; })} />
          </Field>
          <Field label="Hallinnoijatili (valinnainen)" help="Täytä vain, jos palvelutili on lisätty hallinnoijatilille eikä itse mainostilille.">
            <input value={g.login_customer_id} disabled={ro} placeholder="ei käytössä" onChange={(e) => edit((c) => { c.google.login_customer_id = e.target.value; })} />
          </Field>
          <div className="as-group">
            <span className="as-field-label">Konversiotoimintojen tunnukset</span>
            {SIGNAL_KINDS.map((k) => (
              <div key={k} className="as-row">
                <span>{SIGNAL_LABELS[k]}</span>
                <input value={g.actions[k]} disabled={ro} placeholder="tyhjä = ei lähetetä" onChange={(e) => edit((c) => { c.google.actions[k] = e.target.value; })} />
              </div>
            ))}
          </div>
          <div className="as-group">
            <span className="as-field-label">Asiakaslistat</span>
            {AUDIENCES.map((k) => (
              <div key={k} className="as-row">
                <span>{AUDIENCE_LABELS[k]}</span>
                <input value={g.lists[k]} disabled={ro} placeholder="CRM luo itse" onChange={(e) => edit((c) => { c.google.lists[k] = e.target.value; })} />
              </div>
            ))}
            <label className="integ-check as-check-row">
              <input type="checkbox" checked={g.cm_terms} disabled={ro} onChange={(e) => edit((c) => { c.google.cm_terms = e.target.checked; })} />
              Customer Match -ehdot on hyväksytty Google Adsissa
            </label>
          </div>
          {s.last_run?.google && (
            <span className="as-muted">
              Viimeisin ajo: {s.last_run.google.sent} konversiota, yleisöihin +{s.last_run.google.audience_added} / −{s.last_run.google.audience_removed}
              {s.last_run.google.message && <span className="integ-warn-text"> · {s.last_run.google.message}</span>}
            </span>
          )}
          <Steps open={!g.customer_id} items={[
            <>Tämä käyttää samaa Googlen palvelutiliä kuin Drive. {s.env.google_key_set ? <>Palvelutilin osoite: {sa ? <CopyCode text={sa} /> : "–"}</> : <>Avain puuttuu: {VARS_STEP} lisää <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> (Secret), ohje sivulla Asetukset → Google Drive.</>}</>,
            <>Ota käyttöön <a href={`https://console.cloud.google.com/apis/library/datamanager.googleapis.com?project=${GCP}`} target="_blank" rel="noreferrer">Data Manager API</a> projektissa {GCP} (paina <b>Enable</b>). Avaa sitten <a href={`https://console.cloud.google.com/iam-admin/iam?project=${GCP}`} target="_blank" rel="noreferrer">IAM</a>, paina <b>Grant access</b>, liitä palvelutilin osoite ja anna rooli <b>Service Usage Consumer</b>.</>,
            <>Google Adsissa: <b>Järjestelmänvalvoja → Käyttöoikeudet ja suojaus → Käyttäjät → +</b>. Liitä palvelutilin osoite, käyttöoikeudeksi <b>Vakio</b> (Standard), ja paina <b>Lisää tili</b>.</>,
            <>Tee neljä konversiotoimintoa: <b>Tavoitteet → Konversiot → Yhteenveto → + Uusi konversiotoiminto → Tuo</b> ja valitse manuaalinen tuonti klikkauksista (API tai lataukset). Nimet esim. <i>CRM yhteydenotto</i>, <i>CRM näyttö</i>, <i>CRM tarjous</i>, <i>CRM kauppa</i>. Merkitse ne aluksi <b>toissijaisiksi</b>, jotta nykyiset kampanjat eivät muutu heti.</>,
            <>Avaa kukin toiminto ja kopioi sen tunnus (osoiterivillä <code>ctId=</code> tai Tiedot-välilehden konversiotyypin tunnus) yllä olevaan kenttään. Täytä myös asiakastunnus ja paina <b>Tallenna</b>.</>,
            <>Kytke <b>Tavoitteet → Asetukset → Tehostetut konversiot</b> päälle ja hyväksy ehdot. Silloin Google tunnistaa ostajan myös sähköpostista, vaikka mainosklikkiä ei olisi tallessa.</>,
            <>Asiakaslistoja varten hyväksy Customer Match -ehdot Google Adsin <b>Yleisönhallinnassa</b> (ne tulevat esiin, kun aloitat asiakaslistan luonnin) ja ruksi kohta yllä. CRM luo listat <i>{AUDIENCE_PLATFORM_NAMES.ostajat}</i> ja <i>{AUDIENCE_PLATFORM_NAMES.sijoittajat}</i> itse. Google voi vaatia tililtä riittävän historian, ennen kuin listoja saa käyttää.</>,
            <>Paina ylhäällä <b>Kokeile yhteyttä</b>. Kun se kertoo yhteyden toimivan, kytke lähetys päälle. Kun dataa on kertynyt pari viikkoa, voit tehdä <i>CRM näytöstä</i> kampanjoiden ensisijaisen tavoitteen.</>,
          ]} />
        </section>

        {/* Meta */}
        <section className="integ-card">
          <div className="integ-card-head">
            <span className="integ-logo">M</span>
            <h2>Meta (Facebook ja Instagram)</h2>
            <Pill tone={mTone} />
          </div>
          <Switch checked={m.conversions} disabled={ro} label="Lähetä tapahtumat (Conversions API)" onChange={(v) => edit((c) => { c.meta.conversions = v; })} />
          <Switch checked={m.audiences} disabled={ro} label="Päivitä yleisöt (Custom Audiences)" onChange={(v) => edit((c) => { c.meta.audiences = v; })} />
          <Field label="Tietojoukon (pikselin) tunnus" help="Events Manager → Tietolähteet → valitse sivuston pikseli. Tunnus on nimen alla.">
            <input value={m.dataset_id} disabled={ro} placeholder="esim. 123456789012345" onChange={(e) => edit((c) => { c.meta.dataset_id = e.target.value; })} />
          </Field>
          <div className="as-group">
            <span className="as-field-label">Lähetettävät tapahtumat</span>
            {SIGNAL_KINDS.map((k) => (
              <label key={k} className="integ-check as-check-row">
                <input type="checkbox" checked={m.events[k]} disabled={ro} onChange={(e) => edit((c) => { c.meta.events[k] = e.target.checked; })} />
                {SIGNAL_LABELS[k]} <span className="as-muted">Metassa {META_EVENT_NAMES[k]}</span>
              </label>
            ))}
          </div>
          <div className="as-group">
            <span className="as-field-label">Yleisöt</span>
            {AUDIENCES.map((k) => (
              <div key={k} className="as-row">
                <span>{AUDIENCE_LABELS[k]}</span>
                <input value={m.audience_ids[k]} disabled={ro} placeholder="CRM luo itse" onChange={(e) => edit((c) => { c.meta.audience_ids[k] = e.target.value; })} />
              </div>
            ))}
          </div>
          <Field label="Testikoodi (valinnainen)" help="Events Managerin Testaa tapahtumia -välilehdeltä. Kun koodi on tässä, tapahtumat näkyvät vain testinäkymässä. Poista koodi kokeilun jälkeen.">
            <input value={m.test_event_code} disabled={ro} placeholder="esim. TEST12345" onChange={(e) => edit((c) => { c.meta.test_event_code = e.target.value; })} />
          </Field>
          <div className="as-metrics">
            <span>Pääsytunnus: <b className={s.env.meta_token_set ? "" : "integ-warn-text"}>{s.env.meta_token_set ? "Asetettu" : "Puuttuu"}</b></span>
            <span>Mainostili: <b className={s.env.meta_account_set ? "" : "integ-warn-text"}>{s.env.meta_account_set ? "Asetettu" : "Puuttuu"}</b></span>
          </div>
          {s.last_run?.meta && (
            <span className="as-muted">
              Viimeisin ajo: {s.last_run.meta.sent} tapahtumaa, yleisöihin +{s.last_run.meta.audience_added} / −{s.last_run.meta.audience_removed}
              {s.last_run.meta.message && <span className="integ-warn-text"> · {s.last_run.meta.message}</span>}
            </span>
          )}
          <Steps open={!m.dataset_id} items={[
            <>Avaa <b>business.facebook.com → Asetukset → Käyttäjät → Järjestelmäkäyttäjät</b> ja valitse aiemmin tehty <i>CRM</i>-käyttäjä (mainoslukujen hakua varten). Paina <b>Määritä resursseja</b>: <b>Tietojoukot</b> (Pikselit) → sivuston pikseli → <i>Hallitse</i>, ja <b>Mainostilit</b> → mainostili → <i>Hallitse kampanjoita</i>.</>,
            <>Paina <b>Luo uusi tunnus</b>. Valitse oikeudet <code>ads_read</code> ja <code>ads_management</code>, vanhenemiseksi <b>Ei koskaan</b>. Kopioi tunnus.</>,
            <>{VARS_STEP} Korvaa <code>META_ACCESS_TOKEN</code> (Secret) uudella tunnuksella ja paina <b>Deploy</b>. Mainoslukujen haku jatkuu samalla tunnuksella.</>,
            <>Kopioi tietojoukon tunnus yllä olevaan kenttään ja paina <b>Tallenna</b>.</>,
            <>Yleisöjä varten hyväksy Metan Custom Audience -ehdot: Ads Managerissa <b>Yleisöt → Luo yleisö → Mukautettu yleisö → Asiakaslista</b>. Ehdot tulevat näkyviin ensimmäisellä kerralla; hyväksy ne ja sulje ikkuna. CRM luo yleisöt <i>{AUDIENCE_PLATFORM_NAMES.ostajat}</i> ja <i>{AUDIENCE_PLATFORM_NAMES.sijoittajat}</i> itse.</>,
            <>Halutessasi kokeile ensin: Events Managerissa <b>Testaa tapahtumia</b> → kopioi testikoodi yllä olevaan kenttään, tallenna ja paina <b>Lähetä nyt</b>. Poista koodi, kun tapahtumat näkyvät.</>,
            <>Kun yleisössä on yli 100 henkilöä, tee siitä samankaltainen yleisö: <b>Yleisöt → Luo yleisö → Samankaltainen yleisö</b>, lähteeksi <i>{AUDIENCE_PLATFORM_NAMES.ostajat}</i>, sijainniksi Suomi ja kooksi 1–3 %.</>,
            <>Mainosjoukossa voit valita optimointitapahtumaksi <i>Schedule</i> (näyttö) tai <i>Purchase</i> (kauppa), kun niitä on kertynyt tarpeeksi. Meta suosittelee vähintään noin 50 tapahtumaa viikossa, joten aluksi kannattaa pitää nykyinen liiditavoite.</>,
          ]} />
        </section>
      </div>

      {/* Loki */}
      <section className="integ-card integ-card-wide">
        <div className="integ-card-head">
          <span className="integ-logo">≡</span>
          <h2>Lähetysloki</h2>
        </div>
        {s.log.length ? (
          <div className="integ-table-wrap">
            <table className="integ-table as-table">
              <thead><tr><th>Aika</th><th>Alusta</th><th>Tapahtuma</th><th>Kohde</th><th>Tila</th></tr></thead>
              <tbody>
                {s.log.map((r, i) => (
                  <tr key={i}>
                    <td>{fmtDateTime(r.updated_at)}</td>
                    <td>{SIGNAL_PLATFORM_LABELS[r.platform]}</td>
                    <td>{SIGNAL_LABELS[r.kind as keyof typeof SIGNAL_LABELS] ?? r.kind}{r.event_at && <span className="as-sub">{fmtDateTime(r.event_at)}</span>}</td>
                    <td>{r.property_id ? <Link to={`/kohteet/${r.property_id}`}>{r.property_title ?? `Kohde ${r.property_id}`}</Link> : "–"}</td>
                    <td>{r.status === "sent" ? "Lähetetty" : <span className="integ-error" title={r.detail ?? ""}>Virhe{r.detail ? `: ${r.detail.slice(0, 120)}` : ""}</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="as-muted" style={{ margin: 0 }}>Ei vielä lähetyksiä.</p>}
      </section>

      {admin && dirty && (
        <div className="as-savebar">
          <span>Muutoksia ei ole tallennettu</span>
          <button className="btn" onClick={() => { setCfg(s.config); setDirty(false); }}>Peru</button>
          <button className="btn btn-primary" disabled={busy === "save"} onClick={save}>{busy === "save" ? "Tallennetaan…" : "Tallenna"}</button>
        </div>
      )}
      {!admin && <p className="as-muted">Vain ylläpitäjä voi muuttaa näitä asetuksia.</p>}
    </div>
  );
}
