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
import { ROLE_LABELS, type Issue } from "../shared/constants";

const NAV = [
  { to: "/", label: "Etusivu", icon: "home" as const },
  { to: "/tehtavat", label: "Tehtävät", icon: "issues" as const },
  { to: "/kohteet", label: "Kohteet", icon: "building" as const },
  { to: "/markkinointi", label: "Markkinointi", icon: "megaphone" as const },
  { to: "/toiminta", label: "Toiminta", icon: "activity" as const },
  { to: "/tiimi", label: "Tiimi", icon: "team" as const },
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
  const gPressed = useRef(0);

  const openNewIssue = useCallback((d?: Partial<Issue>) => setNewIssue(d ?? {}), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); return; }
      if (isTyping(e) || e.metaKey || e.ctrlKey || e.altKey || palette || newIssue || newProperty) return;
      const k = e.key.toLowerCase();
      if (k === "c") { e.preventDefault(); openNewIssue(path.startsWith("/kohteet/") ? { property_id: Number(path.split("/")[2]) } : undefined); }
      else if (k === "/") { e.preventDefault(); setPalette(true); }
      else if (k === "g") gPressed.current = Date.now();
      else if (Date.now() - gPressed.current < 1000) {
        const to = { h: "/", t: "/tehtavat", k: "/kohteet", m: "/markkinointi", a: "/toiminta" }[k];
        if (to) navigate(to);
        gPressed.current = 0;
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [palette, newIssue, newProperty, path, navigate, openNewIssue]);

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
  else if (path === "/toiminta") content = <ActivityView />;
  else if (path === "/tiimi") content = <TeamView />;
  else content = <div className="splash">Sivua ei löytynyt</div>;

  const active = (to: string) => (to === "/" ? path === "/" : path.startsWith(to));
  const myOpen = issues.filter((i) => i.assignee_id === me.id && !["done", "canceled"].includes(i.status)).length;
  const fabAction = path.startsWith("/kohteet") && !match("/kohteet/:id", path) ? () => setNewProperty(true) : () => openNewIssue(match("/kohteet/:id", path) ? { property_id: Number(path.split("/")[2]) } : undefined);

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
              <Icon name={n.icon} size={16} /> {n.label}
              {n.to === "/tehtavat" && myOpen > 0 && <span className="nav-count">{myOpen}</span>}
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
        {NAV.filter((n) => n.to !== "/tiimi").map((n) => (
          <Link key={n.to} to={n.to} className={`tabbar-item ${active(n.to) ? "tabbar-active" : ""}`}>
            <Icon name={n.icon} size={20} />
            <span>{n.label}</span>
          </Link>
        ))}
        <button className="tabbar-item" onClick={() => setPalette(true)}>
          <Icon name="search" size={20} /><span>Haku</span>
        </button>
      </nav>
      <button className="fab" onClick={fabAction} aria-label="Lisää uusi"><Icon name="plus" size={22} /></button>
      {palette && <CommandPalette onClose={() => setPalette(false)} onNewIssue={() => openNewIssue()} onNewProperty={() => setNewProperty(true)} />}
      {newIssue && <NewIssueModal defaults={newIssue} onClose={() => setNewIssue(null)} />}
      {newProperty && <NewPropertyModal onClose={() => setNewProperty(false)} />}
      {toastMsg && <div className="toast" role="status">{toastMsg}</div>}
    </div>
  );
}
