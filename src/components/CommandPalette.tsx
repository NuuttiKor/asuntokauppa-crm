import { useEffect, useMemo, useState } from "react";
import { useStore } from "../store";
import { useRouter } from "../router";
import { StatusIcon, Icon } from "./icons";
import { LIcon, fmtPhone } from "../views/leads/common";
import { useApiData, type ContactItem } from "../leadsStore";

type Cmd = { id: string; label: string; hint?: string; icon: React.ReactNode; run: () => void };

export function CommandPalette({ onClose, onNewIssue, onNewProperty, onNewLead, onQuickLog }: { onClose: () => void; onNewIssue: () => void; onNewProperty: () => void; onNewLead?: () => void; onQuickLog?: () => void }) {
  const { issues, properties } = useStore();
  const contacts = useApiData<ContactItem[]>("/contacts").data ?? [];
  const { navigate } = useRouter();
  const [q, setQ] = useState("");
  const [sel, setSel] = useState(0);

  const cmds = useMemo<Cmd[]>(() => {
    const go = (to: string) => () => { navigate(to); onClose(); };
    const base: Cmd[] = [
      ...(onQuickLog ? [{ id: "quick-log", label: "Kirjaa (puhelu, näyttö, tarjous…)", hint: "N", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onQuickLog(); } }] : []),
      { id: "new-issue", label: "Uusi tehtävä", hint: "C", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewIssue(); } },
      { id: "new-prop", label: "Uusi kohde", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewProperty(); } },
      ...(onNewLead ? [{ id: "new-lead", label: "Uusi asiakas (liidi)", icon: <Icon name="plus" size={14} />, run: () => { onClose(); onNewLead(); } }] : []),
      { id: "home", label: "Tänään", hint: "G H", icon: <Icon name="home" size={14} />, run: go("/") },
      { id: "reminders", label: "Muistutukset", icon: <Icon name="calendar" size={14} />, run: go("/tanaan/muistutukset") },
      { id: "calllists", label: "Soittolistat", icon: <LIcon name="phone" size={14} />, run: go("/tanaan/soittolistat") },
      { id: "showings", label: "Näytöt ja tarjoukset", icon: <Icon name="calendar" size={14} />, run: go("/tanaan/naytot") },
      { id: "contacts", label: "Asiakkaat: henkilöt", hint: "G E", icon: <LIcon name="people" size={14} />, run: go("/asiakkaat") },
      { id: "leads", label: "Asiakkaat: myyntiputki (liidit)", hint: "G L", icon: <LIcon name="leads" size={14} />, run: go("/asiakkaat/putki") },
      { id: "calls", label: "Asiakkaat: puhelut", hint: "G P", icon: <LIcon name="phone" size={14} />, run: go("/asiakkaat/puhelut") },
      { id: "buyers", label: "Asiakkaat: ostaneet", icon: <LIcon name="people" size={14} />, run: go("/asiakkaat/ostaneet") },
      { id: "alerts", label: "Asiakkaat: hakuvahdit", icon: <LIcon name="people" size={14} />, run: go("/asiakkaat/hakuvahdit") },
      { id: "props", label: "Kohteet", hint: "G K", icon: <Icon name="building" size={14} />, run: go("/kohteet") },
      { id: "marketing", label: "Markkinointi", hint: "G M", icon: <Icon name="megaphone" size={14} />, run: go("/markkinointi") },
      { id: "reports", label: "Raportit", hint: "G R", icon: <Icon name="chart" size={14} />, run: go("/raportit") },
      { id: "sales", label: "Raportit: myynti, tulos ja ennuste", hint: "G S", icon: <Icon name="key" size={14} />, run: go("/raportit/myynti") },
      { id: "issues", label: "Tehtävät", hint: "G T", icon: <Icon name="issues" size={14} />, run: go("/tehtavat") },
      { id: "contracts", label: "Kauppakirjat", icon: <Icon name="doc" size={14} />, run: go("/kauppakirjat") },
      { id: "ideas", label: "Ideapankki", hint: "G I", icon: <Icon name="bulb" size={14} />, run: go("/ideat") },
      { id: "activity", label: "Tapahtumaloki", hint: "G A", icon: <Icon name="activity" size={14} />, run: go("/toiminta") },
      { id: "team", label: "Tiimi", icon: <Icon name="team" size={14} />, run: go("/asetukset/tiimi") },
      { id: "settings", label: "Asetukset", icon: <Icon name="link" size={14} />, run: go("/asetukset") },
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
  }, [q, issues, properties, contacts, navigate, onClose, onNewIssue, onNewProperty, onNewLead, onQuickLog]);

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
