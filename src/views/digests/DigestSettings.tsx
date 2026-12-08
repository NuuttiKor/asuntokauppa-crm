// Asetukset → Koosteet: sähköpostin lähetyksen kytkentä, ajastus, oma aamukooste, myyjäraportit ja lähetysloki.
import { useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { WEEKDAY_LABELS, type DigestOverview, type DigestPreview, type DigestSettings as Settings } from "../../../shared/digests";
import { PreviewModal, Switch, fmtDateTime, STATUS_LABELS } from "./common";

const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.send";
const HOURS = Array.from({ length: 17 }, (_, i) => i + 5); // 5–21
const PROPERTY_STATUS: Record<string, string> = { tuleva: "Tuleva", markkinoinnissa: "Markkinoinnissa", varattu: "Varattu", myyty: "Myyty", arkisto: "Arkisto" };

function Copy({ text }: { text: string }) {
  const { toast } = useStore();
  return (
    <span className="dg-copy">
      <code>{text}</code>
      <button className="btn btn-small" onClick={() => navigator.clipboard?.writeText(text).then(() => toast("Kopioitu"), () => {})}>Kopioi</button>
    </span>
  );
}

export function DigestSettingsPage() {
  const { toast, users, me } = useStore();
  const [d, setD] = useState<DigestOverview | null>(null);
  const [busy, setBusy] = useState(false);
  const [preview, setPreview] = useState<DigestPreview | null>(null);
  const [customSender, setCustomSender] = useState("");

  const load = () => api.get<DigestOverview>("/digests").then(setD).catch((e) => toast((e as Error).message));
  useEffect(() => { load(); }, []);
  if (!d) return <div className="integ-page"><p className="integ-lead">Ladataan…</p></div>;

  const s = d.settings;
  const setSettings = async (patch: Partial<Settings>) => {
    setBusy(true);
    try { await api.patch<Settings>("/digests/settings", patch); await load(); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const setMorning = async (userId: number, morning: boolean) => {
    try { await api.patch(`/digests/users/${userId}`, { morning }); await load(); }
    catch (e) { toast((e as Error).message); }
  };
  const sendTest = async () => {
    setBusy(true);
    try { const r = await api.post<{ to: string }>("/digests/morning/send", {}); toast(`Aamukooste lähetetty osoitteeseen ${r.to}`); await load(); }
    catch (e) { toast((e as Error).message); await load(); }
    finally { setBusy(false); }
  };
  const openPreview = async () => {
    try { setPreview(await api.get<DigestPreview>("/digests/morning/preview")); } catch (e) { toast((e as Error).message); }
  };

  const m = d.mail;
  const senderOptions = users.filter((u) => u.active).map((u) => u.email);
  const pill = m.ready ? (s.auto ? ["ok", "Käytössä"] : ["warn", "Valmis, automaattinen lähetys pois"]) : m.provider ? ["warn", "Kesken"] : ["off", "Ei kytketty"];

  return (
    <div className="integ-page">
      <p className="integ-lead">
        CRM lähettää jokaiselle tiimiläiselle aamulla koosteen päivän näytöistä, lämpimistä liideistä, sovituista yhteydenotoista ja omista tehtävistä.
        Kohteen myyjä voi saada viikoittain raportin katseluista, yhteydenotoista ja näytöistä. Myyjän raportti kytketään päälle kohteen sivulta, kohde kerrallaan.
      </p>

      <div className="integ-grid">
        {/* Sähköpostin lähetys */}
        <section className="integ-card">
          <div className="integ-card-head">
            <span className="integ-logo">@</span>
            <h2>Sähköpostin lähetys</h2>
            <span className={`integ-pill integ-pill-${pill[0]}`}>{pill[1]}</span>
          </div>
          {m.provider === "resend" ? (
            <p className="dg-text">Viestit lähtevät Resendin kautta. {m.problem}</p>
          ) : (
            <>
              <p className="dg-text">
                Viestit lähetetään Google Workspace -tililtänne, samalla CRM-palvelutilillä kuin Drive-yhteys. Myyjän raportti lähtee kohteen vastuuhenkilön nimissä, ja vastaukset menevät hänelle.
              </p>
              {!m.service_account ? (
                <div className="dg-warn">Palvelutilin avainta ei ole vielä tallennettu. Lisää Workerin Secretiksi <code>GOOGLE_SERVICE_ACCOUNT_JSON</code> (sama avain kuin Drive-yhteydessä).</div>
              ) : (
                <ol className="dg-steps">
                  <li>
                    Avaa <a href="https://console.cloud.google.com/apis/library/gmail.googleapis.com?project=asuntokauppa-crm" target="_blank" rel="noreferrer">Gmail API</a> projektissa asuntokauppa-crm ja paina <b>Enable</b> (Ota käyttöön).
                  </li>
                  <li>
                    Avaa <a href="https://admin.google.com/ac/owl/domainwidedelegation" target="_blank" rel="noreferrer">Google Admin → Toimialueen laajuinen delegointi</a> ja paina <b>Lisää uusi</b>.
                    <div style={{ marginTop: 6 }}>Asiakastunnus (Client ID): {m.service_account_client_id ? <Copy text={m.service_account_client_id} /> : <span className="dg-muted">löytyy avaimen kentästä client_id</span>}</div>
                    <div style={{ marginTop: 6 }}>OAuth-laajuus: <Copy text={GMAIL_SCOPE} /></div>
                    <div className="dg-muted" style={{ marginTop: 4 }}>Lupa koskee vain sähköpostin lähettämistä. CRM ei voi lukea postilaatikoita.</div>
                  </li>
                  <li>
                    Valitse lähettäjä. Aamukoosteet lähtevät tästä osoitteesta.
                    <div className="dg-inline-select" style={{ marginTop: 6 }}>
                      <select value={s.sender && senderOptions.includes(s.sender) ? s.sender : s.sender ? "__muu" : ""} disabled={!d.can_manage || busy}
                        onChange={(e) => e.target.value !== "__muu" && setSettings({ sender: e.target.value || null })}>
                        <option value="">Valitse…</option>
                        {senderOptions.map((e) => <option key={e} value={e}>{e}</option>)}
                        <option value="__muu">{s.sender && !senderOptions.includes(s.sender) ? s.sender : "Muu osoite…"}</option>
                      </select>
                      {d.can_manage && (
                        <>
                          <input type="email" placeholder="tai esim. info@ap-kodit.fi" value={customSender} onChange={(e) => setCustomSender(e.target.value)} style={{ width: 200 }} />
                          <button className="btn btn-small" disabled={!customSender.trim() || busy} onClick={() => { setSettings({ sender: customSender.trim() }); setCustomSender(""); }}>Tallenna</button>
                        </>
                      )}
                    </div>
                  </li>
                  <li>Paina <b>Lähetä testi itselleni</b> alla. Jos Google ei vielä hyväksy, odota muutama minuutti ja yritä uudelleen.</li>
                </ol>
              )}
            </>
          )}
          {m.problem && m.provider && <div className="dg-warn">{m.problem}</div>}
          {!d.can_manage && <div className="dg-muted">Vain johto tai ylläpitäjä voi muuttaa näitä asetuksia.</div>}
        </section>

        {/* Ajastus */}
        <section className="integ-card">
          <div className="integ-card-head">
            <span className="integ-logo">⏰</span>
            <h2>Automaattinen lähetys</h2>
          </div>
          <Switch checked={s.auto} disabled={!d.can_manage || busy || (!m.ready && !s.auto)} label={s.auto ? "Päällä" : "Pois päältä"} onChange={(v) => setSettings({ auto: v })} />
          {!m.ready && !s.auto && <div className="dg-muted">Kytke ensin sähköpostin lähetys ja lähetä testi.</div>}
          <div className="dg-inline-select">
            Aamukooste klo
            <select value={s.morning_hour} disabled={!d.can_manage || busy} onChange={(e) => setSettings({ morning_hour: Number(e.target.value) })}>
              {HOURS.filter((h) => h <= 12).map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
            <select value={s.morning_weekend ? "1" : "0"} disabled={!d.can_manage || busy} onChange={(e) => setSettings({ morning_weekend: e.target.value === "1" })}>
              <option value="0">arkipäivisin</option>
              <option value="1">joka päivä</option>
            </select>
          </div>
          <div className="dg-inline-select">
            Myyjäraportit
            <select value={s.seller_weekday} disabled={!d.can_manage || busy} onChange={(e) => setSettings({ seller_weekday: Number(e.target.value) })}>
              {[1, 2, 3, 4, 5, 6, 7].map((w) => <option key={w} value={w}>{WEEKDAY_LABELS[w]}</option>)}
            </select>
            klo
            <select value={s.seller_hour} disabled={!d.can_manage || busy} onChange={(e) => setSettings({ seller_hour: Number(e.target.value) })}>
              {HOURS.filter((h) => h <= 18).map((h) => <option key={h} value={h}>{h}</option>)}
            </select>
          </div>
          <p className="dg-muted">
            Kooste lähtee ensimmäisen CRM:ään tulevan tiedon yhteydessä asetetun ajan jälkeen. Sivusto lähettää tietoa vähintään 10 minuutin välein, joten viesti tulee yleensä muutamassa minuutissa.
            Jos aamukooste on tyhjä (ei näyttöjä, tehtäviä tai lämpimiä liidejä), sitä ei lähetetä.
          </p>
        </section>

        {/* Oma aamukooste */}
        <section className="integ-card">
          <div className="integ-card-head">
            <span className="integ-logo">☀</span>
            <h2>Aamukooste</h2>
          </div>
          <Switch checked={d.me.morning} label={d.me.morning ? "Tilattu itselleni" : "En halua aamukoostetta"} onChange={(v) => me && setMorning(me.id, v)} />
          <p className="dg-text">Kooste sisältää päivän näytöt, lämpimät liidit, tänään sovitut ja myöhässä olevat yhteydenotot, omat tehtävät sekä tiimin käsittelemättömät soitot ja liidit ilman vastuuhenkilöä.</p>
          <div className="dg-actions">
            <button className="btn" onClick={openPreview}>Esikatsele omaa koostetta</button>
            <button className="btn btn-primary" disabled={busy || !m.ready} onClick={sendTest}>Lähetä testi itselleni</button>
          </div>
          {d.can_manage && (
            <div className="dg-users">
              {d.users.filter((u) => u.active).map((u) => (
                <label key={u.id}>
                  <span>{u.name} <span className="dg-muted">{u.email}</span></span>
                  <input type="checkbox" checked={u.morning} onChange={(e) => setMorning(u.id, e.target.checked)} />
                </label>
              ))}
            </div>
          )}
        </section>

        {/* Myyjäraportit */}
        <section className="integ-card">
          <div className="integ-card-head">
            <span className="integ-logo">📈</span>
            <h2>Myyjien viikkoraportit</h2>
          </div>
          <p className="dg-text">Kytke raportti päälle kohteen sivulla kohdassa Myyjän viikkoraportti. Raportti lähtee vain kohteille, jotka ovat markkinoinnissa tai varattuja.</p>
          {d.properties.length === 0 ? (
            <p className="dg-muted">Yhdellekään kohteelle ei ole vielä asetettu myyjäraporttia.</p>
          ) : (
            <table className="dg-table">
              <thead><tr><th>Kohde</th><th>Tila</th><th>Raportti</th></tr></thead>
              <tbody>
                {d.properties.map((p) => (
                  <tr key={p.property_id}>
                    <td><Link to={`/kohteet/${p.property_id}`}>{p.title}</Link></td>
                    <td>{PROPERTY_STATUS[p.status] ?? p.status}</td>
                    <td>{p.enabled ? `Päällä, ${p.recipients} vastaanottaja${p.recipients === 1 ? "" : "a"}` : "Pois"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        {/* Loki */}
        <section className="integ-card integ-card-wide">
          <div className="integ-card-head"><h2>Lähetysloki</h2></div>
          {d.log.length === 0 ? <p className="dg-muted">Ei vielä lähetyksiä.</p> : (
            <table className="dg-table">
              <thead><tr><th>Aika</th><th>Kooste</th><th className="dg-hide-m">Vastaanottajat</th><th>Tila</th></tr></thead>
              <tbody>
                {d.log.map((l) => (
                  <tr key={l.id}>
                    <td style={{ whiteSpace: "nowrap" }}>{fmtDateTime(l.created_at)}</td>
                    <td>
                      {l.kind === "aamu" ? `Aamukooste: ${l.user_name ?? ""}` : <>Myyjäraportti: <Link to={`/kohteet/${l.property_id}`}>{l.property_title ?? `K-${l.property_id}`}</Link></>}
                      <div className="dg-muted">{l.period ? "automaattinen" : l.subject?.startsWith("[Esikatselu]") ? "testi" : "käsin"}</div>
                    </td>
                    <td className="dg-hide-m">{l.recipients.join(", ")}</td>
                    <td>
                      <span className={`dg-status dg-status-${l.status}`}>{STATUS_LABELS[l.status]}</span>
                      {l.error && <div className="dg-error">{l.error}</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
      {preview && <PreviewModal preview={preview} onClose={() => setPreview(null)} />}
    </div>
  );
}
