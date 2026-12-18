// Kohteen Portaalit-välilehti: valitaan, mihin portaaleihin kohde lähtee (Etuovi, Oikotie, Vuokraovi),
// näytetään mitä tietoja puuttuu ja täytetään portaalien tarvitsemat lisätiedot.
// Kohteen perustiedot (osoite, hinnat, huonejako, myyntiteksti, kuvat) tulevat Myyntisivulta, joten ne
// muokataan yhdessä paikassa ja päivittyvät kerralla sivustolle ja portaaleihin.
import { useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { EditableField } from "../../components/EditableField";
import { fmtDate } from "../../components/ui";
import type { Property } from "../../../shared/constants";
import {
  FEED_LABELS, PORTALS, PORTAL_FEED, PORTAL_FIELDS, PORTAL_GROUPS, PORTAL_KIND, PORTAL_LABELS, STAGE_LABELS,
  type PortalField, type Portal, type PropertyPortals,
} from "../../../shared/portals";
import "./portals.css";

type Save = (patch: Partial<Property>) => Promise<void> | void;

function PortalInput({ field, value, onSave }: { field: PortalField; value: unknown; onSave: (v: string | null) => void }) {
  const cur = value == null ? "" : String(value);
  const [v, setV] = useState(cur);
  useEffect(() => setV(cur), [cur]);
  const commit = (next = v) => { if (next.trim() !== cur) onSave(next.trim() === "" ? null : next.trim()); };
  let input;
  if (field.type === "select") {
    input = (
      <select value={v} onChange={(e) => { setV(e.target.value); commit(e.target.value); }}>
        <option value="">–</option>
        {field.options!.map(([val, label]) => <option key={val} value={val}>{label}</option>)}
      </select>
    );
  } else if (field.type === "long") {
    input = <textarea value={v} rows={Math.max(3, v.split("\n").length + 1)} placeholder={field.placeholder ?? "–"} onChange={(e) => setV(e.target.value)} onBlur={() => commit()} />;
  } else {
    input = (
      <input value={v} inputMode={field.type === "int" ? "numeric" : field.type === "num" ? "decimal" : undefined} placeholder={field.placeholder ?? "–"}
        onChange={(e) => setV(e.target.value)} onBlur={() => commit()} onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()} />
    );
  }
  return (
    <div className={`prop ${field.type === "long" ? "pp-wide" : ""}`}>
      <span className="prop-label">{field.label}</span>
      <div className="prop-value prop-input">{input}</div>
      {field.hint && <span className="prop-hint muted small">{field.hint}</span>}
    </div>
  );
}

export function PropertyPortalsTab({ p, save }: { p: Property; save: Save }) {
  const { toast } = useStore();
  const [d, setD] = useState<PropertyPortals | null>(null);
  const load = () => api.get<PropertyPortals>(`/portals/properties/${p.id}`).then(setD).catch((e) => toast((e as Error).message));
  // Kohteen tiedot vaikuttavat puuttuviin tietoihin, joten haetaan uudelleen kun kohde muuttuu.
  useEffect(() => { load(); }, [p.id, p.updated_at]);
  if (!d) return <p className="muted">Ladataan…</p>;

  const patch = async (body: Record<string, unknown>) => {
    try { setD(await api.patch<PropertyPortals>(`/portals/properties/${p.id}`, body)); }
    catch (e) { toast((e as Error).message); }
  };
  const toggle = (portal: Portal, on: boolean) => {
    if (on && d.linear && PORTAL_KIND[portal] === "myynti" &&
      !confirm("Kohde tulee Linearista, joka lähettää sen todennäköisesti jo portaaleihin. Jos kohde lähtee sekä Linearista että CRM:stä, portaaliin tulee kaksi ilmoitusta. Valitaanko silti?")) return;
    patch({ enabled: { [portal]: on } });
  };

  return (
    <div className="pp">
      <p className="muted small pp-intro">
        Valitse portaalit, joihin kohde lähtee. Portaalit hakevat kohteet CRM:stä itse, yleensä muutaman kerran päivässä, joten muutokset
        päivittyvät portaaleihin seuraavalla haulla. Osoite, hinnat, huonejako, myyntiteksti ja kuvat tulevat{" "}
        <Link to={`/kohteet/${p.id}/myyntisivu`}>Myyntisivulta</Link>, vuokrailmoituksen tiedot{" "}
        <Link to={`/kohteet/${p.id}/vuokraus`}>Vuokraus</Link>-välilehdeltä. Alla täytetään vain tiedot, joita sivustolla ei ole.
      </p>
      {d.linear && (
        <p className="small pp-warn">
          Tämä kohde tulee Linearista. Jos Linear lähettää kohteet jo portaaleihin, älä valitse samaa portaalia täällä ennen kuin
          siirto on vaihdettu Linearista CRM:ään. Muuten portaaliin tulee kaksi ilmoitusta.
        </p>
      )}

      <section className="pp-portals">
        {PORTALS.map((portal) => {
          const row = d.rows.find((r) => r.portal === portal)!;
          const feed = PORTAL_FEED[portal];
          const stage = d.settings[feed];
          const rental = PORTAL_KIND[portal] === "vuokra";
          return (
            <div key={portal} className={`pp-card ${row.enabled ? "pp-on" : ""}`}>
              <div className="pp-card-head">
                <label className="check">
                  <input type="checkbox" checked={row.enabled} onChange={(e) => toggle(portal, e.target.checked)} />
                  <b>{PORTAL_LABELS[portal]}</b>
                </label>
                <span className={`pill ${row.in_feed ? "pill-ok" : "pill-off"}`}>
                  {row.in_feed ? (stage === "testi" ? "Mukana testissä" : "Mukana") : row.enabled ? "Ei vielä mukana" : "Ei valittu"}
                </span>
              </div>
              <p className="muted small">
                {rental ? "Vuokrailmoitus" : "Myynti-ilmoitus"}
                {stage !== "tuotanto" && <> · {FEED_LABELS[feed]}-siirto: {STAGE_LABELS[stage].toLowerCase()}</>}
                {row.first_enabled_at && <> · valittu {fmtDate(row.first_enabled_at)}</>}
              </p>
              {row.enabled && row.reason && <p className="small pp-reason">{row.reason}</p>}
              {row.missing.length > 0 && (
                <p className="small pp-missing">
                  Puuttuu: {row.missing.join(", ")}.{" "}
                  <Link to={`/kohteet/${p.id}/${rental && row.missing.includes("vuokra") ? "vuokraus" : "myyntisivu"}`}>Täydennä</Link>
                </p>
              )}
              {row.enabled && (
                <a className="btn btn-small" href={`/api/portals/properties/${p.id}/preview/${feed}`} target="_blank" rel="noreferrer">
                  Näytä mitä lähtee
                </a>
              )}
            </div>
          );
        })}
      </section>
      {!d.has_rental && <p className="muted small">Vuokraoveen ja Oikotien vuokrailmoituksiin tarvitaan vuokrailmoitus. Tee se <Link to={`/kohteet/${p.id}/vuokraus`}>Vuokraus</Link>-välilehdellä.</p>}
      {d.images === 0 && <p className="small pp-warn">Kohteella ei ole kuvia. Lataa kuvat Myyntisivulla. Etuovi suosittelee vähintään 1600 pikselin levyisiä kuvia.</p>}

      <section className="lp-group">
        <h3 className="section-title">Sijainti</h3>
        <div className="lp-grid">
          <EditableField field={{ key: "postal_code", label: "Postinumero", mode: "numeric", placeholder: "40100", hint: "Portaalit näyttävät kohteen kartalla osoitteen ja postinumeron perusteella." }}
            value={p.postal_code} onSave={(v) => save({ postal_code: v as string | null })} />
        </div>
      </section>
      {PORTAL_GROUPS.map((g) => (
        <section key={g} className="lp-group">
          <h3 className="section-title">{g}</h3>
          <div className="lp-grid">
            {PORTAL_FIELDS.filter((f) => f.group === g).map((f) => (
              <PortalInput key={f.key} field={f} value={d.portal_data[f.key]} onSave={(v) => patch({ portal_data: { [f.key]: v } })} />
            ))}
          </div>
        </section>
      ))}
    </div>
  );
}
