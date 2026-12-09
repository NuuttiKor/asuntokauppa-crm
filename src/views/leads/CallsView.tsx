// Puhelut: sivuston puhelinnumeroklikkaukset, jotka myyjä kirjaa henkilöön ja liidiin tai ohittaa.
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { EmptyState, Modal, fmtDate, fmtRelative } from "../../components/ui";
import { Icon } from "../../components/icons";
import { bumpLeads, useApiData, type CallItem, type ContactItem } from "../../leadsStore";
import { LIcon, WarmthBadge, fmtPhone } from "./common";

type Status = CallItem["status"];

function clock(iso: string) {
  const d = new Date(iso);
  const today = new Date().toDateString() === d.toDateString();
  const t = d.toLocaleTimeString("fi-FI", { hour: "2-digit", minute: "2-digit" });
  return today ? `Tänään ${t}` : `${d.toLocaleDateString("fi-FI", { day: "numeric", month: "numeric" })} ${t}`;
}

export function HandleCallModal({ call, onClose, onDone }: { call: CallItem; onClose: () => void; onDone: (leadId: number) => void }) {
  const { properties, toast } = useStore();
  const [mode, setMode] = useState<"existing" | "new">(call.contact ? "existing" : "new");
  const [picked, setPicked] = useState<{ id: number; name: string | null; phone: string | null; email: string | null } | null>(call.contact);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ContactItem[]>([]);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [property, setProperty] = useState<number | "">(call.property_id ?? "");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (mode !== "existing" || q.trim().length < 2) { setResults([]); return; }
    const t = window.setTimeout(() => {
      api.get<ContactItem[]>(`/contacts?q=${encodeURIComponent(q.trim())}&limit=8`).then(setResults).catch(() => {});
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, mode]);

  const valid = mode === "existing" ? !!picked : !!(name.trim() || phone.trim() || email.trim());
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    try {
      const r = await api.post<{ lead_id: number; lead_created: boolean }>(`/calls/${call.id}/handle`, {
        action: "kirjaa",
        ...(mode === "existing" ? { contact_id: picked!.id } : { name, phone, email }),
        property_id: property === "" ? null : property,
        notes,
      });
      bumpLeads();
      toast(r.lead_created ? "Soitto kirjattu, uusi liidi luotu" : "Soitto kirjattu olemassa olevaan liidiin");
      onDone(r.lead_id);
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal title="Kirjaa soitto" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <div className="seg" role="tablist">
          <button type="button" className={`seg-btn ${mode === "existing" ? "seg-active" : ""}`} onClick={() => setMode("existing")}>Olemassa oleva henkilö</button>
          <button type="button" className={`seg-btn ${mode === "new" ? "seg-active" : ""}`} onClick={() => setMode("new")}>Uusi henkilö</button>
        </div>
        {mode === "existing" ? (
          picked ? (
            <div className="hc-picked">
              <div>
                <strong>{picked.name || picked.email || fmtPhone(picked.phone)}</strong>
                <div className="muted small">{[fmtPhone(picked.phone), picked.email].filter(Boolean).join(" · ")}</div>
              </div>
              <button type="button" className="btn btn-small" onClick={() => setPicked(null)}>Vaihda</button>
            </div>
          ) : (
            <div className="hc-search">
              <input autoFocus type="search" placeholder="Hae nimellä, puhelimella tai sähköpostilla…" value={q} onChange={(e) => setQ(e.target.value)} />
              {results.length > 0 && (
                <ul className="hc-results">
                  {results.map((r) => (
                    <li key={r.id}>
                      <button type="button" onClick={() => setPicked(r)}>
                        <strong>{r.name || r.email || fmtPhone(r.phone)}</strong>
                        <span className="muted small">{[fmtPhone(r.phone), r.email].filter(Boolean).join(" · ")}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              )}
              {q.trim().length >= 2 && !results.length && <div className="muted small">Ei osumia. Valitse ”Uusi henkilö”.</div>}
            </div>
          )
        ) : (
          <>
            <input className="input-title" autoFocus placeholder="Soittajan nimi" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            <div className="grid-2">
              <label>Puhelin<input type="tel" inputMode="tel" placeholder="040 123 4567" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" /></label>
              <label>Sähköposti<input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></label>
            </div>
          </>
        )}
        <div className="grid-2">
          <label>Kohde
            <select value={property} onChange={(e) => setProperty(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Ei kohdetta</option>
              {properties.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
        </div>
        <textarea className="input-desc hc-notes" rows={3} placeholder="Mitä puhelussa sovittiin?" value={notes} onChange={(e) => setNotes(e.target.value)} />
        <div className="modal-foot">
          <span className="muted small hide-mobile">Luo liidin (lähde: puhelu) tai liittää avoimeen liidiin.</span>
          <button className="btn btn-primary" disabled={!valid || saving}>Kirjaa soitto</button>
        </div>
      </form>
    </Modal>
  );
}

export function CallCard({ call, onHandle, onSkip }: { call: CallItem; onHandle: () => void; onSkip: () => void }) {
  const { userName } = useStore();
  const known = call.contact;
  return (
    <article className={`call-card ${call.status !== "uusi" ? "call-done" : ""}`}>
      <div className={`call-icon ${known ? "call-known" : ""}`}><LIcon name="phone" size={18} /></div>
      <div className="call-main">
        <div className="call-top">
          {known
            ? <Link to={`/henkilot/${known.id}`} className="call-who">{known.name || known.email || fmtPhone(known.phone)}</Link>
            : <span className="call-who">Tuntematon kävijä</span>}
          <WarmthBadge score={call.score} />
          <span className="spacer" />
          <span className="muted small" title={new Date(call.created_at).toLocaleString("fi-FI")}>{clock(call.created_at)}</span>
        </div>
        <div className="call-line">
          {call.property_id && call.property_title
            ? <Link to={`/kohteet/${call.property_id}`} className="call-prop"><Icon name="building" size={12} />{call.property_title}</Link>
            : <span className="muted">Ei kohdetta</span>}
          {call.phone_clicked && <span className="muted"> · klikkasi numeroa {fmtPhone(call.phone_clicked)}</span>}
        </div>
        {call.recent_views.length > 0 && (
          <div className="call-views">
            <span className="muted small">Katsellut 30 pv:</span>
            {call.recent_views.map((v) => (
              <Link key={v.property_id} to={`/kohteet/${v.property_id}`} className="chip">{v.title}{v.views > 1 && <b> ×{v.views}</b>}</Link>
            ))}
          </div>
        )}
        <div className="muted small">
          {call.visitor
            ? `${known ? "Tunnettu kävijä" : "Kävijä"} · ${call.visitor.sessions} ${call.visitor.sessions === 1 ? "käynti" : "käyntiä"}, ensimmäinen ${fmtDate(call.visitor.first_seen)}`
            : "Kävijätietoja ei ole"}
        </div>
        {call.status !== "uusi" && (
          <div className="call-handled small">
            {call.status === "kasitelty" ? "Kirjannut" : "Ohittanut"} {userName(call.handled_by)} {call.handled_at && fmtRelative(call.handled_at)}
            {call.lead_id && <> · <Link to={`/liidit/${call.lead_id}`} className="feed-link">{call.lead_title ?? `L-${call.lead_id}`}</Link></>}
            {call.notes && <div className="call-notes">{call.notes}</div>}
          </div>
        )}
      </div>
      {call.status === "uusi" && (
        <div className="call-actions">
          <button className="btn btn-primary" onClick={onHandle}><LIcon name="check" size={14} />Kirjaa soitto</button>
          <button className="btn" onClick={onSkip}>Ohita</button>
        </div>
      )}
    </article>
  );
}

export function CallsView() {
  const { toast } = useStore();
  const { navigate } = useRouter();
  const [status, setStatus] = useState<Status>("uusi");
  const { data, setData, loading, error } = useApiData<CallItem[]>(`/calls?status=${status}`);
  const [handling, setHandling] = useState<CallItem | null>(null);

  const skip = async (call: CallItem) => {
    setData((d) => d?.filter((x) => x.id !== call.id) ?? d);
    try {
      await api.post(`/calls/${call.id}/handle`, { action: "ohita" });
      bumpLeads();
      toast("Puhelu ohitettu");
    } catch (e) {
      toast((e as Error).message);
      bumpLeads();
    }
  };

  return (
    <>
      <header className="page-head">
        <h1>Puhelut</h1>
        <div className="tabs">
          {([["uusi", "Uudet"], ["kasitelty", "Kirjatut"], ["ohitettu", "Ohitetut"]] as [Status, string][]).map(([s, label]) => (
            <button key={s} className={`tab ${status === s ? "tab-active" : ""}`} onClick={() => setStatus(s)}>
              {label}{s === "uusi" && data && status === "uusi" && data.length > 0 && <span className="muted"> {data.length}</span>}
            </button>
          ))}
        </div>
        <span className="muted small hide-mobile calls-help">Sivuston puhelinnumeroklikkaukset. Kirjaa soitto, kun olet puhunut asiakkaan kanssa.</span>
      </header>
      {loading && !data ? <div className="lb-loading muted">Ladataan…</div>
        : error ? <EmptyState title="Puheluita ei voitu ladata">{error}</EmptyState>
        : !data?.length ? (
          <EmptyState title={status === "uusi" ? "Ei uusia puheluita" : "Ei puheluita"}>
            {status === "uusi" ? "Kun kävijä klikkaa puhelinnumeroa sivustolla, se näkyy täällä." : null}
          </EmptyState>
        ) : (
          <div className="calls">
            {data.map((c) => <CallCard key={c.id} call={c} onHandle={() => setHandling(c)} onSkip={() => skip(c)} />)}
          </div>
        )}
      {handling && (
        <HandleCallModal call={handling} onClose={() => setHandling(null)}
          onDone={(leadId) => { setHandling(null); navigate(`/liidit/${leadId}`); }} />
      )}
    </>
  );
}
