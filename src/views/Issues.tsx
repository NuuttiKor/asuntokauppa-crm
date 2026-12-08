import { useMemo, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Link } from "../router";
import { StatusIcon, PriorityIcon, Icon } from "../components/icons";
import { Avatar, EmptyState, fmtDate } from "../components/ui";
import { ISSUE_STATUSES, ISSUE_STATUS_LABELS, PRIORITY_LABELS, type Issue, type IssueStatus } from "../../shared/constants";

type Filter = "aktiiviset" | "omat" | "kaikki";

export function IssueRow({ issue }: { issue: Issue }) {
  const { users, properties, upsertIssue, toast } = useStore();
  const property = properties.find((p) => p.id === issue.property_id);
  const assignee = users.find((u) => u.id === issue.assignee_id);
  const overdue = issue.due_date && issue.status !== "done" && issue.status !== "canceled" && issue.due_date < new Date().toISOString().slice(0, 10);

  const setStatus = async (status: IssueStatus) => {
    const prev = issue;
    upsertIssue({ ...issue, status });
    try {
      upsertIssue(await api.patch<Issue>(`/issues/${issue.id}`, { status }));
    } catch (e) {
      upsertIssue(prev);
      toast((e as Error).message);
    }
  };

  return (
    <div className="row">
      <span className="row-icon" title={PRIORITY_LABELS[issue.priority]}><PriorityIcon priority={issue.priority} /></span>
      <label className="row-status" title={ISSUE_STATUS_LABELS[issue.status]}>
        <StatusIcon status={issue.status} />
        <select value={issue.status} onChange={(e) => setStatus(e.target.value as IssueStatus)} aria-label="Vaihda tila">
          {ISSUE_STATUSES.map((s) => <option key={s} value={s}>{ISSUE_STATUS_LABELS[s]}</option>)}
        </select>
      </label>
      <Link to={`/tehtavat/${issue.id}`} className="row-main">
        <span className="row-id">T-{issue.id}</span>
        <span className="row-title">{issue.title}</span>
      </Link>
      <span className="row-meta">
        {issue.labels.map((l) => <span key={l} className="label">{l}</span>)}
        {property && <Link to={`/kohteet/${property.id}`} className="chip hide-mobile">{property.title}</Link>}
        {issue.due_date && <span className={`chip ${overdue ? "chip-danger" : ""}`}><Icon name="calendar" size={12} />{fmtDate(issue.due_date)}</span>}
        <Avatar user={assignee} size={20} />
      </span>
    </div>
  );
}

export function IssueList({ issues, onNew }: { issues: Issue[]; onNew?: (status: IssueStatus) => void }) {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({ canceled: true });
  const groups = ISSUE_STATUSES.map((s) => ({ status: s, items: issues.filter((i) => i.status === s) })).filter((g) => g.items.length);
  if (!issues.length) return <EmptyState title="Ei tehtäviä">Luo uusi tehtävä painamalla C tai +-painiketta.</EmptyState>;
  return (
    <div className="list">
      {groups.map((g) => (
        <div key={g.status} className="group">
          <div className="group-head" onClick={() => setCollapsed({ ...collapsed, [g.status]: !collapsed[g.status] })}>
            <StatusIcon status={g.status} />
            <span>{ISSUE_STATUS_LABELS[g.status]}</span>
            <span className="muted">{g.items.length}</span>
            {onNew && (
              <button className="icon-btn group-add" aria-label="Uusi tehtävä tähän tilaan"
                onClick={(e) => { e.stopPropagation(); onNew(g.status); }}>
                <Icon name="plus" size={14} />
              </button>
            )}
          </div>
          {!collapsed[g.status] && g.items.map((i) => <IssueRow key={i.id} issue={i} />)}
        </div>
      ))}
    </div>
  );
}

export function IssuesView({ onNew }: { onNew: (d?: Partial<Issue>) => void }) {
  const { issues, me } = useStore();
  const [filter, setFilter] = useState<Filter>("aktiiviset");
  const [q, setQ] = useState("");
  const visible = useMemo(() => {
    let l = issues;
    if (filter === "aktiiviset") l = l.filter((i) => i.status !== "done" && i.status !== "canceled");
    if (filter === "omat") l = l.filter((i) => i.assignee_id === me?.id && i.status !== "canceled");
    if (q.trim()) {
      const s = q.toLowerCase();
      l = l.filter((i) => i.title.toLowerCase().includes(s) || `t-${i.id}` === s);
    }
    return l;
  }, [issues, filter, q, me]);

  return (
    <>
      <header className="page-head">
        <h1>Tehtävät</h1>
        <div className="tabs">
          {(["aktiiviset", "omat", "kaikki"] as Filter[]).map((f) => (
            <button key={f} className={`tab ${filter === f ? "tab-active" : ""}`} onClick={() => setFilter(f)}>
              {f === "aktiiviset" ? "Aktiiviset" : f === "omat" ? "Omat" : "Kaikki"}
            </button>
          ))}
        </div>
        <input className="search hide-mobile" placeholder="Suodata…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary hide-mobile" onClick={() => onNew()}><Icon name="plus" size={14} />Uusi tehtävä</button>
      </header>
      <IssueList issues={visible} onNew={(status) => onNew({ status })} />
    </>
  );
}
