import { useEffect, useMemo, useState, type FormEvent } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { Icon } from "../../components/icons";
import { Avatar, EmptyState, Modal, fmtRelative } from "../../components/ui";
import {
  CONTRACT_KIND_LABELS, CONTRACT_STATUSES, CONTRACT_STATUS_LABELS, suggestKind,
  type Contract, type ContractStatus,
} from "../../../shared/contracts";
import type { Property } from "../../../shared/constants";
import { ContractStatusBadge, contractRef, useTemplates, type ContractListItem } from "./common";

export function NewContractModal({ propertyId, onClose }: { propertyId?: number | null; onClose: () => void }) {
  const { properties, toast } = useStore();
  const { navigate } = useRouter();
  const { templates } = useTemplates();
  const [pid, setPid] = useState<string>(propertyId ? String(propertyId) : "");
  const [tid, setTid] = useState<string>("");
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState(false);
  const property = properties.find((p) => p.id === Number(pid));

  // Valitaan kohdetyyppiin sopiva pohja automaattisesti.
  useEffect(() => {
    if (!templates?.length) return;
    const kind = suggestKind(property?.property_type);
    const best = templates.find((t) => t.kind === kind && t.approved_at) ?? templates.find((t) => t.kind === kind) ?? templates[0];
    setTid(String(best.id));
  }, [templates, property?.property_type]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!tid) return;
    setSaving(true);
    try {
      const c = await api.post<Contract>("/contracts", { template_id: Number(tid), property_id: pid ? Number(pid) : null, title });
      toast("Kauppakirja luotu");
      onClose();
      navigate(`/kauppakirjat/${c.id}`);
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };
  const tpl = templates?.find((t) => t.id === Number(tid));

  return (
    <Modal title="Uusi kauppakirja" onClose={onClose}>
      <form className="form" onSubmit={submit}>
        <input className="input-title" autoFocus placeholder={`Kauppakirja – ${property?.title ?? "kohteen nimi"}`}
          value={title} onChange={(e) => setTitle(e.target.value)} />
        <div className="grid-2">
          <label>Kohde
            <select value={pid} onChange={(e) => setPid(e.target.value)}>
              <option value="">Ei kohdetta (täytetään käsin)</option>
              {properties.filter((p) => p.status !== "arkisto" || p.id === propertyId).map((p: Property) => (
                <option key={p.id} value={p.id}>{p.title}</option>
              ))}
            </select>
          </label>
          <label>Pohja
            <select value={tid} onChange={(e) => setTid(e.target.value)} disabled={!templates}>
              {!templates && <option>Ladataan…</option>}
              {templates?.map((t) => (
                <option key={t.id} value={t.id}>{t.name}{t.approved_at ? " ✓" : ""}</option>
              ))}
            </select>
          </label>
        </div>
        {tpl && (
          <div className={`ck-banner ${tpl.approved_at ? "ck-banner-ok" : "ck-banner-warn"}`}>
            {CONTRACT_KIND_LABELS[tpl.kind]}.{" "}
            {tpl.approved_at
              ? "Pohja on merkitty juristin tarkistamaksi."
              : "Pohjaa ei ole vielä tarkistettu juristilla. Voit laatia luonnoksen, mutta tarkistuta pohja ennen allekirjoitusta."}
          </div>
        )}
        <p className="muted small" style={{ margin: 0 }}>
          Kohteen osoite, koko ja hinta täytetään valmiiksi. Myyjät, ostajat ja muut tiedot täytät seuraavaksi.
        </p>
        <div className="modal-foot">
          <span />
          <button className="btn btn-primary" disabled={!tid || saving}>Luo kauppakirja</button>
        </div>
      </form>
    </Modal>
  );
}

export function ContractsList() {
  const { users, userName } = useStore();
  const [items, setItems] = useState<ContractListItem[] | null>(null);
  const [status, setStatus] = useState<ContractStatus | "kaikki">("kaikki");
  const [q, setQ] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => { api.get<ContractListItem[]>("/contracts").then(setItems).catch(() => setItems([])); }, []);

  const visible = useMemo(() => {
    let l = items ?? [];
    if (status === "kaikki") l = l.filter((c) => c.status !== "peruttu");
    else l = l.filter((c) => c.status === status);
    if (q.trim()) {
      const s = q.toLowerCase();
      l = l.filter((c) => [c.title, c.property_title, ...c.myyjat, ...c.ostajat].some((v) => v?.toLowerCase().includes(s)));
    }
    return l;
  }, [items, status, q]);
  const count = (s: ContractStatus) => (items ?? []).filter((c) => c.status === s).length;

  return (
    <>
      <header className="page-head">
        <h1>Kauppakirjat</h1>
        <div className="tabs tabs-scroll">
          <button className={`tab ${status === "kaikki" ? "tab-active" : ""}`} onClick={() => setStatus("kaikki")}>Kaikki</button>
          {CONTRACT_STATUSES.map((s) => (
            <button key={s} className={`tab ${status === s ? "tab-active" : ""}`} onClick={() => setStatus(s)}>
              {CONTRACT_STATUS_LABELS[s]} <span className="muted">{count(s)}</span>
            </button>
          ))}
        </div>
        <input className="search" placeholder="Hae nimellä tai kohteella…" value={q} onChange={(e) => setQ(e.target.value)} />
        <Link to="/kauppakirjat/pohjat" className="btn">Pohjat</Link>
        <button className="btn btn-primary" onClick={() => setCreating(true)}><Icon name="plus" size={14} />Uusi kauppakirja</button>
      </header>
      {items === null ? (
        <div className="page-pad muted">Ladataan…</div>
      ) : visible.length === 0 ? (
        <EmptyState title={items.length ? "Ei hakuehtoja vastaavia kauppakirjoja" : "Ei vielä kauppakirjoja"}>
          Laadi kauppakirja tästä tai kohteen sivulta. Tiedot täytetään valmiiseen pohjaan ja tulostetaan PDF:ksi.
        </EmptyState>
      ) : (
        <div className="ck-list">
          {visible.map((c) => (
            <Link key={c.id} to={`/kauppakirjat/${c.id}`} className="ck-row">
              <span className="muted small ck-col-id">{contractRef(c.id)}</span>
              <span style={{ minWidth: 0 }}>
                <div className="ck-row-title">{c.title}</div>
                <div className="ck-row-sub">{c.property_title ?? "Ei kohdetta"} · {c.template_name ?? ""}</div>
              </span>
              <span className="ck-row-sub ck-col-parties">
                {c.myyjat.length ? `Myyjä: ${c.myyjat.join(", ")}` : "Myyjä puuttuu"}<br />
                {c.ostajat.length ? `Ostaja: ${c.ostajat.join(", ")}` : "Ostaja puuttuu"}
              </span>
              <span><ContractStatusBadge status={c.status} /></span>
              <span className="ck-row-sub ck-col-meta" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Avatar user={users.find((u) => u.id === (c.updated_by ?? c.created_by))} size={18} />
                {userName(c.updated_by ?? c.created_by).split(" ")[0]} · {fmtRelative(c.updated_at)}
              </span>
            </Link>
          ))}
        </div>
      )}
      {creating && <NewContractModal onClose={() => setCreating(false)} />}
    </>
  );
}

/** Kohteen sivulla näytettävä kauppakirjaosio. */
export function PropertyContracts({ propertyId }: { propertyId: number }) {
  const [items, setItems] = useState<ContractListItem[] | null>(null);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    api.get<ContractListItem[]>(`/contracts?property_id=${propertyId}`).then(setItems).catch(() => setItems([]));
  }, [propertyId]);
  return (
    <section>
      <div className="section-head">
        <h3 className="section-title">Kauppakirjat</h3>
        <button className="btn btn-small" onClick={() => setCreating(true)}><Icon name="plus" size={12} />Laadi kauppakirja</button>
      </div>
      {items && items.length > 0 ? (
        <div className="ck-prop-list">
          {items.map((c) => (
            <Link key={c.id} to={`/kauppakirjat/${c.id}`} className="ck-prop-row">
              <Icon name="doc" size={14} />
              <span style={{ flex: 1, minWidth: 0 }}>
                <div className="ck-row-title">{c.title}</div>
                <div className="ck-row-sub">{[...c.myyjat, ...c.ostajat].join(", ") || "Osapuolet puuttuvat"} · {fmtRelative(c.updated_at)}</div>
              </span>
              <ContractStatusBadge status={c.status} />
            </Link>
          ))}
        </div>
      ) : (
        <div className="muted small">{items ? "Kohteelle ei ole vielä laadittu kauppakirjaa." : "Ladataan…"}</div>
      )}
      <div style={{ marginTop: 6 }}><Link to="/kauppakirjat" className="prop-link">Kaikki kauppakirjat →</Link></div>
      {creating && <NewContractModal propertyId={propertyId} onClose={() => setCreating(false)} />}
    </section>
  );
}
