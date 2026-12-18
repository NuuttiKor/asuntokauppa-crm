// Asetukset → Portaalit: portaalien tunnukset, siirron vaihe, ilmoitusten yhteyshenkilö ja osoitteet,
// joista Etuovi, Oikotie ja Vuokraovi hakevat kohteet.
import { useEffect, useState, type ReactNode } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { fmtRelative } from "../../components/ui";
import { Pill, type Tone } from "../integrations/Status";
import {
  FEEDS, FEED_LABELS, STAGE_LABELS, type Feed, type FeedStage, type PortalSettings, type PortalStatus,
} from "../../../shared/portals";
import "../adsignals/adsignals.css";
import "./portals.css";

function Field({ label, help, children }: { label: string; help?: ReactNode; children: ReactNode }) {
  return (
    <label className="as-field">
      <span className="as-field-label">{label}</span>
      {children}
      {help && <span className="as-muted">{help}</span>}
    </label>
  );
}

function CopyCode({ text }: { text: string }) {
  const { toast } = useStore();
  return (
    <span className="as-copy pp-url">
      <code>{text}</code>
      <button type="button" className="btn btn-small" onClick={() => navigator.clipboard?.writeText(text).then(() => toast("Kopioitu"), () => {})}>Kopioi</button>
    </span>
  );
}

const STEPS: Record<Feed, ReactNode[]> = {
  etuovi: [
    <>Sovi Etuoven kanssa aineistonsiirrosta (asiakastuki@etuovi.com). Pyydä <b>siirtotunnus</b> ja <b>toimipisteen siirtotunnus</b>, ja kerro, että siirto tulee HTTP-noutona täysaineistona.</>,
    <>Kirjoita tunnukset alle, valitse vaihe <b>Testissä</b> ja tallenna.</>,
    <>Lähetä alla oleva osoite osoitteeseen <b>etuovi-aineistosiirto@etuovi.com</b> ja pyydä testausta. Valitse ensin testikohteeksi yksi kohde sen Portaalit-välilehdeltä.</>,
    <>Kun Etuovi on hyväksynyt testin, vaihda Linearin siirto pois ja valitse vaihe <b>Käytössä</b>.</>,
  ],
  oikotie: [
    <>Sovi Oikotien myynnin kanssa aineistonsiirrosta. Oikotie antaa <b>VendorIdentifier</b>-tunnuksen (yrityksen tunnus aineistossa).</>,
    <>Kirjoita tunnus alle, valitse vaihe <b>Testissä</b> ja tallenna.</>,
    <>Lähetä alla oleva osoite osoitteeseen <b>oikotie.aineistosiirrot@oikotie.fi</b> ja pyydä testausta HTTP-noutona.</>,
    <>Kun Oikotie on hyväksynyt testin, vaihda Linearin siirto pois ja valitse vaihe <b>Käytössä</b>.</>,
  ],
  vuokraovi: [
    <>Sovi Vuokraoven kanssa aineistonsiirrosta (asiakastuki@vuokraovi.com). Pyydä <b>toimipisteen tunnus</b> (source_office).</>,
    <>Kirjoita tunnus alle, valitse vaihe <b>Testissä</b> ja tallenna.</>,
    <>Lähetä alla oleva osoite osoitteeseen <b>vuokraovi-aineistosiirto@vuokraovi.com</b> ja pyydä testausta.</>,
    <>Kun Vuokraovi on hyväksynyt testin, valitse vaihe <b>Käytössä</b>.</>,
  ],
};

export function PortalSettingsPage() {
  const { toast } = useStore();
  const [s, setS] = useState<PortalStatus | null>(null);
  const [cfg, setCfg] = useState<PortalSettings | null>(null);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  const load = () => api.get<PortalStatus>("/portals/status")
    .then((r) => { setS(r); setCfg(r.settings); setDirty(false); })
    .catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); }, []);
  if (err) return <div className="integ-page"><p className="integ-lead">{err}</p></div>;
  if (!s || !cfg) return <div className="integ-page"><p className="integ-lead">Ladataan…</p></div>;

  const edit = (fn: (c: PortalSettings) => void) => { const next = structuredClone(cfg); fn(next); setCfg(next); setDirty(true); };
  const saveAll = async () => {
    setBusy(true);
    try { await api.patch("/portals/settings", cfg); toast("Tallennettu"); await load(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const stageSelect = (feed: Feed) => (
    <Field label="Vaihe" help="Testissä: portaali hakee kohteet testiympäristöönsä. Käytössä: ilmoitukset näkyvät portaalissa.">
      <select value={cfg[feed].stage} onChange={(e) => edit((c) => { c[feed].stage = e.target.value as FeedStage; })}>
        {(["pois", "testi", "tuotanto"] as FeedStage[]).map((v) => <option key={v} value={v}>{STAGE_LABELS[v]}</option>)}
      </select>
    </Field>
  );

  return (
    <div className="integ-page">
      <p className="integ-lead">
        CRM julkaisee kohteet Etuoveen, Oikotielle ja Vuokraoveen. Portaalit hakevat kohteet CRM:stä itse omasta osoitteestaan,
        yleensä useita kertoja päivässä. Joka haulla mukana ovat kaikki kohteet, jotka on valittu portaaliin ja ovat markkinoinnissa
        (vuokrailmoitukset: haussa). Kohde, joka myydään tai otetaan pois, poistuu portaalista seuraavalla haulla.
        Kohteet valitaan kohteen Portaalit-välilehdeltä.
      </p>

      <section className="integ-card integ-card-wide">
        <div className="integ-card-head"><span className="integ-logo">👤</span><h2>Ilmoitusten yhteyshenkilö</h2></div>
        <p className="as-muted" style={{ margin: 0 }}>
          Näkyy kaikissa portaali-ilmoituksissa. Portaalien yhteydenottolomakkeet lähettävät viestit tähän sähköpostiin.
        </p>
        <div className="as-grid" style={{ display: "grid", gap: 10 }}>
          <Field label="Nimi"><input value={cfg.contact.name} onChange={(e) => edit((c) => { c.contact.name = e.target.value; })} /></Field>
          <Field label="Titteli"><input value={cfg.contact.title} placeholder="Myyntipäällikkö" onChange={(e) => edit((c) => { c.contact.title = e.target.value; })} /></Field>
          <Field label="Sähköposti yhteydenotoille"><input type="email" value={cfg.contact.email} onChange={(e) => edit((c) => { c.contact.email = e.target.value; })} /></Field>
          <Field label="Puhelin"><input value={cfg.contact.phone} onChange={(e) => edit((c) => { c.contact.phone = e.target.value; })} /></Field>
          <Field label="Kuvan osoite (valinnainen)" help="https-osoite, esim. sivuston mediakirjastosta."><input value={cfg.contact.image_url} onChange={(e) => edit((c) => { c.contact.image_url = e.target.value; })} /></Field>
        </div>
      </section>

      {!s.token_ready && (
        <div className="integ-errorbox"><b>Osoitteita ei voi muodostaa</b><span>CRM:stä puuttuu INGEST_TOKEN-salaisuus. Se on samalla myös sivuston kytkennän avain.</span></div>
      )}

      {FEEDS.map((feed) => {
        const f = s.feeds.find((x) => x.feed === feed)!;
        const stage = s.settings[feed].stage;
        const tone: Tone = stage === "pois" ? "off" : f.last_fetch ? "ok" : "warn";
        return (
          <section key={feed} className="integ-card integ-card-wide">
            <div className="integ-card-head">
              <span className="integ-logo">🏠</span>
              <h2>{FEED_LABELS[feed]}</h2>
              <Pill tone={tone}>{stage === "pois" ? "Pois päältä" : f.last_fetch ? STAGE_LABELS[stage] : "Odottaa ensimmäistä hakua"}</Pill>
            </div>
            <div className="as-two">
              <div className="as-group" style={{ borderTop: 0, paddingTop: 0 }}>
                {feed === "etuovi" && <>
                  <Field label="Siirtotunnus (transferGroup)"><input value={cfg.etuovi.transfer_group} onChange={(e) => edit((c) => { c.etuovi.transfer_group = e.target.value; })} /></Field>
                  <Field label="Toimipisteen siirtotunnus"><input value={cfg.etuovi.office_code} onChange={(e) => edit((c) => { c.etuovi.office_code = e.target.value; })} /></Field>
                </>}
                {feed === "oikotie" && (
                  <Field label="Yritystunnus (VendorIdentifier)"><input value={cfg.oikotie.vendor_id} onChange={(e) => edit((c) => { c.oikotie.vendor_id = e.target.value; })} /></Field>
                )}
                {feed === "vuokraovi" && (
                  <Field label="Toimipisteen tunnus (source_office)"><input value={cfg.vuokraovi.office_code} onChange={(e) => edit((c) => { c.vuokraovi.office_code = e.target.value; })} /></Field>
                )}
                {stageSelect(feed)}
                <details className="integ-steps">
                  <summary>Näin otat käyttöön</summary>
                  <ol>{STEPS[feed].map((x, i) => <li key={i}>{x}</li>)}</ol>
                </details>
              </div>
              <div className="as-side">
                <span className="as-field-label">Osoite, josta {FEED_LABELS[feed]} hakee kohteet</span>
                {f.url ? <CopyCode text={f.url} /> : <span className="as-muted">Ei saatavilla</span>}
                <span className="as-muted">Pidä osoite vain portaalin tiedossa. Osoite toimii, kun vaihe on Testissä tai Käytössä ja tunnukset on annettu.</span>
                <span className="as-muted"><b>{f.items}</b> {f.items === 1 ? "kohde" : "kohdetta"} lähtisi nyt.</span>
                <span className="as-muted">{f.last_fetch ? `Viimeisin haku ${fmtRelative(f.last_fetch.at)}, ${f.last_fetch.items} kohdetta.` : "Portaali ei ole vielä hakenut kohteita."}</span>
                {f.missing.length > 0 && <span className="as-muted">Puuttuu: {f.missing.join(", ")}</span>}
              </div>
            </div>
          </section>
        );
      })}

      {s.recent.length > 0 && (
        <section className="integ-card integ-card-wide">
          <div className="integ-card-head"><span className="integ-logo">🕑</span><h2>Viimeisimmät haut</h2></div>
          <div className="integ-table-wrap">
            <table className="integ-table as-table">
              <thead><tr><th>Portaali</th><th>Milloin</th><th>Kohteita</th></tr></thead>
              <tbody>
                {s.recent.map((r, i) => <tr key={i}><td>{FEED_LABELS[r.feed]}</td><td>{fmtRelative(r.at)}</td><td>{r.items}</td></tr>)}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {dirty && (
        <div className="as-savebar">
          <span>Tallentamattomia muutoksia</span>
          <button className="btn btn-small" disabled={busy} onClick={() => { setCfg(s.settings); setDirty(false); }}>Peru</button>
          <button className="btn btn-primary btn-small" disabled={busy} onClick={saveAll}>{busy ? "Tallennetaan…" : "Tallenna"}</button>
        </div>
      )}
    </div>
  );
}
