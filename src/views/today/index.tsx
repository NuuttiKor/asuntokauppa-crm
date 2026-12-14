// Tänään: kaikki tehtävä työ yhdessä paikassa. Kärjessä Päivän parhaat soitot (src/views/smart). Työlista kokoaa puhelut, uudet yhteydenotot, sovitut
// yhteydenotot, näytöt, muistutukset, soittolistat ja tehtävät kiireellisimmät ensin. Välilehdillä
// ovat koko listat (muistutukset, soittolistat, näytöt ja tarjoukset).
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { SectionShell } from "../../components/SectionShell";
import { fmtDate } from "../../components/ui";
import { bumpLeads, useApiData, useCallsCount, type CallItem, type LeadItem } from "../../leadsStore";
import { IssueList } from "../Issues";
import { HotLeads } from "../leads/HotLeads";
import { LeadMiniRow } from "../leads/common";
import { CallCard, HandleCallModal } from "../leads/CallsView";
import { CallListsHome, SalesReminders } from "../sales";
import { OffersTab, ShowingsTab } from "../sales/index";
import { ShowingCard } from "../sales/PropertySales";
import { RemindersTab } from "../sales/Suggestions";
import { CallListsTab } from "../sales/CallLists";
import { SlowSellers } from "../profit";
import { todayIso } from "../sales/common";
import { BestCallsHome, BestCallsTab } from "../smart";
import type { Offer, Showing } from "../../../shared/sales";

export type Scope = "me" | "all";
const SCOPE_KEY = "tanaan.scope";
function readScope(): Scope {
  try { return localStorage.getItem(SCOPE_KEY) === "all" ? "all" : "me"; } catch { return "me"; }
}

export function TodayView({ path }: { path: string }) {
  const callsCount = useCallsCount();
  const [scope, setScopeState] = useState<Scope>(readScope);
  const setScope = (s: Scope) => { setScopeState(s); try { localStorage.setItem(SCOPE_KEY, s); } catch { /* ei tallennusta */ } };
  const tabs = [
    { to: "/", label: "Työlista", count: callsCount || null },
    { to: "/tanaan/soitot", label: "Parhaat soitot" },
    { to: "/tanaan/muistutukset", label: "Muistutukset" },
    { to: "/tanaan/soittolistat", label: "Soittolistat" },
    { to: "/tanaan/naytot", label: "Näytöt ja tarjoukset" },
  ];
  const sub = path.startsWith("/tanaan/") ? path.split("/")[2] : "";
  return (
    <SectionShell title="Tänään" tabs={tabs} path={path}
      actions={sub === "" && (
        <div className="tabs" role="group" aria-label="Kenen työt">
          <button className={`tab ${scope === "me" ? "tab-active" : ""}`} onClick={() => setScope("me")}>Omat</button>
          <button className={`tab ${scope === "all" ? "tab-active" : ""}`} onClick={() => setScope("all")}>Koko tiimi</button>
        </div>
      )}>
      {sub === "" && <WorkList scope={scope} />}
      {sub === "soitot" && <BestCallsTab />}
      {sub === "muistutukset" && <RemindersTab />}
      {sub === "soittolistat" && <div className="sl-page"><CallListsTab /></div>}
      {sub === "naytot" && (
        <div className="sl-page">
          <h2 className="today-h2">Näytöt</h2>
          <ShowingsTab />
          <h2 className="today-h2">Tarjoukset</h2>
          <OffersTab />
        </div>
      )}
    </SectionShell>
  );
}

function WorkList({ scope }: { scope: Scope }) {
  const { me, issues } = useStore();
  const t = todayIso();
  const { data: leads } = useApiData<LeadItem[]>("/leads");
  const { data: showings, reload: reloadShowings } = useApiData<Showing[]>(`/sales/showings?from=${new Date(Date.now() - 14 * 86400000).toISOString().slice(0, 10)}&order=asc`);
  const { data: offers } = useApiData<Offer[]>("/sales/offers");
  const mineOrAll = (owner: number | null | undefined) => scope === "all" || owner === me?.id || owner == null;

  const open = (leads ?? []).filter((l) => l.stage !== "kauppa" && l.stage !== "menetetty" && mineOrAll(l.owner_id));
  const fresh = open.filter((l) => l.stage === "uusi" && (l.intent ?? "yhteydenotto") === "yhteydenotto");
  const due = open.filter((l) => l.stage !== "uusi" && l.next_action_date && l.next_action_date <= t)
    .sort((a, b) => (a.next_action_date ?? "").localeCompare(b.next_action_date ?? ""));
  const todaysShowings = (showings ?? []).filter((s) => s.status === "suunniteltu" && s.date <= t && (scope === "all" || s.host_id == null || s.host_id === me?.id));
  const openOffers = (offers ?? []).filter((o) => o.status === "jatetty" || o.status === "vastatarjous");
  const tasks = issues.filter((i) => !["done", "canceled"].includes(i.status) && (scope === "all" ? true : i.assignee_id === me?.id));
  const hour = new Date().getHours();
  const greet = hour < 10 ? "Hyvää huomenta" : hour < 17 ? "Hyvää päivää" : "Hyvää iltaa";

  return (
    <div className="home today">
      <p className="today-greet">{greet}, {me?.name.split(" ")[0]}. {new Date().toLocaleDateString("fi-FI", { weekday: "long", day: "numeric", month: "numeric" })}</p>
      <section className="today-kpis">
        <Kpi n={fresh.length} label="uutta yhteydenottoa" to="/asiakkaat/putki" />
        <Kpi n={due.length} label="sovittua yhteydenottoa" />
        <Kpi n={todaysShowings.length} label="näyttöä kirjattavana tai tänään" to="/tanaan/naytot" />
        <Kpi n={openOffers.length} label="avointa tarjousta" to="/tanaan/naytot" />
      </section>

      <BestCallsHome scope={scope} />

      <NewCalls />

      {fresh.length > 0 && (
        <section>
          <div className="section-head">
            <h3 className="section-title">Uudet yhteydenotot ({fresh.length})</h3>
            <Link to="/asiakkaat/putki" className="prop-link">Myyntiputki →</Link>
          </div>
          <div className="mini-list">{fresh.slice(0, 8).map((l) => <LeadMiniRow key={l.id} lead={l} />)}</div>
        </section>
      )}

      {due.length > 0 && (
        <section>
          <h3 className="section-title">Sovitut yhteydenotot ({due.length})</h3>
          <div className="mini-list">
            {due.slice(0, 10).map((l) => (
              <div key={l.id} className="today-due">
                <LeadMiniRow lead={l} />
                <span className={`small ${l.next_action_date! < t ? "today-late" : "muted"}`}>
                  {l.next_action_date! < t ? `Myöhässä, ${fmtDate(l.next_action_date!)}` : "Tänään"}{l.next_action ? `: ${l.next_action}` : ""}
                </span>
              </div>
            ))}
          </div>
        </section>
      )}

      {todaysShowings.length > 0 && (
        <section>
          <div className="section-head">
            <h3 className="section-title">Näytöt ({todaysShowings.length})</h3>
            <Link to="/tanaan/naytot" className="prop-link">Kaikki näytöt →</Link>
          </div>
          <div className="sl-group-body">{todaysShowings.map((s) => <ShowingCard key={s.id} s={s} showProperty onChange={reloadShowings} />)}</div>
        </section>
      )}

      <SalesReminders scope={scope} />
      <CallListsHome scope={scope} />
      <SlowSellers />

      <div className="home-cols">
        <div className="home-col"><HotLeads /></div>
        <div className="home-col">
          <section>
            <div className="section-head">
              <h3 className="section-title">{scope === "me" ? "Omat tehtävät" : "Avoimet tehtävät"} ({tasks.length})</h3>
              <Link to="/tehtavat" className="prop-link">Kaikki tehtävät →</Link>
            </div>
            <IssueList issues={tasks} />
          </section>
        </div>
      </div>
    </div>
  );
}

function Kpi({ n, label, to }: { n: number; label: string; to?: string }) {
  const body = <><span className="big">{n}</span><span className="muted small">{label}</span></>;
  return to ? <Link to={to} className="stat-card">{body}</Link> : <div className="stat-card">{body}</div>;
}

/** Käsittelemättömät puhelinnumeroklikkaukset, kirjaus suoraan tästä. */
function NewCalls() {
  const { toast } = useStore();
  const { data, setData } = useApiData<CallItem[]>("/calls?status=uusi");
  const [handling, setHandling] = useState<CallItem | null>(null);
  if (!data || !data.length) return null;
  const skip = async (call: CallItem) => {
    setData((d) => d?.filter((x) => x.id !== call.id) ?? d);
    try { await api.post(`/calls/${call.id}/handle`, { action: "ohita" }); bumpLeads(); toast("Puhelu ohitettu"); }
    catch (e) { toast((e as Error).message); bumpLeads(); }
  };
  return (
    <section>
      <div className="section-head">
        <h3 className="section-title">Kirjaa puhelut ({data.length})</h3>
        <Link to="/asiakkaat/puhelut" className="prop-link">Kaikki puhelut →</Link>
      </div>
      <div className="calls">
        {data.slice(0, 5).map((c) => <CallCard key={c.id} call={c} onHandle={() => setHandling(c)} onSkip={() => skip(c)} />)}
      </div>
      {handling && (
        <HandleCallModal call={handling} onClose={() => setHandling(null)}
          onDone={() => { setData((d) => d?.filter((x) => x.id !== handling.id) ?? d); setHandling(null); bumpLeads(); }} />
      )}
    </section>
  );
}
