// Henkilöt: ostajat, myyjät ja muut yhteystiedot.
import { useMemo, useState, type FormEvent } from "react";
import { api, ApiError } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { EmptyState, Modal, fmtRelative } from "../../components/ui";
import { Icon } from "../../components/icons";
import { bumpLeads, useApiData, type ContactItem } from "../../leadsStore";
import { CONTACT_KINDS, CONTACT_KIND_LABELS, type ContactKind } from "../../../shared/leads";
import { fmtPhone } from "./common";

function initials(name: string | null | undefined, fallback: string) {
  const s = (name || fallback).trim();
  return s.split(/\s+/).map((x) => x[0]).slice(0, 2).join("").toUpperCase();
}

export function ContactAvatar({ c, size = 32 }: { c: { id: number; name: string | null; email?: string | null }; size?: number }) {
  return <span className="ct-avatar" style={{ width: size, height: size, fontSize: size * 0.38 }}>{initials(c.name, c.email ?? "?")}</span>;
}

export function NewContactModal({ onClose }: { onClose: () => void }) {
  const { toast } = useStore();
  const { navigate } = useRouter();
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [kind, setKind] = useState<ContactKind>("ostaja");
  const [saving, setSaving] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    try {
      const c = await api.post<ContactItem>("/contacts", { name, phone: phone || null, email: email || null, kind });
      bumpLeads();
      toast("Henkilö lisätty");
      onClose();
      navigate(`/henkilot/${c.id}`);
    } catch (err) {
      setSaving(false);
      if (err instanceof ApiError && err.status === 409 && window.confirm(`${err.message}. Avataanko hänen tietonsa?`)) {
        // 409-vastaus kertoo olemassa olevan henkilön; haetaan se hakusanalla
        const found = await api.get<ContactItem[]>(`/contacts?q=${encodeURIComponent(email || phone)}`);
        onClose();
        if (found[0]) navigate(`/henkilot/${found[0].id}`);
      } else toast((err as Error).message);
    }
  };
  return (
    <Modal title="Uusi henkilö" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <input className="input-title" autoFocus placeholder="Nimi" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
        <div className="grid-2">
          <label>Puhelin<input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="040 123 4567" autoComplete="off" /></label>
          <label>Sähköposti<input type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="nimi@esimerkki.fi" autoComplete="off" /></label>
          <label>Tyyppi
            <select value={kind} onChange={(e) => setKind(e.target.value as ContactKind)}>
              {CONTACT_KINDS.map((k) => <option key={k} value={k}>{CONTACT_KIND_LABELS[k]}</option>)}
            </select>
          </label>
        </div>
        <div className="modal-foot">
          <span />
          <button className="btn btn-primary" disabled={saving || !(name.trim() || phone.trim() || email.trim())}>Lisää henkilö</button>
        </div>
      </form>
    </Modal>
  );
}

export function ContactsView() {
  const { data, loading, error } = useApiData<ContactItem[]>("/contacts");
  const [kind, setKind] = useState<ContactKind | "">("");
  const [q, setQ] = useState("");
  const [adding, setAdding] = useState(false);

  const list = useMemo(() => {
    let l = data ?? [];
    if (kind) l = l.filter((c) => c.kind === kind);
    const s = q.trim().toLowerCase();
    if (s) {
      const digits = s.replace(/\D/g, "").replace(/^(358|0)/, "");
      l = l.filter((c) => [c.name, c.email].some((v) => v?.toLowerCase().includes(s)) || (digits.length >= 3 && c.phone?.includes(digits)));
    }
    return l;
  }, [data, kind, q]);

  return (
    <>
      <header className="page-head">
        <h1>Henkilöt</h1>
        <div className="tabs">
          <button className={`tab ${kind === "" ? "tab-active" : ""}`} onClick={() => setKind("")}>Kaikki</button>
          {CONTACT_KINDS.map((k) => (
            <button key={k} className={`tab ${kind === k ? "tab-active" : ""}`} onClick={() => setKind(k)}>
              {k === "ostaja" ? "Ostajat" : k === "myyja" ? "Myyjät" : "Muut"}
            </button>
          ))}
        </div>
        <input className="search ct-search" type="search" placeholder="Hae nimellä, puhelimella…" value={q} onChange={(e) => setQ(e.target.value)} />
        <button className="btn btn-primary hide-mobile" onClick={() => setAdding(true)}><Icon name="plus" size={14} />Uusi henkilö</button>
      </header>
      {loading && !data ? <div className="lb-loading muted">Ladataan…</div>
        : error ? <EmptyState title="Henkilöitä ei voitu ladata">{error}</EmptyState>
        : !list.length ? <EmptyState title={q || kind ? "Ei osumia" : "Ei vielä henkilöitä"}>Henkilöt syntyvät sivuston lomakkeista, puheluista ja uusista liideistä.</EmptyState>
        : (
          <div className="list ct-list">
            {list.map((c) => (
              <Link key={c.id} to={`/henkilot/${c.id}`} className="row ct-row">
                <ContactAvatar c={c} />
                <span className="ct-main">
                  <span className="ct-name">{c.name || c.email || fmtPhone(c.phone) || `#${c.id}`}</span>
                  <span className="muted small ct-sub">{[fmtPhone(c.phone), c.email].filter(Boolean).join(" · ") || "Ei yhteystietoja"}</span>
                </span>
                <span className="row-meta">
                  <span className={`kind-badge kind-${c.kind}`}>{CONTACT_KIND_LABELS[c.kind]}</span>
                  {(c.open_leads ?? 0) > 0 && <span className="chip">{c.open_leads} avointa</span>}
                  {c.marketing_ok ? <span className="chip hide-mobile" title="Markkinointilupa">Markkinointilupa</span> : null}
                  <span className="muted small hide-mobile ct-updated">{fmtRelative(c.updated_at)}</span>
                </span>
              </Link>
            ))}
          </div>
        )}
      {adding && <NewContactModal onClose={() => setAdding(false)} />}
    </>
  );
}
