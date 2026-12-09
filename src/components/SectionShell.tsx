// Pääosion runko: otsikko ja osion näkymät yhdellä rivillä. Upotetun näkymän oma otsikko piilotetaan,
// jolloin sen suodattimet jäävät näkyviin otsikkorivin alle.
import type { ReactNode } from "react";
import { Link } from "../router";

export type SectionTab = { to: string; label: string; count?: number | null; also?: string[] };

export function SectionShell({ title, tabs, path, actions, children }: { title: string; tabs: SectionTab[]; path: string; actions?: ReactNode; children: ReactNode }) {
  const active = activeTab(tabs, path);
  return (
    <div className="section-shell">
      <header className="page-head shell-head">
        <h1>{title}</h1>
        {tabs.length > 1 && (
          <nav className="tabs tabs-scroll" aria-label={title}>
            {tabs.map((t) => (
              <Link key={t.to} to={t.to} className={`tab shell-tab ${active === t ? "tab-active" : ""}`}>
                {t.label}{t.count ? <span className="shell-count">{t.count}</span> : null}
              </Link>
            ))}
          </nav>
        )}
        {actions && <div className="shell-actions">{actions}</div>}
      </header>
      <div className="shell-body">{children}</div>
    </div>
  );
}

/** Pisin osuva polku voittaa, joten "/" ei peitä alasivuja. */
export function activeTab<T extends SectionTab>(tabs: T[], path: string): T {
  let best: T = tabs[0];
  let len = -1;
  for (const t of tabs) {
    for (const p of [t.to, ...(t.also ?? [])]) {
      const ok = p === path || (p !== "/" && path.startsWith(p + "/"));
      if (ok && p.length > len) { best = t; len = p.length; }
    }
  }
  return best;
}
