import { useEffect, useMemo, useState } from "react";
import { useStore } from "../store";
import { useRouter } from "../router";
import { StatusIcon, Icon } from "./icons";
import { LIcon, fmtPhone } from "../views/leads/common";
import { useApiData, type ContactItem } from "../leadsStore";

type Cmd = { id: string; label: string; hint?: string; icon: React.ReactNode; run: () => void };

export function CommandPalette({ onClose, onNewIssue, onNewProperty, onNewLead }: { onClose: () => void; onNewIssue: () => void; onNewProperty: () => void; onNewLead?: () => void }) {
  const { issues, properties } = useStore();
  const contacts = useApiData<ContactItem[]>("/contacts").data ?? [];
  const { navigate } = useRouter();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);

  const cmds = useMemo<Cmd[]>(() => {
    const go = (to: string) => () => { navigate(to); onClose(); };
    const base: Cmd[] = [
      { id: "new-issue", label: "Uusi tehtävä", hint: "C", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewIssue(); } },
      { id: "new-prop", label: "Uusi kohde", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewProperty(); } },
      ...(onNewLead ? [{ id: "new-lead", label: "Uusi liidi", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewLead(); } }] : []),
      { id: "home", label: "Etusivu", hint: "G H", icon: <Icon name="home" size={14} />, run: go("/") },
      { id: "leads", label: "Liidit", hint: "G L", icon: <LIcon name="leads" size={14} />, run: go("/liidit") },
      { id: "calls", label: "Puhelut", hint: "G P", icon: <LIcon name="phone" size={14} />, run: go("/puhelut") },
      { id: "contacts", label: "Henkilöt", hint: "G E", icon: <LIcon name="people" size={14} />, run: go("/henkilot") },
      { id: "issues", label: "Tehtävät", hint: "G T", icon: <Icon name="issues" size={14} />, run: go("/tehtavat") },
      { id: "props", label: "Kohteet", hint: "G K", icon: <Icon name="building" size={14} />, run: go("/kohteet") },
      { id: "reports", label: "Raportit", hint: "G R", icon: <Icon name="chart" size={14} />, run: go("/raportit") },
      { id: "sales", label: "Myynti: tulos ja ennuste", hint: "G S", icon: <Icon name="key" size={14} />, run: go("/myynti") },
      { id: "showings", label: "Näytöt", icon: <Icon name="calendar" size={14} />, run: go("/myynti/naytot") },
      { id: "ideas", label: "Ideapankki", hint: "G I", icon: <Icon name="bulb" size={14} />, run: go("/ideat") },
      { id: "activity", label: "Toiminta", icon: <Icon name="activity" size={14} />, run: go("/toiminta") },
      { id: "team", label: "Tiimi", icon: <Icon name="team" size={14} />, run: go("/tiimi") },
    ];
    const s = q.trim().toLowerCase();
    if (!s) return base;
    const digits = s.replace(/\D/g, "").replace(/^(358|0)/, "");
    return [
      ...base.filter((c) => c.label.toLowerCase().includes(s)),
      ...properties.filter((p) => [p.title, p.address, p.city].some((v) => v?.toLowerCase().includes(s))).slice(0, 8)
        .map((p) => ({ id: `p${p.id}`, label: p.title, hint: p.city ?? "", icon: <Icon name="building" size={14} />, run: go(`/kohteet/${p.id}`) })),
      ...issues.filter((i) => i.title.toLowerCase().includes(s) || `t-${i.id}` === s).slice(0, 8)
        .map((i) => ({ id: `i${i.id}`, label: i.title, hint: `T-${i.id}`, icon: <StatusIcon status={i.status} />, run: go(`/tehtavat/${i.id}`) })),
      ...contacts.filter((c) => [c.name, c.email].some((v) => v?.toLowerCase().includes(s)) || (digits.length >= 3 && !!c.phone?.includes(digits))).slice(0, 8)
        .map((c) => ({ id: `h${c.id}`, label: c.name || c.email || fmtPhone(c.phone), hint: fmtPhone(c.phone) || c.email || "", icon: <LIcon name="people" size={14} />, run: go(`/henkilot/${c.id}`) })),
    ];
  }, [q, issues, properties, contacts, navigate, onClose, onNewIssue, onNewProperty, onNewLead]);

  useEffect(() => setSel(0), [q]);

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label="Komennot">
        <div className="palette-input">
          <Icon name="search" size={16} />
          <input autoFocus placeholder="Hae kohteita, tehtäviä ja henkilöitä tai kirjoita komento…" value={q}
            onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape") onClose();
              if (e.key === "ArrowDown") { e.preventDefault(); setSel((s) => Math.min(cmds.length - 1, s + 1)); }
              if (e.key === "ArrowUp") { e.preventDefault(); setSel((s) => Math.max(0, s - 1)); }
              if (e.key === "Enter") cmds[sel]?.run();
            }} />
        </div>
        <ul className="palette-list">
          {cmds.map((c, i) => (
            <li key={c.id} className={i === sel ? "sel" : ""} onMouseEnter={() => setSel(i)} onClick={c.run}>
              {c.icon}<span>{c.label}</span>{c.hint && <span className="muted kbd-hint">{c.hint}</span>}
            </li>
          ))}
          {!cmds.length && <li className="muted">Ei tuloksia</li>}
        </ul>
      </div>
    </div>
  );
}
