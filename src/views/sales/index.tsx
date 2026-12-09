// Myynti-sivu: tulos ja ennuste, näytöt, tarjoukset, kaupat ja kohteiden asiakirjat.
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { Icon } from "../../components/icons";
import { EmptyState, fmtDate, fmtEur } from "../../components/ui";
import { useApiData } from "../../leadsStore";
import { AlertsTab } from "../alerts";
import { DEAL_STATUSES, DEAL_STATUS_LABELS, type Deal, type DealStatus, type Offer, type SalesSummary, type Showing } from "../../../shared/sales";
import { DealModal, DealRow, OfferModal, OfferRow, ShowingModal, todayIso } from "./common";
import { ShowingCard } from "./PropertySales";
import { BuyersTab } from "./Buyers";
import { RemindersTab } from "./Suggestions";
import { CallListsTab } from "./CallLists";

export { PropertySales } from "./PropertySales";
export { PropertyDrive } from "./PropertyDrive";
export { SalesReminders } from "./Suggestions";
export { CallListsHome, PropertyCallList } from "./CallLists";
export { BuyerProfileBox, MatchingProperties, PersonSales } from "./PersonSales";

const TABS = [
  { key: "", label: "Tulos ja ennuste" },
  { key: "muistutukset", label: "Muistutukset" },
  { key: "soittolista", label: "Soittolista" },
  { key: "naytot", label: "Näytöt" },
  { key: "tarjoukset", label: "Tarjoukset" },
  { key: "kaupat", label: "Kaupat" },
  { key: "ostajat", label: "Ostajat" },
  { key: "hakuvahdit", label: "Hakuvahdit" },
  { key: "asiakirjat", label: "Asiakirjat" },
] as const;

const MONTHS = ["tammi", "helmi", "maalis", "huhti", "touko", "kesä", "heinä", "elo", "syys", "loka", "marras", "joulu"];
const SHORT = ["tammi", "helmi", "maalis", "huhti", "touko", "kesä", "heinä", "elo", "syys", "loka", "marras", "joulu"];
const monthLabel = (ym: string, short = false) => {
  const i = Number(ym.slice(5, 7)) - 1;
  return short ? SHORT[i] : `${MONTHS[i]}kuu ${ym.slice(0, 4)}`;
};
const pctChange = (a: number, b: number) => (b ? Math.round(((a - b) / b) * 100) : null);

export function SalesView({ tab }: { tab: string }) {
  const { navigate } = useRouter();
  const current = TABS.find((t) => t.key === tab) ?? TABS[0];
  return (
    <>
      <header className="page-head">
        <h1>Myynti</h1>
        <div className="tabs tabs-scroll">
          {TABS.map((t) => (
            <button key={t.key} className={`tab ${current.key === t.key ? "tab-active" : ""}`}
              onClick={() => navigate(t.key ? `/myynti/${t.key}` : "/myynti")}>{t.label}</button>
          ))}
        </div>
      </header>
      <div className="sl-page">
        {current.key === "" && <ResultTab />}
        {current.key === "muistutukset" && <RemindersTab />}
        {current.key === "soittolista" && <CallListsTab />}
        {current.key === "naytot" && <ShowingsTab />}
        {current.key === "tarjoukset" && <OffersTab />}
        {current.key === "kaupat" && <DealsTab />}
        {current.key === "ostajat" && <BuyersTab />}
        {current.key === "hakuvahdit" && <AlertsTab />}
        {current.key === "asiakirjat" && <DocumentsTab />}
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Tulos ja ennuste
// ---------------------------------------------------------------------------

function Kpi({ value, label, delta }: { value: string; label: string; delta?: number | null }) {
  return (
    <div className="sl-kpi">
      <span className="sl-kpi-num">{value}</span>
      <span className="muted small">{label}</span>
      {delta != null && <span className={`sl-delta ${delta >= 0 ? "sl-up" : "sl-down"}`}>{delta >= 0 ? "▲" : "▼"} {Math.abs(delta)} % viime vuoteen</span>}
    </div>
  );
}

function ResultTab() {
  const { userName, me, toast } = useStore();
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const { data, reload } = useApiData<SalesSummary>(`/sales/summary?year=${year}`);
  const [deal, setDeal] = useState<Partial<Deal> | null>(null);
  const [openMonth, setOpenMonth] = useState<string | null>(null);
  if (!data) return <div className="muted sl-pad">Ladataan…</div>;
  const maxMonth = Math.max(1, ...data.months.map((m) => m.commission));
  const maxFc = Math.max(1, ...data.forecast.map((f) => f.commission));
  const fcTotal = data.forecast.reduce((s, f) => s + f.weighted, 0);
  const canManage = !!me?.is_admin || me?.role === "johto";

  const recordFrom = async (u: SalesSummary["unrecorded"][number]) => {
    if (u.contract_id) {
      try {
        const p = await api.get<Partial<Deal>>(`/sales/contract-prefill/${u.contract_id}`);
        setDeal({ ...p, status: "toteutunut", contract_id: u.contract_id });
      } catch (e) { toast((e as Error).message); }
    } else setDeal({ property_id: u.property_id, status: "toteutunut" });
  };
  const setPct = async () => {
    const v = window.prompt("Oletuspalkkio prosentteina velattomasta hinnasta (alv 0 %):", String(data.default_commission_pct).replace(".", ","));
    if (v === null) return;
    try { await api.patch("/sales/settings", { default_commission_pct: v }); toast("Oletuspalkkio tallennettu"); reload(); }
    catch (e) { toast((e as Error).message); }
  };

  return (
    <>
      <div className="sl-toolbar">
        <div className="tabs">
          {[thisYear - 1, thisYear].map((y) => <button key={y} className={`tab ${y === year ? "tab-active" : ""}`} onClick={() => setYear(y)}>{y}</button>)}
        </div>
        <span className="spacer" />
        <button className="btn btn-small" onClick={() => setDeal({ status: "toteutunut" })}><Icon name="plus" size={12} />Kirjaa kauppa</button>
      </div>

      {data.unrecorded.length > 0 && (
        <div className="sl-alerts">
          {data.unrecorded.map((u, i) => (
            <div key={i} className="sl-alert">
              <span className="sl-alert-dot" />
              <span><Link to={u.property_id ? `/kohteet/${u.property_id}` : `/kauppakirjat/${u.contract_id}`} className="sl-link">{u.title}</Link>: {u.reason}.</span>
              <button className="btn btn-small" onClick={() => recordFrom(u)}>Kirjaa kauppa</button>
            </div>
          ))}
        </div>
      )}

      <div className="sl-kpis">
        <Kpi value={String(data.ytd.deals)} label={`kauppaa ${year}`} delta={year === thisYear ? pctChange(data.ytd.deals, data.prev_ytd.deals) : null} />
        <Kpi value={fmtEur(data.ytd.commission)} label="palkkiot (alv 0 %)" delta={year === thisYear ? pctChange(data.ytd.commission, data.prev_ytd.commission) : null} />
        <Kpi value={fmtEur(data.ytd.volume)} label="myyty yhteensä (velaton)" />
        <Kpi value={data.ytd.avg_days != null ? `${data.ytd.avg_days} pv` : "–"} label="keskimääräinen myyntiaika" />
        <Kpi value={data.ytd.avg_price_ratio != null ? `${(data.ytd.avg_price_ratio * 100).toLocaleString("fi-FI", { maximumFractionDigits: 1 })} %` : "–"} label="toteutunut hinta pyynnöstä" />
      </div>
      {year === thisYear && <p className="muted small sl-pad-x">Vertailu: viime vuonna samaan päivään mennessä {data.prev_ytd.deals} kauppaa ja {fmtEur(data.prev_ytd.commission)} palkkioita.</p>}

      <div className="sl-two">
        <section className="sl-box">
          <h3 className="section-title">Palkkiot kuukausittain {year}</h3>
          <div className="sl-chart" role="img" aria-label="Palkkiot kuukausittain">
            {data.months.map((m) => (
              <div key={m.month} className="sl-col" title={`${monthLabel(m.month)}: ${m.deals} kauppaa, ${fmtEur(m.commission)}`}>
                <span className="sl-col-val">{m.commission ? `${Math.round(m.commission / 1000)}k` : ""}</span>
                <span className="sl-col-bar" style={{ height: `${(m.commission / maxMonth) * 100}%` }} />
                <span className="sl-col-label">{Number(m.month.slice(5, 7))}</span>
              </div>
            ))}
          </div>
        </section>

        <section className="sl-box">
          <div className="section-head">
            <h3 className="section-title">Ennuste 6 kk · {fmtEur(fcTotal)}</h3>
            <span className="muted small">painotettu todennäköisyydellä</span>
          </div>
          <div className="sl-chart" role="img" aria-label="Palkkioennuste">
            {data.forecast.map((f) => (
              <button key={f.month} className={`sl-col sl-col-btn ${openMonth === f.month ? "sl-col-on" : ""}`} onClick={() => setOpenMonth(openMonth === f.month ? null : f.month)}
                title={`${monthLabel(f.month)}: ${f.deals} kauppaa, odotus ${fmtEur(f.weighted)}, jos kaikki toteutuvat ${fmtEur(f.commission)}`}>
                <span className="sl-col-val">{f.weighted ? `${Math.round(f.weighted / 1000)}k` : ""}</span>
                <span className="sl-col-stack" style={{ height: `${(f.commission / maxFc) * 100}%` }}>
                  <span className="sl-col-bar" style={{ height: f.commission ? `${(f.weighted / f.commission) * 100}%` : 0 }} />
                </span>
                <span className="sl-col-label">{monthLabel(f.month, true)}</span>
              </button>
            ))}
          </div>
          <p className="muted small">Tumma osa = odotettu palkkio, vaalea = jos kaikki toteutuvat. Napauta kuukautta nähdäksesi kohteet.</p>
          {openMonth && (
            <ul className="sl-fc-items">
              {data.forecast.find((f) => f.month === openMonth)!.items.map((it) => (
                <li key={`${it.kind}${it.id}`}>
                  <Link to={it.kind === "property" ? `/kohteet/${it.id}` : "/myynti/kaupat"} className="sl-link">{it.title}</Link>
                  <span className="muted small">{it.kind === "property" ? `arvio (${it.status})` : DEAL_STATUS_LABELS[it.status as DealStatus]} · {it.probability} %</span>
                  <span className="sl-num">{fmtEur(it.commission)}</span>
                </li>
              ))}
              {!data.forecast.find((f) => f.month === openMonth)!.items.length && <li className="muted small">Ei ennustettuja kauppoja.</li>}
            </ul>
          )}
        </section>
      </div>

      <div className="sl-two">
        <section className="sl-box">
          <h3 className="section-title">Myyjittäin {year}</h3>
          {data.owners.length ? (
            <table className="sl-table">
              <thead><tr><th>Myyjä</th><th>Kauppoja</th><th>Palkkiot</th><th className="hide-mobile">Myyntiaika</th></tr></thead>
              <tbody>{data.owners.map((o) => (
                <tr key={o.owner_id ?? 0}><td>{o.owner_id ? userName(o.owner_id) : "Ei myyjää"}</td><td>{o.deals}</td><td>{fmtEur(o.commission)}</td><td className="hide-mobile">{o.avg_days != null ? `${o.avg_days} pv` : "–"}</td></tr>
              ))}</tbody>
            </table>
          ) : <div className="muted small">Ei toteutuneita kauppoja tänä vuonna.</div>}
        </section>
        <section className="sl-box">
          <h3 className="section-title">Myyntiputki nyt</h3>
          <div className="sl-stats">
            <div><span className="sl-stat-num">{data.pipeline.upcoming_showings}</span><span className="muted small">tulevaa näyttöä</span></div>
            <div><span className="sl-stat-num">{data.pipeline.open_offers}</span><span className="muted small">avointa tarjousta</span></div>
            <div><span className="sl-stat-num">{data.pipeline.agreed}</span><span className="muted small">sovittua kauppaa</span></div>
            <div><span className="sl-stat-num">{fmtEur(data.pipeline.agreed_commission)}</span><span className="muted small">sovittujen palkkiot</span></div>
          </div>
          <p className="muted small">
            Oletuspalkkio {String(data.default_commission_pct).replace(".", ",")} % velattomasta hinnasta, jos kaupalle ei ole kirjattu omaa palkkiota.
            {canManage && <> <button className="link-btn" onClick={setPct}>Muuta</button></>}
          </p>
        </section>
      </div>
      {deal && <DealModal defaults={deal} onClose={() => setDeal(null)} onSaved={reload} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Näytöt
// ---------------------------------------------------------------------------

function ShowingsTab() {
  const from = new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10);
  const { data, reload } = useApiData<Showing[]>(`/sales/showings?from=${from}&order=asc`);
  const [adding, setAdding] = useState(false);
  const list = data ?? [];
  const t = todayIso();
  const upcoming = list.filter((s) => s.date >= t && s.status !== "peruttu");
  const todo = list.filter((s) => s.date < t && s.status === "suunniteltu");
  const past = list.filter((s) => s.date < t && s.status !== "suunniteltu").reverse();
  return (
    <>
      <div className="sl-toolbar">
        <span className="muted small">Näytöt näkyvät myös markkinoinnin kalenterissa.</span>
        <span className="spacer" />
        <button className="btn btn-small btn-primary" onClick={() => setAdding(true)}><Icon name="plus" size={12} />Uusi näyttö</button>
      </div>
      {todo.length > 0 && <Group title={`Kirjaa kävijät ja palautteet (${todo.length})`}>{todo.map((s) => <ShowingCard key={s.id} s={s} showProperty onChange={reload} />)}</Group>}
      <Group title={`Tulossa (${upcoming.length})`}>
        {upcoming.length ? upcoming.map((s) => <ShowingCard key={s.id} s={s} showProperty onChange={reload} />) : <div className="muted small">Ei tulevia näyttöjä.</div>}
      </Group>
      {past.length > 0 && <Group title="Viimeiset 30 päivää">{past.map((s) => <ShowingCard key={s.id} s={s} showProperty onChange={reload} />)}</Group>}
      {adding && <ShowingModal onClose={() => setAdding(false)} onSaved={reload} />}
    </>
  );
}

function Group({ title, children }: { title: string; children: React.ReactNode }) {
  return <section className="sl-group"><h3 className="section-title">{title}</h3><div className="sl-group-body">{children}</div></section>;
}

// ---------------------------------------------------------------------------
// Tarjoukset
// ---------------------------------------------------------------------------

function OffersTab() {
  const { data, reload } = useApiData<Offer[]>("/sales/offers");
  const [offer, setOffer] = useState<Offer | "new" | null>(null);
  const [deal, setDeal] = useState<Deal | null>(null);
  const list = data ?? [];
  const open = list.filter((o) => o.status === "jatetty" || o.status === "vastatarjous");
  const closed = list.filter((o) => !open.includes(o)).slice(0, 40);
  const expiring = open.filter((o) => o.valid_until && o.valid_until <= new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10));
  return (
    <>
      <div className="sl-toolbar">
        <span className="muted small">{open.length} avointa tarjousta{expiring.length ? `, joista ${expiring.length} umpeutuu kahden päivän sisällä` : ""}.</span>
        <span className="spacer" />
        <button className="btn btn-small btn-primary" onClick={() => setOffer("new")}><Icon name="plus" size={12} />Kirjaa tarjous</button>
      </div>
      <Group title="Avoimet">
        {open.length ? <div className="sl-rows">{open.map((o) => <OfferRow key={o.id} o={o} showProperty onOpen={() => setOffer(o)} />)}</div> : <div className="muted small">Ei avoimia tarjouksia.</div>}
      </Group>
      {closed.length > 0 && <Group title="Käsitellyt"><div className="sl-rows">{closed.map((o) => <OfferRow key={o.id} o={o} showProperty onOpen={() => setOffer(o)} />)}</div></Group>}
      {offer && <OfferModal offer={offer === "new" ? null : offer} onClose={() => setOffer(null)} onSaved={(r) => { reload(); if (r.deal) setDeal(r.deal); }} />}
      {deal && <DealModal deal={deal} onClose={() => setDeal(null)} onSaved={reload} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Kaupat
// ---------------------------------------------------------------------------

function DealsTab() {
  const [status, setStatus] = useState<DealStatus | "">("");
  const { data, reload } = useApiData<Deal[]>(`/sales/deals${status ? `?status=${status}` : ""}`);
  const [deal, setDeal] = useState<Deal | "new" | null>(null);
  return (
    <>
      <div className="sl-toolbar">
        <div className="tabs tabs-scroll">
          <button className={`tab ${status === "" ? "tab-active" : ""}`} onClick={() => setStatus("")}>Kaikki</button>
          {DEAL_STATUSES.map((s) => <button key={s} className={`tab ${status === s ? "tab-active" : ""}`} onClick={() => setStatus(s)}>{DEAL_STATUS_LABELS[s]}</button>)}
        </div>
        <span className="spacer" />
        <button className="btn btn-small btn-primary" onClick={() => setDeal("new")}><Icon name="plus" size={12} />Kirjaa kauppa</button>
      </div>
      {data && data.length ? (
        <div className="sl-rows sl-pad-x">{data.map((d) => <DealRow key={d.id} d={d} onOpen={() => setDeal(d)} />)}</div>
      ) : data ? (
        <EmptyState title="Ei kauppoja">Kirjaa toteutunut kauppa tai ennuste tulevasta kaupasta. Hyväksytyistä tarjouksista syntyy sovittu kauppa automaattisesti.</EmptyState>
      ) : null}
      {deal && <DealModal deal={deal === "new" ? null : deal} onClose={() => setDeal(null)} onSaved={reload} />}
    </>
  );
}

// ---------------------------------------------------------------------------
// Asiakirjat ja Drive-yhteys
// ---------------------------------------------------------------------------

type Overview = {
  configured: boolean; service_email: string | null; root_url: string | null;
  properties: { id: number; title: string; status: string; has_folder: boolean; synced_at: string | null; error: string | null; images: number; documents: number; missing: string[]; old: string[] }[];
};

function DocumentsTab() {
  const { me, toast } = useStore();
  const { data, reload } = useApiData<Overview>("/sales/drive/overview");
  const [busy, setBusy] = useState(false);
  if (!data) return <div className="muted sl-pad">Ladataan…</div>;
  const syncAll = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ synced: number; found: number; not_found: number; errors: string[] }>("/sales/drive/sync-all", {});
      const parts = [`Päivitetty ${r.synced} kohdetta`];
      if (r.found) parts.push(`${r.found} kansiota löytyi osoitteella`);
      if (r.not_found) parts.push(`${r.not_found} kohteelle ei löytynyt kansiota`);
      toast(r.errors.length ? `${parts.join(", ")}. Virhe: ${r.errors[0]}` : parts.join(", "));
      reload();
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  const withIssues = data.properties.filter((p) => p.missing.length || p.old.length || !p.has_folder || p.error);
  return (
    <>
      {!data.configured && (me?.is_admin ? <DriveSetup /> : <p className="sl-note sl-pad-x">Drive-yhteyttä ei ole vielä otettu käyttöön. Ylläpitäjä näkee ohjeet tällä sivulla.</p>)}
      {data.configured && (
        <div className="sl-toolbar">
          <span className="muted small">Drive-yhteys toimii. CRM:n osoite: <code>{data.service_email}</code></span>
          <span className="spacer" />
          <button className="btn btn-small" onClick={syncAll} disabled={busy}>{busy ? "Haetaan…" : "Tarkista kaikki kohteet"}</button>
        </div>
      )}
      {data.configured && <DriveRoot rootUrl={data.root_url} serviceEmail={data.service_email} canEdit={!!me?.is_admin || me?.role === "johto"} onSaved={reload} />}
      <Group title={`Aktiiviset kohteet (${data.properties.length}), joista ${withIssues.length} vaatii huomiota`}>
        <table className="sl-table">
          <thead><tr><th>Kohde</th><th className="hide-mobile">Kuvia</th><th>Puuttuu</th></tr></thead>
          <tbody>
            {data.properties.map((p) => (
              <tr key={p.id}>
                <td><Link to={`/kohteet/${p.id}`} className="sl-link">{p.title}</Link><div className="muted small">{p.status}{p.synced_at ? ` · tarkistettu ${fmtDate(p.synced_at)}` : ""}</div></td>
                <td className="hide-mobile">{p.has_folder ? p.images : "–"}</td>
                <td>
                  {!p.has_folder && !p.error && <span className="sl-miss">Drive-kansion linkki puuttuu</span>}
                  {p.error && <span className="sl-miss">{p.error}</span>}
                  {p.missing.length > 0 && <span>{p.missing.join(", ")}</span>}
                  {p.old.length > 0 && <span className="sl-miss"> Vanha: {p.old.join(", ")}</span>}
                  {p.has_folder && !p.error && !p.missing.length && !p.old.length && <span className="sl-ok-pill">Kunnossa</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Group>
    </>
  );
}

/** Kohteiden Drive-pääkansio: CRM etsii jokaisen kohteen kansion sen alta osoitteella, kuten sivusto. */
function DriveRoot({ rootUrl, serviceEmail, canEdit, onSaved }: { rootUrl: string | null; serviceEmail: string | null; canEdit: boolean; onSaved: () => void }) {
  const { toast } = useStore();
  const [url, setUrl] = useState(rootUrl ?? "");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      const r = await api.post<{ root_url: string | null; folders: number }>("/sales/drive/root", { url });
      toast(r.root_url ? `Pääkansio toimii: ${r.folders} kansiota löytyi. Paina vielä Tarkista kaikki kohteet.` : "Pääkansio poistettu");
      onSaved();
    } catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };
  return (
    <section className="sl-box sl-pad-x">
      <h3 className="section-title">Kohteiden pääkansio Drivessä</h3>
      <p className="small">
        CRM etsii jokaisen kohteen kansion pääkansiosta osoitteen perusteella samalla tavalla kuin sivusto: pääkansio › taloyhtiö tai asunto › kuvat ja asiakirjat.
        Löydetty kansio liitetään kohteelle automaattisesti. Käytä samaa linkkiä kuin sivuston lisäosan asetuksissa (AK Unified › Drive-pääkansio).
      </p>
      {serviceEmail && <p className="small">Jaa pääkansio Drivessä osoitteelle <code>{serviceEmail}</code> oikeudella <b>Lukija</b>. Jako koskee kaikkia sen alla olevia kansioita.</p>}
      {canEdit ? (
        <div className="sl-toolbar">
          <input type="url" placeholder="https://drive.google.com/drive/folders/…" value={url} onChange={(e) => setUrl(e.target.value)} style={{ flex: 1, minWidth: 0 }} />
          <button className="btn btn-small btn-primary" onClick={save} disabled={busy}>{busy ? "Testataan…" : "Tallenna ja testaa"}</button>
        </div>
      ) : (
        <p className="muted small">{rootUrl ? <a className="sl-link" href={rootUrl} target="_blank" rel="noreferrer">Avaa pääkansio</a> : "Pääkansiota ei ole asetettu. Pyydä johtoa tai ylläpitäjää asettamaan se."}</p>
      )}
    </section>
  );
}

function DriveSetup() {
  return (
    <section className="sl-box sl-setup sl-pad-x">
      <h3 className="section-title">Ota Drive-yhteys käyttöön (kerran, noin 15 minuuttia)</h3>
      <p className="small">CRM tarvitsee lukuoikeuden kohteiden Drive-kansioihin. Se saa oman Google-tunnuksen (palvelutili), jolle jaat kohteiden pääkansion. CRM ei voi muuttaa tai poistaa tiedostoja.</p>
      <ol className="small">
        <li>Avaa <a className="sl-link" href="https://console.cloud.google.com/projectcreate" target="_blank" rel="noreferrer">Google Cloud Console</a> samalla Google-tunnuksella, jolla Drive on. Luo projekti nimellä <b>Asuntokauppa CRM</b>.</li>
        <li>Avaa <a className="sl-link" href="https://console.cloud.google.com/apis/library/drive.googleapis.com" target="_blank" rel="noreferrer">Google Drive API</a> ja paina <b>Enable</b>.</li>
        <li>Avaa <a className="sl-link" href="https://console.cloud.google.com/iam-admin/serviceaccounts/create" target="_blank" rel="noreferrer">Create service account</a>. Nimeksi <b>crm-drive</b>, paina <b>Create and continue</b> ja sitten <b>Done</b> (rooleja ei tarvita).</li>
        <li>Avaa juuri luotu tili, välilehti <b>Keys</b> → <b>Add key</b> → <b>Create new key</b> → <b>JSON</b>. Kone lataa tiedoston.</li>
        <li>Cloudflaressa: Workers & Pages → <b>asuntokauppa-crm</b> → <b>Settings</b> → ylimpänä <b>Variables and Secrets</b> → <b>Add</b>. Tyyppi <b>Secret</b>, nimi <code>GOOGLE_SERVICE_ACCOUNT_JSON</code>, arvoksi koko ladatun tiedoston sisältö. Paina <b>Deploy</b>. (Ei Build-osion muuttujiin.)</li>
        <li>Drivessä: kohteiden pääkansio → <b>Jaa</b> → lisää palvelutilin osoite (muotoa <code>crm-drive@…iam.gserviceaccount.com</code>, löytyy JSON-tiedostosta kohdasta client_email) → oikeus <b>Lukija</b>.</li>
        <li>Palaa tälle sivulle ja paina <b>Tarkista kaikki kohteet</b>.</li>
      </ol>
      <p className="muted small">Jos kohteet ovat jaetulla Drivellä (Shared drive), lisää palvelutili sen jäseneksi roolilla Lukija.</p>
    </section>
  );
}
