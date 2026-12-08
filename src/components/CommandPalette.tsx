import { useEffect, useMemo, useState } from "react";
import { useStore } from "../store";
import { useRouter } from "../router";
import { StatusIcon, Icon } from "./icons";

type Cmd = { id: string; label: string; hint?: string; icon: React.ReactNode; run: () => void };

export function CommandPalette({ onClose, onNewIssue, onNewProperty }: { onClose: () => void; onNewIssue: () => void; onNewProperty: () => void }) {
  const { issues, properties } = useStore();
  const { navigate } = useRouter();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);

  const cmds = useMemo<Cmd[]>(() => {
    const go = (to: string) => () => { navigate(to); onClose(); };
    const base: Cmd[] = [
      { id: "new-issue", label: "Uusi tehtävä", hint: "C", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewIssue(); } },
      { id: "new-prop", label: "Uusi kohde", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewProperty(); } },
      { id: "home", label: "Etusivu", hint: "G H", icon: <Icon name="home" size={14} />, run: go("/") },
      { id: "issues", label: "Tehtävät", hint: "G T", icon: <Icon name="issues" size={14} />, run: go("/tehtavat") },
      { id: "props", label: "Kohteet", hint: "G K", icon: <Icon name="building" size={14} />, run: go("/kohteet") },
      { id: "activity", label: "Toiminta", icon: <Icon name="activity" size={14} />, run: go("/toiminta") },
      { id: "team", label: "Tiimi", icon: <Icon name="team" size={14} />, run: go("/tiimi") },
    ];
    const s = q.trim().toLowerCase();
    if (!s) return base;
    return [
      ...base.filter((c) => c.label.toLowerCase().includes(s)),
      ...properties.filter((p) => [p.title, p.address, p.city].some((v) => v?.toLowerCase().includes(s))).slice(0, 8)
        .map((p) => ({ id: `p${p.id}`, label: p.title, hint: p.city ?? "", icon: <Icon name="building" size={14} />, run: go(`/kohteet/${p.id}`) })),
      ...issues.filter((i) => i.title.toLowerCase().includes(s) || `t-${i.id}` === s).slice(0, 8)
        .map((i) => ({ id: `i${i.id}`, label: i.title, hint: `T-${i.id}`, icon: <StatusIcon status={i.status} />, run: go(`/tehtavat/${i.id}`) })),
    ];
  }, [q, issues, properties, navigate, onClose, onNewIssue, onNewProperty]);

  useEffect(() => setSel(0), [q]);

  return (
    <div className="modal-backdrop palette-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="palette" role="dialog" aria-label="Komennot">
        <div className="palette-input">
          <Icon name="search" size={16} />
          <input autoFocus placeholder="Hae kohteita ja tehtäviä tai kirjoita komento…" value={q}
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
