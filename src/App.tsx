import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "./store";
import { Link, match, useRouter } from "./router";
import { Icon } from "./components/icons";
import { Avatar } from "./components/ui";
import { CommandPalette } from "./components/CommandPalette";
import { NewIssueModal } from "./components/NewIssue";
import { NewPropertyModal } from "./components/NewProperty";
import { TodayView } from "./views/today";
import { CustomersView } from "./views/customers";
import { MoreView } from "./views/More";
import { QuickLogModal, type QuickLogAction, type QuickLogContext } from "./components/QuickLog";
import { DealModal, OfferModal, ShowingModal } from "./views/sales/common";
import { IssuesView } from "./views/Issues";
import { IssueDetail } from "./views/IssueDetail";
import { PropertiesView } from "./views/Properties";
import { PropertyDetail } from "./views/PropertyDetail";
import { ActivityView } from "./views/Activity";
import { MarketingView } from "./views/Marketing";
import { ContractsRoutes } from "./views/contracts";
import { ReportsRoutes } from "./views/reports";
import { IdeasView } from "./views/ideas";
import { IntegrationsView } from "./views/integrations/IntegrationsView";
import { ROLE_LABELS, type Issue } from "../shared/constants";
import { LeadDetail } from "./views/leads/LeadDetail";
import { ContactDetail } from "./views/leads/ContactDetail";
import { LIcon, NewLeadModal, type LIconName, type NewLeadDefaults } from "./views/leads/common";
import { useCallsCount } from "./leadsStore";
import { SectionShell } from "./components/SectionShell";
import { HousingEditor, HousingList } from "./views/housing";
import { PublishingView } from "./views/housing/Publishing";
import { RentalListingsView } from "./views/rentals";

const NAV: { to: string; label: string; icon: "home" | "building" | "megaphone" | "chart" | "more"; lead?: LIconName; also?: string[] }[] = [
  { to: "/", label: "Tänään", icon: "home", also: ["/tanaan"] },
  { to: "/asiakkaat", label: "Asiakkaat", icon: "home", lead: "people", also: ["/henkilot", "/liidit"] },
  { to: "/kohteet", label: "Kohteet", icon: "building" },
  { to: "/markkinointi", label: "Markkinointi", icon: "megaphone" },
  { to: "/raportit", label: "Raportit", icon: "chart" },
];
const MORE_PATHS = ["/lisaa", "/tehtavat", "/kauppakirjat", "/ideat", "/toiminta", "/asetukset"];

/** Vanhat osoitteet uusille paikoille, jotta tallennetut linkit ja kotinäytön pikakuvake toimivat. */
const REDIRECTS: Record<string, string> = {
  "/liidit": "/asiakkaat/putki",
  "/henkilot": "/asiakkaat",
  "/puhelut": "/asiakkaat/puhelut",
  "/myynti": "/raportit/myynti",
  "/myynti/muistutukset": "/tanaan/muistutukset",
  "/myynti/soittolista": "/tanaan/soittolistat",
  "/myynti/naytot": "/tanaan/naytot",
  "/myynti/tarjoukset": "/tanaan/naytot",
  "/myynti/kaupat": "/raportit/kaupat",
  "/myynti/ostajat": "/asiakkaat/ostaneet",
  "/myynti/hakuvahdit": "/asiakkaat/hakuvahdit",
  "/myynti/asiakirjat": "/asetukset/drive",
  "/tiimi": "/asetukset/tiimi",
  "/tanaan": "/",
};

function isTyping(e: KeyboardEvent) {
  const t = e.target as HTMLElement;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

export function App() {
  const { me, loading, error, toastMsg, issues } = useStore();
  const { path, navigate } = useRouter();
  const [palette, setPalette] = useState(false);
  const [newIssue, setNewIssue] = useState<Partial<Issue> | null>(null);
  const [newProperty, setNewProperty] = useState(false);
  const [newLead, setNewLead] = useState<NewLeadDefaults | null>(null);
  const [quickLog, setQuickLog] = useState(false);
  const [salesModal, setSalesModal] = useState<"naytto" | "tarjous" | "kauppa" | null>(null);
  const callsCount = useCallsCount();
  const gPressed = useRef(0);

  const openNewIssue = useCallback((d?: Partial<Issue>) => setNewIssue(d ?? {}), []);

  // Vanhat osoitteet ohjataan uusille paikoille.
  useEffect(() => {
    const to = REDIRECTS[path.replace(/\/$/, "")];
    if (to && to !== path) { window.history.replaceState(null, "", to); window.dispatchEvent(new PopStateEvent("popstate")); }
  }, [path]);

  // Kirjaa-napin konteksti: kohde, henkilö tai liidi sivun osoitteesta.
  const ctx: QuickLogContext = {
    propertyId: path.startsWith("/kohteet/") ? Number(path.split("/")[2]) || null : null,
    contactId: match("/henkilot/:id", path) ? Number(path.split("/")[2]) : null,
    leadId: match("/liidit/:id", path) ? Number(path.split("/")[2]) : null,
  };
  const openQuickLog = useCallback(() => setQuickLog(true), []);
  useEffect(() => {
    const on = () => setQuickLog(true);
    window.addEventListener("kirjaa:avaa", on);
    return () => window.removeEventListener("kirjaa:avaa", on);
  }, []);
  const runAction = (a: QuickLogAction) => {
    if (a === "naytto" || a === "tarjous" || a === "kauppa") setSalesModal(a);
    else if (a === "liidi") setNewLead({ property_id: ctx.propertyId ?? undefined });
    else if (a === "tehtava") openNewIssue(ctx.propertyId ? { property_id: ctx.propertyId } : undefined);
    else if (a === "kohde") setNewProperty(true);
    else if (a === "idea") { navigate("/ideat"); window.setTimeout(() => window.dispatchEvent(new Event("ideat:uusi")), 50); }
  };
  const salesSaved = () => window.dispatchEvent(new Event("kirjaus:tallennettu"));

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); return; }
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey || palette || newIssue || newProperty || newLead || quickLog || salesModal) return;
      const k = e.key.toLowerCase();
      if (k === "c") { e.preventDefault(); openNewIssue(path.startsWith("/kohteet/") ? { property_id: Number(path.split("/")[2]) } : undefined); }
      else if (k === "n") { e.preventDefault(); openQuickLog(); }
      else if (k === "/") { e.preventDefault(); setPalette(true); }
      else if (k === "g") gPressed.current = Date.now();
      else if (Date.now() - gPressed.current < 1000) {
        const to = { h: "/", t: "/tehtavat", k: "/kohteet", m: "/markkinointi", a: "/toiminta", l: "/asiakkaat/putki", p: "/asiakkaat/puhelut", e: "/asiakkaat", s: "/raportit/myynti", r: "/raportit", i: "/ideat" }[k];
        if (to) navigate(to);
        gPressed.current = 0;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [palette, newIssue, newProperty, newLead, quickLog, salesModal, path, navigate, openNewIssue, openQuickLog]);

  if (loading) return <div className="splash">Ladataan…</div>;
  if (error || !me)
    return (
      <div className="splash">
        <img src="/img/icon-192.png" alt="" width={56} height={56} style={{ borderRadius: 12, justifySelf: "center" }} />
        <p className="splash-text">{error ?? "Kirjaudu sisään"}</p>
        <button className="btn" onClick={() => location.reload()}>Yritä uudelleen</button>
      </div>
    );

  let content: React.ReactNode = null;
  let m: Record<string, string> | null;
  if (path === "/" || path.startsWith("/tanaan/")) content = <TodayView path={path} />;
  else if (path === "/asiakkaat" || path.startsWith("/asiakkaat/")) content = <CustomersView path={path} onNewLead={() => setNewLead({})} />;
  else if ((m = match("/henkilot/:id", path))) content = <ContactDetail key={m.id} id={Number(m.id)} />;
  else if ((m = match("/liidit/:id", path))) content = <LeadDetail key={m.id} id={Number(m.id)} />;
  else if (path === "/tehtavat") content = <IssuesView onNew={openNewIssue} />;
  else if ((m = match("/tehtavat/:id", path))) content = <IssueDetail id={Number(m.id)} />;
  else if ((m = match("/kohteet/taloyhtiot/:id", path))) content = <HousingEditor key={m.id} id={Number(m.id)} />;
  else if (path === "/kohteet" || path === "/kohteet/taloyhtiot" || path === "/kohteet/julkaisut" || path === "/kohteet/vuokrailmoitukset")
    content = (
      <SectionShell title="Kohteet" path={path} tabs={[
        { to: "/kohteet", label: "Kohteet" },
        { to: "/kohteet/taloyhtiot", label: "Taloyhtiösivut" },
        { to: "/kohteet/julkaisut", label: "Julkaisut" },
        { to: "/kohteet/vuokrailmoitukset", label: "Vuokrailmoitukset" },
      ]}>
        {path === "/kohteet" && <PropertiesView onNew={() => setNewProperty(true)} />}
        {path === "/kohteet/taloyhtiot" && <HousingList />}
        {path === "/kohteet/julkaisut" && <PublishingView />}
        {path === "/kohteet/vuokrailmoitukset" && <RentalListingsView />}
      </SectionShell>
    );
  else if ((m = match("/kohteet/:id", path)) || (m = match("/kohteet/:id/:tab", path))) content = <PropertyDetail key={m.id} id={Number(m.id)} tab={m.tab ?? ""} onNewIssue={openNewIssue} />;
  else if (path === "/markkinointi" || (m = match("/markkinointi/:tab", path))) content = <MarketingView tab={m?.tab ?? ""} />;
  else if (path.startsWith("/kauppakirjat")) content = <ContractsRoutes path={path} />;
  else if (path === "/raportit" || path.startsWith("/raportit/")) content = <ReportsRoutes path={path} />;
  else if (path === "/ideat" || (m = match("/ideat/:id", path))) content = <IdeasView ideaId={m?.id ? Number(m.id) : null} />;
  else if (path === "/toiminta") content = <ActivityView />;
  else if (path === "/lisaa") content = <MoreView />;
  else if (path === "/asetukset" || path.startsWith("/asetukset/")) content = <IntegrationsView path={path} />;
  else if (REDIRECTS[path.replace(/\/$/, "")] || path.startsWith("/myynti")) content = <div className="splash">Siirrytään…</div>;
  else content = <div className="splash">Sivua ei löytynyt</div>;

  const isActive = (n: { to: string; also?: string[] }) =>
    n.to === "/" ? path === "/" || path.startsWith("/tanaan") : [n.to, ...(n.also ?? [])].some((p) => path === p || path.startsWith(p + "/"));
  const moreActive = MORE_PATHS.some((p) => path === p || path.startsWith(p + "/"));
  const myOpen = issues.filter((i) => i.assignee_id === me.id && !["done", "canceled"].includes(i.status)).length;
  const navIcon = (n: (typeof NAV)[number], size: number) => (n.lead ? <LIcon name={n.lead} size={size} /> : <Icon name={n.icon === "more" ? "home" : n.icon} size={size} />);

  return (
    <div className="shell">
      <nav className="sidebar">
        <div className="brand"><img src="/img/logo-white.png" alt="Asuntokauppa.com" /><span className="brand-tag">CRM</span></div>
        <button className="search-btn" onClick={() => setPalette(true)}>
          <Icon name="search" size={14} /> Hae… <span className="kbd">⌘K</span>
        </button>
        <button className="btn btn-primary btn-block" onClick={openQuickLog}>
          <Icon name="plus" size={14} /> Kirjaa <span className="kbd kbd-light">N</span>
        </button>
        <div className="nav">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} className={`nav-item ${isActive(n) ? "nav-active" : ""}`}>
              {navIcon(n, 16)} {n.label}
              {n.to === "/" && callsCount > 0 && <span className="nav-count" title="Kirjaamattomia puheluita">{callsCount}</span>}
            </Link>
          ))}
          <div className="nav-sep" />
          <Link to="/lisaa" className={`nav-item ${moreActive ? "nav-active" : ""}`}>
            <Icon name="more" size={16} /> Lisää
            {myOpen > 0 && <span className="nav-count nav-count-quiet" title="Omia avoimia tehtäviä">{myOpen}</span>}
          </Link>
        </div>
        <div className="sidebar-foot">
          <Avatar user={me} size={24} />
          <div>
            <div>{me.name}</div>
            <div className="muted small">{ROLE_LABELS[me.role]}</div>
          </div>
        </div>
      </nav>
      <div className="content">{content}</div>
      <nav className="tabbar">
        {NAV.slice(0, 2).map((n) => (
          <Link key={n.to} to={n.to} className={`tabbar-item ${isActive(n) ? "tabbar-active" : ""}`}>
            {navIcon(n, 20)}<span>{n.label}</span>
            {n.to === "/" && callsCount > 0 && <span className="tabbar-badge">{callsCount}</span>}
          </Link>
        ))}
        <button className="tabbar-item tabbar-plus" onClick={openQuickLog} aria-label="Kirjaa">
          <span className="tabbar-plus-btn"><Icon name="plus" size={22} /></span><span>Kirjaa</span>
        </button>
        <Link to="/kohteet" className={`tabbar-item ${isActive(NAV[2]) ? "tabbar-active" : ""}`}>
          {navIcon(NAV[2], 20)}<span>Kohteet</span>
        </Link>
        <Link to="/lisaa" className={`tabbar-item ${moreActive || isActive(NAV[3]) || isActive(NAV[4]) ? "tabbar-active" : ""}`}>
          <Icon name="more" size={20} /><span>Lisää</span>
        </Link>
      </nav>
      {palette && <CommandPalette onClose={() => setPalette(false)} onNewIssue={() => openNewIssue()} onNewProperty={() => setNewProperty(true)} onNewLead={() => setNewLead({})} onQuickLog={openQuickLog} />}
      {quickLog && <QuickLogModal context={ctx} onClose={() => setQuickLog(false)} onAction={runAction} />}
      {salesModal === "naytto" && <ShowingModal propertyId={ctx.propertyId ?? undefined} onClose={() => setSalesModal(null)} onSaved={() => { setSalesModal(null); salesSaved(); }} />}
      {salesModal === "tarjous" && <OfferModal propertyId={ctx.propertyId} leadId={ctx.leadId} contactId={ctx.contactId} onClose={() => setSalesModal(null)} onSaved={() => { setSalesModal(null); salesSaved(); }} />}
      {salesModal === "kauppa" && <DealModal defaults={{ property_id: ctx.propertyId ?? undefined, status: "sovittu" }} onClose={() => setSalesModal(null)} onSaved={() => { setSalesModal(null); salesSaved(); }} />}
      {newIssue && <NewIssueModal defaults={newIssue} onClose={() => setNewIssue(null)} />}
      {newProperty && <NewPropertyModal onClose={() => setNewProperty(false)} />}
      {newLead && <NewLeadModal defaults={newLead} onClose={() => setNewLead(null)} />}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}
