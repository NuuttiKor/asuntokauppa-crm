import { useMemo, useState } from "react";
import { useStore } from "../store";
import { Link } from "../router";
import { Icon } from "../components/icons";
import { Avatar, EmptyState, PropertyStatusBadge, fmtEur } from "../components/ui";
import { PROPERTY_STATUSES, PROPERTY_STATUS_LABELS, type PropertyStatus } from "../../shared/constants";

export function PropertiesView({ onNew }: { onNew: () => void }) {
  const { properties, users } = useStore();
  const [status, setStatus] = useState<PropertyStatus | "kaikki">("kaikki");
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"oletus" | "katsotuimmat">("oletus");
  const visible = useMemo(() => {
    let l = properties;
    if (status === "kaikki") l = l.filter((p) => p.status !== "arkisto");
    else l = l.filter((p) => p.status === status);
    if (q.trim()) {
      const s = q.toLowerCase();
      l = l.filter((p) => [p.title, p.address, p.city].some((v) => v?.toLowerCase().includes(s)));
    }
    if (sort === "katsotuimmat") l = [...l].sort((a, b) => (b.views_7d ?? 0) - (a.views_7d ?? 0));
    return l;
  }, [properties, status, q, sort]);
  const count = (s: PropertyStatus) => properties.filter((p) => p.status === s).length;

  return (
    <>
      <header className="page-head">
        <h1>Kohteet</h1>
        <div className="tabs tabs-scroll">
          <button className={`tab ${status === "kaikki" ? "tab-active" : ""}`} onClick={() => setStatus("kaikki")}>Kaikki</button>
          {PROPERTY_STATUSES.map((s) => (
            <button key={s} className={`tab ${status === s ? "tab-active" : ""}`} onClick={() => setStatus(s)}>
              {PROPERTY_STATUS_LABELS[s]} <span className="muted">{count(s)}</span>
            </button>
          ))}
        </div>
        <select className="chip-select" value={sort} onChange={(e) => setSort(e.target.value as "oletus" | "katsotuimmat")} aria-label="Järjestys">
          <option value="oletus">Järjestys: uusimmat</option>
          <option value="katsotuimmat">Katsotuimmat 7 pv</option>
        </select>
        <input className="search hide-mobile" placeholder="Hae osoitteella…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary hide-mobile" onClick={onNew}><Icon name="plus" size={14} />Uusi kohde</button>
      </header>
      {visible.length === 0 ? (
        <EmptyState title="Ei kohteita">Sivuston kohteet tulevat tänne automaattisesti, kun WordPress-lisäosan CRM-silta on päällä. Voit myös lisätä kohteen +-painikkeella.</EmptyState>
      ) : (
        <div className="cards">
          {visible.map((p) => (
            <Link key={p.id} to={`/kohteet/${p.id}`} className="card">
              {p.image_url && <img className="card-img" src={p.image_url} alt="" loading="lazy" />}
              <div className="card-top">
                <PropertyStatusBadge status={p.status} />
                <Avatar user={users.find((u) => u.id === p.owner_id)} size={20} />
              </div>
              <div className="card-title">{p.title}</div>
              <div className="card-sub muted">{[p.address, p.city].filter(Boolean).join(", ") || "Osoite puuttuu"}</div>
              <div className="card-facts">
                {p.rooms && <span>{p.rooms}</span>}
                {p.size_m2 != null && <span>{p.size_m2.toLocaleString("fi-FI")} m²</span>}
                <span>{fmtEur(p.price)}</span>
              </div>
              <div className="card-foot">
                <span className="stat" title="Katselukerrat yhteensä / viim. 7 pv">
                  <Icon name="eye" size={14} />{(p.views_total ?? 0).toLocaleString("fi-FI")}
                  <span className="muted">· {p.views_7d ?? 0} / 7 pv</span>
                </span>
                {!!p.open_issues && <span className="stat"><Icon name="issues" size={14} />{p.open_issues}</span>}
                {!!p.web_published && <span className="stat muted" title="Näkyy asuntokauppa.comissa">verkossa</span>}
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}
