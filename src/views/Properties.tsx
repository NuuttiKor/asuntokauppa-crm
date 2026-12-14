import { Fragment, useEffect, useMemo, useRef, useState } from "react";
import { useStore } from "../store";
import { Link } from "../router";
import { Icon } from "../components/icons";
import { Avatar, EmptyState, PropertyStatusBadge, fmtEur } from "../components/ui";
import { PROPERTY_STATUSES, PROPERTY_STATUS_LABELS, type PropertyStatus } from "../../shared/constants";
import { HOLDING_LABEL } from "../../shared/holdings";
import { HoldingsList } from "./holdings";
import { NewPropertyModal } from "../components/NewProperty";
import { DuplicatesPanel } from "./properties/Duplicates";

// "Ei myynnissä" -välilehti: omat kohteet, jotka eivät ole myynnissä (vuokrakohteet, autopaikat ym.).
// Osoite /kohteet#ei-myynnissa avaa sen suoraan.
const HOLDING_TAB = "ei-myynnissa";
type Tab = PropertyStatus | "kaikki" | typeof HOLDING_TAB;

export function PropertiesView({ onNew }: { onNew: () => void }) {
  const { properties, users } = useStore();
  const [status, setStatusState] = useState<Tab>(() => (window.location.hash === `#${HOLDING_TAB}` ? HOLDING_TAB : "kaikki"));
  const [newHolding, setNewHolding] = useState(false);
  const setStatus = (t: Tab) => {
    setStatusState(t);
    history.replaceState(history.state, "", t === HOLDING_TAB ? `#${HOLDING_TAB}` : window.location.pathname);
  };
  const [q, setQ] = useState("");
  const [sort, setSort] = useState<"oletus" | "katsotuimmat">("oletus");
  const visible = useMemo(() => {
    // Ei myynnissä olevat omat kohteet näkyvät vain omalla välilehdellään.
    let l = properties.filter((p) => !p.holding_use);
    if (status === HOLDING_TAB) l = [];
    else if (status === "kaikki") l = l.filter((p) => p.status !== "arkisto");
    else l = l.filter((p) => p.status === status);
    if (q.trim()) {
      const s = q.toLowerCase();
      l = l.filter((p) => [p.title, p.address, p.city].some((v) => v?.toLowerCase().includes(s)));
    }
    if (sort === "katsotuimmat") l = [...l].sort((a, b) => (b.views_7d ?? 0) - (a.views_7d ?? 0));
    return l;
  }, [properties, status, q, sort]);
  const count = (s: PropertyStatus) => properties.filter((p) => p.status === s && !p.holding_use).length;
  const holdingCount = properties.filter((p) => p.holding_use).length;
  // Puhelimella välilehtirivi vierii: valittu välilehti näkyviin (esim. suora linkki Ei myynnissä -osioon).
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    tabsRef.current?.querySelector(".tab-active")?.scrollIntoView({ block: "nearest", inline: "center" });
  }, [status]);

  return (
    <>
      <header className="page-head">
        <h1>Kohteet</h1>
        <div className="tabs tabs-scroll" ref={tabsRef}>
          <button className={`tab ${status === "kaikki" ? "tab-active" : ""}`} onClick={() => setStatus("kaikki")}>Kaikki</button>
          {PROPERTY_STATUSES.map((s) => (<Fragment key={s}>
            {s === "arkisto" && (
              <button className={`tab ${status === HOLDING_TAB ? "tab-active" : ""}`} onClick={() => setStatus(HOLDING_TAB)}>
                {HOLDING_LABEL} <span className="muted">{holdingCount}</span>
              </button>
            )}
            <button className={`tab ${status === s ? "tab-active" : ""}`} onClick={() => setStatus(s)}>
              {PROPERTY_STATUS_LABELS[s]} <span className="muted">{count(s)}</span>
            </button>
          </Fragment>))}
        </div>
        {status !== HOLDING_TAB && <select className="chip-select" value={sort} onChange={(e) => setSort(e.target.value as "oletus" | "katsotuimmat")} aria-label="Järjestys">
          <option value="oletus">Järjestys: uusimmat</option>
          <option value="katsotuimmat">Katsotuimmat 7 pv</option>
        </select>}
        <input className="search hide-mobile" placeholder="Hae osoitteella…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary hide-mobile" onClick={status === HOLDING_TAB ? () => setNewHolding(true) : onNew}><Icon name="plus" size={14} />Uusi kohde</button>
      </header>
      <DuplicatesPanel />
      {status === HOLDING_TAB ? (
        <HoldingsList q={q} onNew={() => setNewHolding(true)} />
      ) : visible.length === 0 ? (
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
      {newHolding && <NewPropertyModal holding onClose={() => setNewHolding(false)} />}
    </>
  );
}
