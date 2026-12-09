// Kohteet › Julkaisut: kaikki CRM:ssä tehdyt kohteet ja taloyhtiösivut yhdessä listassa
// luonnoksina, ajastettuina ja julkaistuina. Julkaisun ja ajastuksen voi tehdä suoraan tästä.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { fmtDateTime, publishState, toLocalInput } from "../listing";
import { StatusBadge } from ".";
import { statusToSite } from "../../../shared/propertySync";
import type { HousingPage } from "../../../shared/housing";
import type { Property } from "../../../shared/constants";
import "../listing/listing.css";
import "./housing.css";

type State = "luonnos" | "ajastettu" | "julkaistu";
type Item =
  | { kind: "kohde"; key: string; title: string; sub: string; state: State; at: string | null; to: string; p: Property }
  | { kind: "taloyhtio"; key: string; title: string; sub: string; state: State; at: string | null; to: string; h: HousingPage };

const LABEL: Record<State, string> = { luonnos: "Luonnokset", ajastettu: "Ajastetut", julkaistu: "Julkaistut" };

export function PublishingView() {
  const { properties, upsertProperty, toast } = useStore();
  const [pages, setPages] = useState<HousingPage[] | null>(null);
  const [filter, setFilter] = useState<State | "kaikki">("kaikki");
  const [err, setErr] = useState("");
  const load = () => api.get<HousingPage[]>("/housing").then(setPages).catch((e) => setErr((e as Error).message));
  useEffect(() => { load(); }, []);

  const items = useMemo<Item[]>(() => {
    const out: Item[] = [];
    for (const p of properties) {
      const native = !p.site_ref || p.site_ref.startsWith("sheets_crm-");
      if (!native || p.status === "arkisto") continue;
      out.push({ kind: "kohde", key: `k${p.id}`, title: p.title, sub: [p.address, p.city].filter(Boolean).join(", ") || "Osoite puuttuu", state: publishState(p), at: p.publish_at, to: `/kohteet/${p.id}/myyntisivu`, p });
    }
    for (const h of pages ?? []) {
      out.push({ kind: "taloyhtio", key: `t${h.id}`, title: h.title, sub: [h.data?.perus?.virallinen_nimi, h.data?.perus?.kaupunki].filter(Boolean).join(", ") || "/taloyhtiot/" + h.slug + "/", state: h.status, at: h.publish_at, to: `/kohteet/taloyhtiot/${h.id}`, h });
    }
    const rank: Record<State, number> = { ajastettu: 0, luonnos: 1, julkaistu: 2 };
    return out.sort((a, b) => rank[a.state] - rank[b.state] || (a.state === "ajastettu" ? String(a.at).localeCompare(String(b.at)) : a.title.localeCompare(b.title, "fi")));
  }, [properties, pages]);

  const shown = filter === "kaikki" ? items : items.filter((i) => i.state === filter);
  const count = (s: State) => items.filter((i) => i.state === s).length;

  async function setProperty(p: Property, patch: Partial<Property>, msg: string) {
    try { upsertProperty(await api.patch<Property>(`/properties/${p.id}`, patch)); toast(msg); } catch (e) { setErr((e as Error).message); }
  }
  async function setHousing(h: HousingPage, body: Record<string, unknown>, msg: string) {
    try { await api.post(`/housing/${h.id}/publish`, body); toast(msg); load(); } catch (e) { setErr((e as Error).message); }
  }

  return (
    <div className="sl-page hp-page">
      <div className="tabs tabs-scroll">
        <button className={`tab ${filter === "kaikki" ? "tab-active" : ""}`} onClick={() => setFilter("kaikki")}>Kaikki <span className="muted">{items.length}</span></button>
        {(["ajastettu", "luonnos", "julkaistu"] as State[]).map((s) => (
          <button key={s} className={`tab ${filter === s ? "tab-active" : ""}`} onClick={() => setFilter(s)}>{LABEL[s]} <span className="muted">{count(s)}</span></button>
        ))}
      </div>
      <p className="muted small">CRM:ssä luodut kohteet ja taloyhtiösivut. Ajastettu kohde tai sivu tulee asuntokauppa.comiin näkyviin annettuna hetkenä ilman, että kenenkään tarvitsee tehdä mitään. Sivustolta tulleet kohteet (Sheets, Linear) julkaistaan kuten ennenkin.</p>
      {err && <p className="small lp-warn">{err}</p>}
      <ul className="hp-list">
        {shown.map((i) => (
          <li key={i.key} className="pubrow">
            <Link to={i.to} className="hp-item">
              <span className="hp-item-main">
                <b>{i.title}</b>
                <span className="muted small">{i.kind === "kohde" ? "Kohde" : "Taloyhtiösivu"} · {i.sub}</span>
              </span>
              {i.kind === "taloyhtio" ? <StatusBadge p={i.h} /> : (
                <span className="hp-status">
                  <span className={`pub-badge pub-${i.state}`}>{i.state === "luonnos" ? "Luonnos" : i.state === "ajastettu" ? "Ajastettu" : "Julkaistu"}</span>
                  {i.state === "ajastettu" && i.at && <span className="muted small"> {fmtDateTime(i.at)}</span>}
                  {i.state === "julkaistu" && !statusToSite(i.p.status) && <span className="small hp-dirty"> Ei näy, koska tila on {i.p.status}</span>}
                </span>
              )}
            </Link>
            <RowActions item={i}
              publish={() => i.kind === "kohde"
                ? confirm(`Julkaistaanko ${i.title} nyt?`) && setProperty(i.p, { web_published: 1, publish_at: null }, "Kohde julkaistu")
                : confirm(`Julkaistaanko ${i.title} nyt?`) && setHousing(i.h, { mode: "now" }, "Sivu julkaistu")}
              schedule={(iso) => i.kind === "kohde"
                ? setProperty(i.p, { web_published: 1, publish_at: iso }, "Kohde ajastettu")
                : setHousing(i.h, { mode: "schedule", publish_at: iso }, "Sivu ajastettu")}
              draft={() => i.kind === "kohde"
                ? confirm(i.state === "julkaistu" ? `Piilotetaanko ${i.title} sivuilta?` : `Perutaanko ajastus?`) && setProperty(i.p, { web_published: 0, publish_at: null }, "Palautettu luonnokseksi")
                : confirm(i.state === "julkaistu" ? `Piilotetaanko ${i.title} kävijöiltä?` : `Perutaanko ajastus?`) && setHousing(i.h, { mode: "draft" }, "Palautettu luonnokseksi")} />
          </li>
        ))}
        {pages && shown.length === 0 && <li className="muted small">Ei kohteita tässä tilassa.</li>}
      </ul>
    </div>
  );
}

function RowActions({ item, publish, schedule, draft }: { item: Item; publish: () => void; schedule: (iso: string) => void; draft: () => void }) {
  const [open, setOpen] = useState(false);
  const [when, setWhen] = useState(() => toLocalInput(item.at));
  const blocked = item.kind === "kohde" && (!item.p.address || !item.p.city);
  return (
    <div className="pub-actions pubrow-actions">
      {item.state !== "julkaistu" && <button className="btn btn-small" disabled={blocked} title={blocked ? "Osoite tai kaupunki puuttuu" : ""} onClick={publish}>Julkaise nyt</button>}
      {item.state !== "julkaistu" && !open && <button className="btn btn-small" disabled={blocked} onClick={() => setOpen(true)}>{item.state === "ajastettu" ? "Muuta aikaa" : "Ajasta"}</button>}
      {item.state !== "luonnos" && <button className="btn btn-small" onClick={draft}>{item.state === "ajastettu" ? "Peru ajastus" : "Luonnokseksi"}</button>}
      {open && (
        <span className="pub-schedule">
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Julkaisuhetki" />
          <button className="btn btn-primary btn-small" onClick={() => {
            const d = new Date(when);
            if (Number.isNaN(d.getTime()) || d.getTime() < Date.now() + 60_000) { alert("Valitse tuleva päivä ja kellonaika."); return; }
            schedule(d.toISOString()); setOpen(false);
          }}>Ajasta</button>
          <button className="btn btn-small" onClick={() => setOpen(false)}>Peruuta</button>
        </span>
      )}
    </div>
  );
}
