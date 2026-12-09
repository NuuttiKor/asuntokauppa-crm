import { useCallback, useEffect, useRef, useState } from "react";
import { useStore } from "./store";
import { Link, match, useRouter } from "./router";
import { Icon } from "./components/icons";
import { Avatar } from "./components/ui";
import { CommandPalette } from "./components/CommandPalette";
import { NewIssueModal } from "./components/NewIssue";
import { NewPropertyModal } from "./components/NewProperty";
import { HomeView } from "./views/Home";
import { IssuesView } from "./views/Issues";
import { IssueDetail } from "./views/IssueDetail";
import { PropertiesView } from "./views/Properties";
import { PropertyDetail } from "./views/PropertyDetail";
import { ActivityView } from "./views/Activity";
import { TeamView } from "./views/Team";
import { MarketingView } from "./views/Marketing";
import { ContractsRoutes } from "./views/contracts";
import { ReportsRoutes } from "./views/reports";
import { SalesView } from "./views/sales";
import { IdeasView } from "./views/ideas";
import { IntegrationsView } from "./views/integrations/IntegrationsView";
import { ROLE_LABELS, type Issue } from "../shared/constants";
import { LeadsView } from "./views/leads/LeadsView";
import { LeadDetail } from "./views/leads/LeadDetail";
import { ContactsView } from "./views/leads/ContactsView";
import { ContactDetail } from "./views/leads/ContactDetail";
import { CallsView } from "./views/leads/CallsView";
import { LIcon, NewLeadModal, type LIconName, type NewLeadDefaults } from "./views/leads/common";
import { useCallsCount } from "./leadsStore";

const NAV: { to: string; label: string; icon: "home" | "issues" | "building" | "activity" | "team" | "link" | "megaphone" | "doc" | "key" | "chart" | "bulb"; lead?: LIconName }[] = [
  { to: "/", label: "Etusivu", icon: "home" as const },
  { to: "/liidit", label: "Liidit", icon: "issues", lead: "leads" },
  { to: "/puhelut", label: "Puhelut", icon: "issues", lead: "phone" },
  { to: "/henkilot", label: "Henkilöt", icon: "team", lead: "people" },
  { to: "/tehtavat", label: "Tehtävät", icon: "issues" as const },
  { to: "/kohteet", label: "Kohteet", icon: "building" as const },
  { to: "/myynti", label: "Myynti", icon: "key" as const },
  { to: "/markkinointi", label: "Markkinointi", icon: "megaphone" as const },
  { to: "/kauppakirjat", label: "Kauppakirjat", icon: "doc" as const },
  { to: "/raportit", label: "Raportit", icon: "chart" as const },
  { to: "/ideat", label: "Ideapankki", icon: "bulb" as const },
  { to: "/toiminta", label: "Toiminta", icon: "activity" as const },
  { to: "/tiimi", label: "Tiimi", icon: "team" as const },
  { to: "/asetukset", label: "Asetukset", icon: "link" as const },
];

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
  const callsCount = useCallsCount();
  const gPressed = useRef(0);

  const openNewIssue = useCallback((d?: Partial<Issue>) => setNewIssue(d ?? {}), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); return; }
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey || palette || newIssue || newProperty || newLead) return;
      const k = e.key.toLowerCase();
      if (k === "c") { e.preventDefault(); openNewIssue(path.startsWith("/kohteet/") ? { property_id: Number(path.split("/")[2]) } : undefined); }
      else if (k === "/") { e.preventDefault(); setPalette(true); }
      else if (k === "g") gPressed.current = Date.now();
      else if (Date.now() - gPressed.current < 1000) {
        const to = { h: "/", t: "/tehtavat", k: "/kohteet", m: "/markkinointi", a: "/toiminta", l: "/liidit", p: "/puhelut", e: "/henkilot", s: "/myynti", r: "/raportit", i: "/ideat" }[k];
        if (to) navigate(to);
        gPressed.current = 0;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [palette, newIssue, newProperty, newLead, path, navigate, openNewIssue]);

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
  if (path === "/") content = <HomeView />;
  else if (path === "/tehtavat") content = <IssuesView onNew={openNewIssue} />;
  else if ((m = match("/tehtavat/:id", path))) content = <IssueDetail id={Number(m.id)} />;
  else if (path === "/kohteet") content = <PropertiesView onNew={() => setNewProperty(true)} />;
  else if ((m = match("/kohteet/:id", path))) content = <PropertyDetail id={Number(m.id)} onNewIssue={openNewIssue} />;
  else if (path === "/markkinointi" || (m = match("/markkinointi/:tab", path))) content = <MarketingView tab={m?.tab ?? ""} />;
  else if (path === "/myynti" || (m = match("/myynti/:tab", path))) content = <SalesView tab={m?.tab ?? ""} />;
  else if (path.startsWith("/kauppakirjat")) content = <ContractsRoutes path={path} />;
  else if (path === "/raportit" || path.startsWith("/raportit/")) content = <ReportsRoutes path={path} />;
  else if (path === "/ideat" || (m = match("/ideat/:id", path))) content = <IdeasView ideaId={m?.id ? Number(m.id) : null} />;
  else if (path === "/toiminta") content = <ActivityView />;
  else if (path === "/tiimi") content = <TeamView />;
  else if (path === "/liidit") content = <LeadsView onNew={() => setNewLead({})} />;
  else if ((m = match("/liidit/:id", path))) content = <LeadDetail key={m.id} id={Number(m.id)} />;
  else if (path === "/henkilot") content = <ContactsView />;
  else if ((m = match("/henkilot/:id", path))) content = <ContactDetail key={m.id} id={Number(m.id)} />;
  else if (path === "/puhelut") content = <CallsView />;
  else if (path === "/asetukset" || path.startsWith("/asetukset/")) content = <IntegrationsView path={path} />;
  else content = <div className="splash">Sivua ei löytynyt</div>;

  const active = (to: string) => (to === "/" ? path === "/" : path.startsWith(to));
  const myOpen = issues.filter((i) => i.assignee_id === me.id && !["done", "canceled"].includes(i.status)).length;
  const fabAction = path.startsWith("/ideat") ? () => window.dispatchEvent(new Event("ideat:uusi")) : path === "/liidit" ? () => setNewLead({}) : path.startsWith("/kohteet") && !match("/kohteet/:id", path) ? () => setNewProperty(true) : () => openNewIssue(match("/kohteet/:id", path) ? { property_id: Number(path.split("/")[2]) } : undefined);

  return (
    <div className="shell">
      <nav className="sidebar">
        <div className="brand"><img src="/img/logo-white.png" alt="Asuntokauppa.com" /><span className="brand-tag">CRM</span></div>
        <button className="search-btn" onClick={() => setPalette(true)}>
          <Icon name="search" size={14} /> Hae… <span className="kbd">⌘K</span>
        </button>
        <button className="btn btn-primary btn-block" onClick={() => openNewIssue()}>
          <Icon name="plus" size={14} /> Uusi tehtävä <span className="kbd kbd-light">C</span>
        </button>
        <div className="nav">
          {NAV.map((n) => (
            <Link key={n.to} to={n.to} className={`nav-item ${active(n.to) ? "nav-active" : ""}`}>
              {n.lead ? <LIcon name={n.lead} size={16} /> : <Icon name={n.icon} size={16} />} {n.label}
              {n.to === "/tehtavat" && myOpen > 0 && <span className="nav-count">{myOpen}</span>}
              {n.to === "/puhelut" && callsCount > 0 && <span className="nav-count">{callsCount}</span>}
            </Link>
          ))}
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
        {NAV.filter((n) => ["/", "/liidit", "/tehtavat", "/kohteet", "/markkinointi"].includes(n.to)).map((n) => (
          <Link key={n.to} to={n.to} className={`tabbar-item ${active(n.to) ? "tabbar-active" : ""}`}>
            {n.lead ? <LIcon name={n.lead} size={20} /> : <Icon name={n.icon} size={20} />}
            <span>{n.label}</span>
          </Link>
        ))}
        <button className="tabbar-item" onClick={() => setPalette(true)}>
          <Icon name="search" size={20} /><span>Haku</span>
        </button>
      </nav>
      <button className="fab" onClick={fabAction} aria-label="Lisää uusi"><Icon name="plus" size={22} /></button>
      {palette && <CommandPalette onClose={() => setPalette(false)} onNewIssue={() => openNewIssue()} onNewProperty={() => setNewProperty(true)} onNewLead={() => setNewLead({})} />}
      {newIssue && <NewIssueModal defaults={newIssue} onClose={() => setNewIssue(null)} />}
      {newProperty && <NewPropertyModal onClose={() => setNewProperty(false)} />}
      {newLead && <NewLeadModal defaults={newLead} onClose={() => setNewLead(null)} />}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}
