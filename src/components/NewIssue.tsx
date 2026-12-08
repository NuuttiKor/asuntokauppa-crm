import { useState, type FormEvent } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { Modal } from "./ui";
import { ISSUE_STATUSES, ISSUE_STATUS_LABELS, PRIORITY_LABELS, type Issue, type IssueStatus } from "../../shared/constants";

export function NewIssueModal({ onClose, defaults }: { onClose: () => void; defaults?: Partial<Issue> }) {
  const { users, properties, me, upsertIssue, toast } = useStore();
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [status, setStatus] = useState<IssueStatus>(defaults?.status ?? "todo");
  const [priority, setPriority] = useState(defaults?.priority ?? 0);
  const [assignee, setAssignee] = useState<number | "">(defaults?.assignee_id ?? me?.id ?? "");
  const [property, setProperty] = useState<number | "">(defaults?.property_id ?? "");
  const [due, setDue] = useState("");
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      const issue = await api.post<Issue>("/issues", {
        title, description, status, priority,
        assignee_id: assignee === "" ? null : assignee,
        property_id: property === "" ? null : property,
        due_date: due || null,
      });
      upsertIssue(issue);
      toast("Tehtävä luotu");
      onClose();
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal title="Uusi tehtävä" onClose={onClose}>
      <form onSubmit={submit} className="form"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.requestSubmit(); }}>
        <input className="input-title" autoFocus placeholder="Tehtävän otsikko" value={title} onChange={(e) => setTitle(e.target.value)} />
        <textarea className="input-desc" placeholder="Kuvaus (valinnainen)" rows={3} value={description} onChange={(e) => setDescription(e.target.value)} />
        <div className="chips-row">
          <select className="chip-select" value={status} onChange={(e) => setStatus(e.target.value as IssueStatus)} aria-label="Tila">
            {ISSUE_STATUSES.map((s) => <option key={s} value={s}>{ISSUE_STATUS_LABELS[s]}</option>)}
          </select>
          <select className="chip-select" value={priority} onChange={(e) => setPriority(Number(e.target.value))} aria-label="Prioriteetti">
            {PRIORITY_LABELS.map((l, i) => <option key={i} value={i}>{l}</option>)}
          </select>
          <select className="chip-select" value={assignee} onChange={(e) => setAssignee(e.target.value ? Number(e.target.value) : "")} aria-label="Vastuuhenkilö">
            <option value="">Ei vastuuhenkilöä</option>
            {users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
          <select className="chip-select" value={property} onChange={(e) => setProperty(e.target.value ? Number(e.target.value) : "")} aria-label="Kohde">
            <option value="">Ei kohdetta</option>
            {properties.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
          </select>
          <input className="chip-select" type="date" value={due} onChange={(e) => setDue(e.target.value)} aria-label="Eräpäivä" />
        </div>
        <div className="modal-foot">
          <span className="muted hide-mobile">⌘ + Enter tallentaa</span>
          <button className="btn btn-primary" disabled={!title.trim() || saving}>Luo tehtävä</button>
        </div>
      </form>
    </Modal>
  );
}
