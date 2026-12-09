// Ideapankin lappu, idean tiedot (muokkaus, tykkäykset, kommentit, tehtäväksi) ja lisäyslomakkeet.
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { Avatar, Modal, fmtDate, fmtRelative } from "../../components/ui";
import { Icon } from "../../components/icons";
import { PRIORITY_LABELS, type Activity, type Issue } from "../../../shared/constants";
import {
  IDEA_COLORS, IDEA_COLOR_LABELS, IDEA_STATUSES, IDEA_STATUS_LABELS,
  type Idea, type IdeaColor, type IdeaComment, type IdeaGroup, type IdeaStatus,
} from "../../../shared/ideas";

export type NewIdeaDefaults = { group_id?: number | null; x?: number; y?: number };

// ---------------------------------------------------------------------------
// Lapun sisältö (taulu ja lista)
// ---------------------------------------------------------------------------

export function NoteBody({ idea, compact }: { idea: Idea; compact?: boolean }) {
  const { users, me } = useStore();
  const author = users.find((u) => u.id === idea.created_by);
  const mine = !!me && idea.voters.includes(me.id);
  return (
    <>
      {idea.status !== "uusi" && <span className={`idea-status st-${idea.status}`}>{IDEA_STATUS_LABELS[idea.status]}</span>}
      <div className="note-title">{idea.title}</div>
      {idea.body && <div className={`note-text ${compact ? "note-text-compact" : ""}`}>{idea.body}</div>}
      <div className="note-foot">
        <Avatar user={author} size={18} />
        <span className="note-author">{author?.name.split(" ")[0] ?? "Järjestelmä"}</span>
        <span className="spacer" />
        {idea.issue_id && <span title="Ideasta on tehty tehtävä"><Icon name="issues" size={12} /></span>}
        {idea.comment_count > 0 && <span title="Kommentit">💬 {idea.comment_count}</span>}
        {idea.votes > 0 && <span className={mine ? "note-voted" : ""} title="Tykkäykset">👍 {idea.votes}</span>}
      </div>
    </>
  );
}

function ColorPicker({ value, onChange }: { value: IdeaColor; onChange: (c: IdeaColor) => void }) {
  return (
    <div className="swatches" role="radiogroup" aria-label="Lapun väri">
      {IDEA_COLORS.map((c) => (
        <button type="button" key={c} role="radio" aria-checked={value === c} aria-label={IDEA_COLOR_LABELS[c]} title={IDEA_COLOR_LABELS[c]}
          className={`swatch note-${c} ${value === c ? "on" : ""}`} onClick={() => onChange(c)} />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Uusi idea / uusi alue
// ---------------------------------------------------------------------------

export function NewIdeaModal({ groups, defaults, onClose, onCreated }: {
  groups: IdeaGroup[]; defaults: NewIdeaDefaults; onClose: () => void; onCreated: (i: Idea) => void;
}) {
  const { toast } = useStore();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [color, setColor] = useState<IdeaColor>("keltainen");
  const [group, setGroup] = useState<number | "">(defaults.group_id ?? "");
  const [saving, setSaving] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    setSaving(true);
    try {
      // Taululta kaksoisnapsautuksella: lappu siihen kohtaan. Jos aluetta vaihdettiin, palvelin etsii alueelta vapaan paikan.
      const pos = defaults.x != null && (group === "" ? null : group) === (defaults.group_id ?? null) ? { x: defaults.x, y: defaults.y } : {};
      onCreated(await api.post<Idea>("/ideas", { title, body, color, group_id: group === "" ? null : group, ...pos }));
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal title="Uusi idea" onClose={onClose}>
      <form onSubmit={submit} className="form"
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.requestSubmit(); }}>
        <input className="input-title" autoFocus placeholder="Idea lyhyesti, esim. Asiakasilta sijoittajille" value={title} maxLength={200} onChange={(e) => setTitle(e.target.value)} />
        <textarea className="input-desc" placeholder="Tarkemmin (valinnainen): miksi, kenelle, mitä se vaatisi…" rows={4} value={body} onChange={(e) => setBody(e.target.value)} />
        <div className="idea-form-row">
          <label className="small muted">Alue
            <select className="chip-select" value={group} onChange={(e) => setGroup(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Ilman aluetta</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </label>
          <div className="small muted">Väri<ColorPicker value={color} onChange={setColor} /></div>
        </div>
        <div className="modal-foot">
          <span className="muted small">Idea tallentuu sinun nimelläsi.</span>
          <button className="btn btn-primary" disabled={!title.trim() || saving}>Lisää idea</button>
        </div>
      </form>
    </Modal>
  );
}

export function NewGroupModal({ onClose, onCreated }: { onClose: () => void; onCreated: (g: IdeaGroup) => void }) {
  const { toast } = useStore();
  const [title, setTitle] = useState("");
  const [color, setColor] = useState<IdeaColor>("vihrea");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!title.trim()) return;
    try { onCreated(await api.post<IdeaGroup>("/ideas/groups", { title, color })); } catch (err) { toast((err as Error).message); }
  };
  return (
    <Modal title="Uusi alue taululle" onClose={onClose}>
      <form onSubmit={submit} className="form">
        <input className="input-title" autoFocus placeholder="Alueen nimi, esim. Yhteistyökumppanit" value={title} maxLength={80} onChange={(e) => setTitle(e.target.value)} />
        <div className="small muted">Väri<ColorPicker value={color} onChange={setColor} /></div>
        <div className="modal-foot">
          <span className="muted small">Alueen voi siirtää ja venyttää taululla.</span>
          <button className="btn btn-primary" disabled={!title.trim()}>Lisää alue</button>
        </div>
      </form>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Idean tiedot
// ---------------------------------------------------------------------------

export function IdeaModal({ idea, groups, onClose, onChange, onDeleted }: {
  idea: Idea; groups: IdeaGroup[]; onClose: () => void; onChange: (i: Idea) => void; onDeleted: (id: number) => void;
}) {
  const { users, me, toast, upsertIssue, issues } = useStore();
  const [title, setTitle] = useState(idea.title);
  const [body, setBody] = useState(idea.body ?? "");
  const [link, setLink] = useState(idea.link_url ?? "");
  const [comments, setComments] = useState<IdeaComment[]>([]);
  const [history, setHistory] = useState<Activity[]>([]);
  const [comment, setComment] = useState("");
  const [toTask, setToTask] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const name = (id: number | null) => users.find((u) => u.id === id)?.name ?? "Järjestelmä";

  useEffect(() => {
    api.get<IdeaComment[]>(`/ideas/${idea.id}/comments`).then(setComments).catch(() => {});
    api.get<Activity[]>(`/activity?entity_type=idea&entity_id=${idea.id}&limit=30`).then(setHistory).catch(() => {});
  }, [idea.id, refresh]);

  const save = async (patch: Record<string, unknown>) => {
    try { onChange(await api.patch<Idea>(`/ideas/${idea.id}`, patch)); setRefresh((r) => r + 1); } catch (e) { toast((e as Error).message); }
  };
  const saveText = () => {
    const patch: Record<string, unknown> = {};
    if (title.trim() && title.trim() !== idea.title) patch.title = title;
    if ((body.trim() || null) !== idea.body) patch.body = body;
    if ((link.trim() || null) !== idea.link_url) patch.link_url = link;
    if (!title.trim()) setTitle(idea.title);
    if (Object.keys(patch).length) save(patch);
  };
  const vote = async () => {
    try { onChange(await api.post<Idea>(`/ideas/${idea.id}/vote`, {})); setRefresh((r) => r + 1); } catch (e) { toast((e as Error).message); }
  };
  const addComment = async (e: FormEvent) => {
    e.preventDefault();
    if (!comment.trim()) return;
    try {
      const c = await api.post<IdeaComment>(`/ideas/${idea.id}/comments`, { body: comment });
      setComments((l) => [...l, c]);
      setComment("");
      onChange({ ...idea, comment_count: idea.comment_count + 1 });
    } catch (err) { toast((err as Error).message); }
  };
  const remove = async () => {
    if (!window.confirm(`Poistetaanko idea "${idea.title}" pysyvästi? Jos idea ei ole nyt ajankohtainen, voit myös merkitä sen tilaan Ei nyt.`)) return;
    try { await api.del(`/ideas/${idea.id}`); toast("Idea poistettu"); onDeleted(idea.id); } catch (e) { toast((e as Error).message); }
  };

  const mine = !!me && idea.voters.includes(me.id);
  const canDelete = !!me && (me.is_admin || idea.created_by === me.id);
  const task = idea.issue_id ? issues.find((i) => i.id === idea.issue_id) : undefined;

  return (
    <Modal title="Idea" onClose={() => { saveText(); onClose(); }}>
      <div className={`idea-detail note-${idea.color}`}>
        <input className="input-title" value={title} maxLength={200} aria-label="Otsikko" onChange={(e) => setTitle(e.target.value)} onBlur={saveText} />
        <textarea className="input-desc" rows={4} placeholder="Kirjoita tarkemmin: miksi, kenelle, mitä se vaatisi…" value={body}
          onChange={(e) => setBody(e.target.value)} onBlur={saveText} />
        <input className="idea-link" placeholder="Linkki (valinnainen), esim. esimerkki tai artikkeli" value={link} onChange={(e) => setLink(e.target.value)} onBlur={saveText} />
        {idea.link_url && /^https?:\/\//.test(idea.link_url) && <a className="small idea-link-open" href={idea.link_url} target="_blank" rel="noreferrer noopener">Avaa linkki ↗</a>}

        <div className="idea-form-row">
          <label className="small muted">Tila
            <select className="chip-select" value={idea.status} onChange={(e) => save({ status: e.target.value as IdeaStatus })}>
              {IDEA_STATUSES.map((s) => <option key={s} value={s}>{IDEA_STATUS_LABELS[s]}</option>)}
            </select>
          </label>
          <label className="small muted">Alue
            <select className="chip-select" value={idea.group_id ?? ""} onChange={(e) => save({ group_id: e.target.value ? Number(e.target.value) : null })}>
              <option value="">Ilman aluetta</option>
              {groups.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
            </select>
          </label>
          <div className="small muted">Väri<ColorPicker value={idea.color} onChange={(c) => save({ color: c })} /></div>
        </div>

        <div className="idea-actions">
          <button className={`btn ${mine ? "btn-voted" : ""}`} onClick={vote} aria-pressed={mine}>👍 {mine ? "Tykkäät" : "Tykkää"}{idea.votes ? ` · ${idea.votes}` : ""}</button>
          {idea.votes > 0 && <span className="small muted">{idea.voters.map(name).join(", ")}</span>}
          <span className="spacer" />
          {idea.issue_id
            ? <Link to={`/tehtavat/${idea.issue_id}`} className="btn"><Icon name="issues" size={14} /> Avaa tehtävä{task ? `: ${task.title.slice(0, 30)}` : ""}</Link>
            : <button className="btn btn-primary" onClick={() => setToTask((v) => !v)}><Icon name="issues" size={14} /> Tee tehtäväksi</button>}
        </div>
        {toTask && !idea.issue_id && (
          <ToTask idea={idea} onDone={async (i) => {
            onChange(i);
            setToTask(false);
            setRefresh((r) => r + 1);
            if (i.issue_id) api.get<Issue>(`/issues/${i.issue_id}`).then(upsertIssue).catch(() => {});
            toast("Tehtävä luotu, idea on nyt tilassa Tehdään");
          }} />
        )}

        <div className="idea-meta small muted">
          Lisännyt <strong>{name(idea.created_by)}</strong> {fmtDate(idea.created_at)}
          {idea.updated_by && idea.updated_at !== idea.created_at && <> · muokannut {name(idea.updated_by)} {fmtRelative(idea.updated_at)}</>}
        </div>

        <h3 className="idea-h">Kommentit</h3>
        <ul className="idea-comments">
          {comments.map((c) => (
            <li key={c.id}>
              <Avatar user={users.find((u) => u.id === c.user_id)} size={22} />
              <div>
                <div className="small"><strong>{name(c.user_id)}</strong> <span className="muted">{fmtRelative(c.created_at)}</span></div>
                <div className="idea-comment-body">{c.body}</div>
              </div>
            </li>
          ))}
          {!comments.length && <li className="muted small">Ei vielä kommentteja. Mitä mieltä olet ideasta?</li>}
        </ul>
        <form className="idea-comment-form" onSubmit={addComment}>
          <textarea rows={2} placeholder="Kirjoita kommentti…" value={comment} onChange={(e) => setComment(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.form?.requestSubmit(); }} />
          <button className="btn" disabled={!comment.trim()}>Lähetä</button>
        </form>

        {history.length > 0 && (
          <details className="idea-history">
            <summary className="small muted">Historia ({history.length})</summary>
            <ul>
              {history.map((a) => (
                <li key={a.id} className="small"><strong>{name(a.user_id)}</strong> {String(a.changes?.kuvaus?.[1] ?? a.action)} <span className="muted">{fmtRelative(a.created_at)}</span></li>
              ))}
            </ul>
          </details>
        )}

        {canDelete && <div className="idea-delete"><button className="link-btn small muted" onClick={remove}><Icon name="trash" size={12} /> Poista idea</button></div>}
      </div>
    </Modal>
  );
}

function ToTask({ idea, onDone }: { idea: Idea; onDone: (i: Idea) => void }) {
  const { users, me, toast } = useStore();
  const [assignee, setAssignee] = useState<number | "">(me?.id ?? "");
  const [due, setDue] = useState("");
  const [priority, setPriority] = useState(0);
  const [saving, setSaving] = useState(false);
  const submit = async () => {
    setSaving(true);
    try { onDone(await api.post<Idea>(`/ideas/${idea.id}/issue`, { assignee_id: assignee || null, due_date: due || null, priority })); }
    catch (e) { toast((e as Error).message); setSaving(false); }
  };
  return (
    <div className="idea-totask">
      <div className="small">Ideasta tulee tehtävä Tehtävät-sivulle samalla otsikolla ja kuvauksella.</div>
      <div className="idea-form-row">
        <label className="small muted">Vastuuhenkilö
          <select className="chip-select" value={assignee} onChange={(e) => setAssignee(e.target.value ? Number(e.target.value) : "")}>
            {users.filter((u) => u.active).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
        <label className="small muted">Eräpäivä
          <input className="chip-select" type="date" value={due} onChange={(e) => setDue(e.target.value)} />
        </label>
        <label className="small muted">Prioriteetti
          <select className="chip-select" value={priority} onChange={(e) => setPriority(Number(e.target.value))}>
            {PRIORITY_LABELS.map((l, i) => <option key={i} value={i}>{l}</option>)}
          </select>
        </label>
      </div>
      <div><button className="btn btn-primary" disabled={saving} onClick={submit}>Luo tehtävä</button></div>
    </div>
  );
}
