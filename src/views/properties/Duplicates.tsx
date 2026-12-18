// Tuplakohteet Kohteet-sivun yläosassa (vain ylläpitäjälle), ks. worker/propertyMerge.ts.
// Varmat tuplat yhdistetään myös automaattisesti jokaisen kohdesynkan jälkeen; tästä ne saa yhdistettyä heti.
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { fmtEur } from "../../components/ui";
import { PROPERTY_STATUS_LABELS, type PropertyStatus } from "../../../shared/constants";
import "./duplicates.css";

interface Side { id: number; title: string; address: string | null; city: string | null; status: string; price: number | null; size_m2: number | null; rooms: string | null; on_site: boolean; source: string | null }
interface Pair { keep: Side; drop: Side; sure: boolean; reason: string }

function SideInfo({ s, label }: { s: Side; label: string }) {
  return (
    <div className="dup-side">
      <div className="dup-label">{label}</div>
      <Link to={`/kohteet/${s.id}`} className="dup-title">{s.title}</Link>
      <div className="muted small">{[s.address, s.city].filter(Boolean).join(", ") || "Osoite puuttuu"}</div>
      <div className="small">
        {PROPERTY_STATUS_LABELS[s.status as PropertyStatus] ?? s.status}
        {s.rooms ? ` · ${s.rooms}` : ""}{s.size_m2 != null ? ` · ${s.size_m2.toLocaleString("fi-FI")} m²` : ""}{s.price != null ? ` · ${fmtEur(s.price)}` : ""}
        {" · "}{s.on_site ? "sivustolta" : s.source === "crm" ? "luotu CRM:ssä" : "tuotu taulukosta"}
      </div>
    </div>
  );
}

export function DuplicatesPanel() {
  const { me, reload, toast } = useStore();
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => api.get<Pair[]>("/property-duplicates").then(setPairs).catch(() => {}), []);
  useEffect(() => { if (me?.is_admin) load(); }, [me?.is_admin, load]);
  if (!me?.is_admin || pairs.length === 0) return null;

  const sure = pairs.filter((p) => p.sure);
  const maybe = pairs.filter((p) => !p.sure);
  const run = async (fn: () => Promise<unknown>, msg: string) => {
    setBusy(true);
    try { await fn(); toast(msg); await Promise.all([load(), reload()]); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  return (
    <div className="dup-panel">
      <div className="dup-head">
        <div>
          <strong>Tuplakohteita {pairs.length}</strong>
          <div className="muted small">
            {sure.length > 0 && <>{sure.length} varmaa tuplaa: sama asunto, osoite kirjoitettu eri tavalla. </>}
            {maybe.length > 0 && <>{maybe.length} tarkistettavaa: päätä, onko kyse samasta kohteesta. </>}
            Yhdistäessä sivustolta tuleva kohde jää, ja toisen kohteen liidit, näytöt, kaupat, tehtävät, kommentit ja historia siirtyvät sille.
          </div>
        </div>
        <div className="dup-actions">
          {sure.length > 0 && (
            <button className="btn btn-primary" disabled={busy}
              onClick={() => run(() => api.post("/property-duplicates/merge-sure", {}), `${sure.length} tuplaa yhdistetty`)}>
              Yhdistä varmat ({sure.length})
            </button>
          )}
          <button className="btn" onClick={() => setOpen(!open)}>{open ? "Piilota" : "Näytä parit"}</button>
        </div>
      </div>
      {open && (
        <ul className="dup-list">
          {pairs.map((p) => (
            <li key={`${p.keep.id}-${p.drop.id}`} className={p.sure ? "dup-sure" : ""}>
              <div className="dup-reason small">{p.sure ? "Varma tupla" : "Tarkista"}: {p.reason}</div>
              <div className="dup-sides">
                <SideInfo s={p.keep} label="Jää" />
                <SideInfo s={p.drop} label="Yhdistetään ja poistuu" />
              </div>
              <div className="dup-actions">
                <button className="btn btn-small btn-primary" disabled={busy}
                  onClick={() => run(() => api.post("/property-duplicates/merge", { keep_id: p.keep.id, drop_id: p.drop.id }), "Kohteet yhdistetty")}>
                  Yhdistä
                </button>
                <button className="btn btn-small" disabled={busy}
                  onClick={() => run(() => api.post("/property-duplicates/dismiss", { a_id: p.keep.id, b_id: p.drop.id }), "Merkitty eri kohteiksi")}>
                  Eri kohteet
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
