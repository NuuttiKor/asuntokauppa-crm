import { useEffect, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { useRouter, Link } from "../router";
import { Timeline } from "../components/Timeline";
import { StatusIcon, PriorityIcon, Icon } from "../components/icons";
import { Avatar, EmptyState, fmtDate } from "../components/ui";
import { ISSUE_STATUSES, ISSUE_STATUS_LABELS, PRIORITY_LABELS, type Issue } from "../../shared/constants";

export function IssueDetail({ id }: { id: number }) {
  const { issues, users, properties, upsertIssue, removeIssue, toast, userName } = useStore();
  const { navigate } = useRouter();
  const issue = issues.find((i) => i.id === id);
  const [title, setTitle] = useState(issue?.title ?? "");
  const [desc, setDesc] = useState(issue?.description ?? "");
  const [labelText, setLabelText] = useState("");

  useEffect(() => {
    setTitle(issue?.title ?? "");
    setDesc(issue?.description ?? "");
  }, [issue?.id, issue?.title, issue?.description]);

  if (!issue) return <EmptyState title="Tehtävää ei löytynyt" />;

  const save = async (patch: Partial<Issue>) => {
    const prev = issue;
    upsertIssue({ ...issue, ...patch });
    try {
      upsertIssue(await api.patch<Issue>(`/issues/${issue.id}`, patch));
    } catch (e) {
      upsertIssue(prev);
      toast((e as Error).message);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Poistetaanko tehtävä "${issue.title}"?`)) return;
    await api.del(`/issues/${issue.id}`);
    removeIssue(issue.id);
    toast("Tehtävä poistettu");
    navigate("/tehtavat");
  };

  const assignee = users.find((u) => u.id === issue.assignee_id);

  return (
    <div className="detail">
      <header className="detail-head">
        <button className="icon-btn" onClick={() => history.length > 1 ? history.back() : navigate("/tehtavat")} aria-label="Takaisin">
          <Icon name="back" />
        </button>
        <span className="muted">Tehtävät › T-{issue.id}</span>
        <span className="spacer" />
        <button className="icon-btn" onClick={remove} aria-label="Poista"><Icon name="trash" /></button>
      </header>
      <div className="detail-body">
        <div className="detail-titlebox">
          <input
            className="detail-title"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== issue.title && save({ title })}
            onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
          />
          <textarea
            className="detail-desc"
            placeholder="Lisää kuvaus…"
            value={desc}
            rows={Math.max(3, desc.split("\n").length + 1)}
            onChange={(e) => setDesc(e.target.value)}
            onBlur={() => desc !== (issue.description ?? "") && save({ description: desc })}
          />
        </div>
        <main className="detail-main">
          <Timeline entityType="issue" entityId={issue.id} refreshKey={issue.updated_at} />
        </main>
        <aside className="detail-side">
          <div className="prop">
            <span className="prop-label">Tila</span>
            <label className="prop-value">
              <StatusIcon status={issue.status} />
              <select value={issue.status} onChange={(e) => save({ status: e.target.value as Issue["status"] })}>
                {ISSUE_STATUSES.map((s) => <option key={s} value={s}>{ISSUE_STATUS_LABELS[s]}</option>)}
              </select>
            </label>
          </div>
          <div className="prop">
            <span className="prop-label">Prioriteetti</span>
            <label className="prop-value">
              <PriorityIcon priority={issue.priority} />
              <select value={issue.priority} onChange={(e) => save({ priority: Number(e.target.value) })}>
                {PRIORITY_LABELS.map((l, i) => <option key={i} value={i}>{l}</option>)}
              </select>
            </label>
          </div>
          <div className="prop">
            <span className="prop-label">Vastuuhenkilö</span>
            <label className="prop-value">
              <Avatar user={assignee} size={18} />
              <select value={issue.assignee_id ?? ""} onChange={(e) => save({ assignee_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Ei vastuuhenkilöä</option>
                {users.filter((u) => u.active || u.id === issue.assignee_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </select>
            </label>
          </div>
          <div className="prop">
            <span className="prop-label">Kohde</span>
            <label className="prop-value">
              <Icon name="building" size={14} />
              <select value={issue.property_id ?? ""} onChange={(e) => save({ property_id: e.target.value ? Number(e.target.value) : null })}>
                <option value="">Ei kohdetta</option>
                {properties.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
              </select>
            </label>
            {issue.property_id && <Link to={`/kohteet/${issue.property_id}`} className="prop-link">Avaa kohde →</Link>}
          </div>
          <div className="prop">
            <span className="prop-label">Eräpäivä</span>
            <label className="prop-value">
              <Icon name="calendar" size={14} />
              <input type="date" value={issue.due_date ?? ""} onChange={(e) => save({ due_date: e.target.value || null })} />
            </label>
          </div>
          <div className="prop">
            <span className="prop-label">Tunnisteet</span>
            <div className="labels-edit">
              {issue.labels.map((l) => (
                <button key={l} className="label label-removable" onClick={() => save({ labels: issue.labels.filter((x) => x !== l) })} title="Poista tunniste">
                  {l} ×
                </button>
              ))}
              <input
                placeholder="+ tunniste"
                value={labelText}
                onChange={(e) => setLabelText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && labelText.trim()) {
                    if (!issue.labels.includes(labelText.trim())) save({ labels: [...issue.labels, labelText.trim()] });
                    setLabelText("");
                  }
                }}
              />
            </div>
          </div>
          <div className="prop prop-meta muted">
            Luonut {userName(issue.created_by)} {fmtDate(issue.created_at)}
            {issue.completed_at && <><br />Valmistunut {fmtDate(issue.completed_at)}</>}
          </div>
        </aside>
      </div>
    </div>
  );
}
