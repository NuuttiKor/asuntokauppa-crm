// Omat kohteet, jotka eivät ole myynnissä eikä myyntiin tuloa tiedetä: vuokrakohteet, Airbnb-asunnot,
// autopaikat ym. Näkyvät Kohteet-sivun omalla "Ei myynnissä" -välilehdellä. Ks. shared/holdings.ts ja worker/holdings.ts.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Icon } from "../../components/icons";
import { Avatar, EmptyState, Modal, PropertyStatusBadge, fmtDate, fmtEur } from "../../components/ui";
import { DEFAULT_HOLDING_USES, HOLDING_LABEL, holdingLabel, type HoldingUse } from "../../../shared/holdings";
import type { Property } from "../../../shared/constants";
import "./holdings.css";

type UseRow = HoldingUse & { count?: number };

// Käyttötapojen lista haetaan kerran ja jaetaan kaikille näkymille.
let cache: UseRow[] | null = null;
const listeners = new Set<(u: UseRow[]) => void>();
async function loadUses(): Promise<UseRow[]> {
  const r = await api.get<{ uses: UseRow[] }>("/holdings/uses");
  cache = r.uses;
  listeners.forEach((l) => l(r.uses));
  return r.uses;
}

export function useHoldingUses() {
  const [uses, setUses] = useState<UseRow[]>(cache ?? DEFAULT_HOLDING_USES);
  useEffect(() => {
    listeners.add(setUses);
    if (!cache) loadUses().catch(() => {});
    return () => { listeners.delete(setUses); };
  }, []);
  return { uses, reload: () => loadUses().catch(() => uses), label: (k: string | null | undefined) => holdingLabel(uses, k) };
}

// ---------------------------------------------------------------------------
// Kohteet › Ei myynnissä
// ---------------------------------------------------------------------------

export function HoldingsList({ q, onNew }: { q: string; onNew: () => void }) {
  const { properties, users } = useStore();
  const { uses, label, reload } = useHoldingUses();
  const [use, setUse] = useState<string>("kaikki");
  const [editing, setEditing] = useState(false);
  const all = useMemo(() => properties.filter((p) => p.holding_use), [properties]);
  useEffect(() => { reload(); }, [all.length]); // määrät ajan tasalle
  const visible = useMemo(() => {
    let l = use === "kaikki" ? all : all.filter((p) => p.holding_use === use);
    if (q.trim()) {
      const s = q.toLowerCase();
      l = l.filter((p) => [p.title, p.address, p.city].some((v) => v?.toLowerCase().includes(s)));
    }
    return [...l].sort((a, b) => (a.holding_use ?? "").localeCompare(b.holding_use ?? "") || a.title.localeCompare(b.title, "fi"));
  }, [all, use, q]);
  const rentSum = visible.reduce((s, p) => s + (p.rent ?? 0), 0);
  const withRent = visible.filter((p) => p.rent).length;

  return (
    <>
      <div className="hd-intro">
        <p>Omat kohteet, jotka eivät ole myynnissä: vuokrakohteet, Airbnb-asunnot, autopaikat ja muut. Ne eivät näy myynnin luvuissa,
          raporteissa, soittolistoilla, ostajaehdotuksissa eikä sivustolla. Kohteen sivulta voit siirtää sen myyntiin, kun aika on.</p>
        <button className="btn btn-small" onClick={() => setEditing(true)}>Muokkaa käyttötapoja</button>
        <button className="btn btn-primary btn-small" onClick={onNew}><Icon name="plus" size={12} />Lisää kohde</button>
      </div>
      <div className="hd-filters" role="tablist" aria-label="Käyttötapa">
        <button className={`hd-filter ${use === "kaikki" ? "hd-filter-active" : ""}`} onClick={() => setUse("kaikki")}>Kaikki {all.length}</button>
        {uses.map((u) => {
          const n = all.filter((p) => p.holding_use === u.key).length;
          return (
            <button key={u.key} className={`hd-filter ${use === u.key ? "hd-filter-active" : ""}`} onClick={() => setUse(u.key)}>
              {u.label} {n}
            </button>
          );
        })}
      </div>
      {visible.length > 0 && (
        <div className="hd-sum">
          <span><b>{visible.length}</b> kohdetta</span>
          {withRent > 0 && <span>Vuokrat yhteensä <b>{fmtEur(rentSum)}/kk</b> ({withRent} kohteelta, joille vuokra on kirjattu)</span>}
        </div>
      )}
      {visible.length === 0 ? (
        <EmptyState title="Ei kohteita">
          {all.length === 0
            ? "Lisää tänne kohteet, jotka eivät ole myynnissä. Voit myös siirtää olemassa olevan kohteen tänne kohteen sivulla: valitse Tila › Ei myynnissä."
            : "Tällä käyttötavalla ei ole kohteita."}
        </EmptyState>
      ) : (
        <div className="cards">
          {visible.map((p) => (
            <Link key={p.id} to={`/kohteet/${p.id}`} className="card">
              {p.image_url && <img className="card-img" src={p.image_url} alt="" loading="lazy" />}
              <div className="card-top">
                <PropertyStatusBadge status={p.status} holding={label(p.holding_use)} />
                <Avatar user={users.find((u) => u.id === p.owner_id)} size={20} />
              </div>
              <div className="card-title">{p.title}</div>
              <div className="card-sub muted">{[p.address, p.city].filter(Boolean).join(", ") || "Osoite puuttuu"}</div>
              <div className="card-facts">
                {p.rooms && <span>{p.rooms}</span>}
                {p.size_m2 != null && <span>{p.size_m2.toLocaleString("fi-FI")} m²</span>}
                {p.rent != null && <span>Vuokra {fmtEur(p.rent)}/kk</span>}
              </div>
              {p.holding_since && <div className="card-foot muted small">Pois myynnistä {fmtDate(p.holding_since)} alkaen</div>}
            </Link>
          ))}
        </div>
      )}
      {editing && <HoldingUsesEditor onClose={() => setEditing(false)} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Käyttötapojen muokkaus
// ---------------------------------------------------------------------------

function HoldingUsesEditor({ onClose }: { onClose: () => void }) {
  const { toast } = useStore();
  const { uses, reload } = useHoldingUses();
  const [rows, setRows] = useState<UseRow[]>(uses.map((u) => ({ ...u })));
  const [saving, setSaving] = useState(false);
  const set = (i: number, label: string) => setRows(rows.map((r, j) => (j === i ? { ...r, label } : r)));
  const save = async () => {
    setSaving(true);
    try {
      await api.post("/holdings/uses", { uses: rows.filter((r) => r.label.trim()).map((r) => ({ key: r.key, label: r.label })) });
      await reload();
      toast("Käyttötavat tallennettu");
      onClose();
    } catch (e) {
      toast((e as Error).message);
      setSaving(false);
    }
  };
  return (
    <Modal title="Käyttötavat" onClose={onClose}>
      <div className="form">
        <p className="muted small">Käyttötapa kertoo, mihin ei myynnissä olevaa kohdetta käytetään. Voit nimetä tavat uudelleen ja lisätä uusia.
          Tavan, jolla on kohteita, voi poistaa vasta kun kohteiden käyttötapa on vaihdettu.</p>
        <div className="hd-uses">
          {rows.map((r, i) => (
            <div key={r.key || `uusi-${i}`} className="hd-use-row">
              <input value={r.label} placeholder="Esim. Varasto" onChange={(e) => set(i, e.target.value)} aria-label="Käyttötavan nimi" />
              <span className="muted small">{r.count ? `${r.count} kohdetta` : ""}</span>
              <button className="icon-btn" disabled={!!r.count} title={r.count ? "Käytössä, ei voi poistaa" : "Poista"}
                onClick={() => setRows(rows.filter((_, j) => j !== i))} aria-label="Poista"><Icon name="close" size={14} /></button>
            </div>
          ))}
        </div>
        <button className="btn btn-small" onClick={() => setRows([...rows, { key: "", label: "" }])}><Icon name="plus" size={12} />Lisää käyttötapa</button>
        <div className="modal-foot">
          <span />
          <button className="btn btn-primary" disabled={saving || !rows.some((r) => r.label.trim())} onClick={save}>Tallenna</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Kohteen sivu
// ---------------------------------------------------------------------------

export const HOLDING_OPTION = "__holding";

/** Tila-valinnan arvo: ei myynnissä oleva kohde näkyy omana vaihtoehtonaan. */
export const statusValue = (p: Pick<Property, "status" | "holding_use">) => (p.holding_use ? HOLDING_OPTION : p.status);

/** Tila-valinnan muutos tallennettavaksi muutokseksi. Palauttaa null, jos käyttäjä perui. */
export function statusPatch(p: Property, value: string, uses: HoldingUse[]): Partial<Property> | null {
  if (value === HOLDING_OPTION) {
    if (p.holding_use) return null;
    const onSite = !!p.web_published && ["markkinoinnissa", "varattu", "myyty"].includes(p.status);
    if (!confirm(`Siirretäänkö kohde pois myynnistä (${HOLDING_LABEL})?\n\nKohde poistuu myynnin luvuista, raporteista, soittolistoilta ja ostajaehdotuksista${onSite ? " sekä asuntokauppa.comista" : ""}. Voit siirtää sen takaisin myyntiin milloin tahansa.`)) return null;
    return { holding_use: uses[0]?.key ?? "muu" };
  }
  if (p.holding_use && !confirm("Siirretäänkö kohde myyntiin? Se tulee takaisin myynnin näkymiin ja raportteihin.")) return null;
  return { status: value as Property["status"] };
}

/** Yleiskuva-välilehden laatikko ei myynnissä olevalle kohteelle (korvaa Verkkosivut-laatikon). */
export function PropertyHoldingBox({ p, save }: { p: Property; save: (patch: Partial<Property>) => void }) {
  const { uses, label } = useHoldingUses();
  return (
    <section className="hd-box">
      <div className="section-head">
        <h3 className="section-title">{HOLDING_LABEL}</h3>
        <PropertyStatusBadge status={p.status} holding={label(p.holding_use)} />
      </div>
      <p>
        Oma kohde, joka ei ole myynnissä{p.holding_since ? ` (${fmtDate(p.holding_since)} alkaen)` : ""}. Se ei näy asuntokauppa.comissa,
        myynnin luvuissa, raporteissa, soittolistoilla eikä ostajaehdotuksissa. Sivuston kohdesynkka ei muuta sen tilaa.
      </p>
      <div className="hd-actions">
        <label className="small">Käyttötapa{" "}
          <select value={p.holding_use ?? ""} onChange={(e) => save({ holding_use: e.target.value })}>
            {uses.map((u) => <option key={u.key} value={u.key}>{u.label}</option>)}
          </select>
        </label>
        <span className="spacer" />
        <button className="btn btn-primary btn-small" onClick={() => {
          if (confirm("Siirretäänkö kohde myyntiin? Se saa tilan Tuleva ja palaa myynnin näkymiin. Julkaisu sivustolle tehdään erikseen.")) save({ status: "tuleva" });
        }}>Siirrä myyntiin</button>
      </div>
    </section>
  );
}
