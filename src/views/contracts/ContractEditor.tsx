import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { useRouter } from "../../router";
import { Icon } from "../../components/icons";
import { Avatar, EmptyState, Modal, fmtRelative } from "../../components/ui";
import {
  CONTRACT_KIND_LABELS, CONTRACT_STATUSES, CONTRACT_STATUS_LABELS, DRAFT_STATUSES, FIELD_GROUPS,
  LOCKED_STATUSES, PARTY_FIELDS, checkHetuOrYtunnus, customPlaceholders, formatDate, formatEur,
  labelFor, renderTemplate, templatePlaceholders, withComputed,
  type Contract, type ContractData, type ContractStatus, type FieldDef, type Party,
} from "../../../shared/contracts";
import type { Activity } from "../../../shared/constants";
import { ScaledPreview, usePrint } from "./ContractDocument";
import { contractRef, describeContractActivity, useContacts, type ContactLite } from "./common";

function FieldInput({ field, value, computed, onChange }: {
  field: FieldDef; value: unknown; computed?: unknown; onChange: (v: string) => void;
}) {
  const v = value == null ? "" : String(value);
  const wide = field.type === "textarea" || field.type === "select";
  let hint = field.hint;
  if (field.type === "eur" && v) hint = formatEur(v);
  if (field.computed && !v && computed) hint = `Lasketaan automaattisesti: ${formatEur(computed)}`;
  return (
    <label className={`ck-field ${wide ? "ck-wide" : ""}`}>
      {field.label}
      {field.type === "textarea" ? (
        <textarea value={v} rows={Math.max(2, v.split("\n").length)} onChange={(e) => onChange(e.target.value)} />
      ) : field.type === "select" ? (
        <select value={v} onChange={(e) => onChange(e.target.value)}>
          <option value="">–</option>
          {[...(field.options ?? []), ...(v && !field.options?.includes(v) ? [v] : [])].map((o) => <option key={o} value={o}>{o}</option>)}
        </select>
      ) : (
        <input value={v} type={field.type === "date" ? "date" : "text"}
          inputMode={field.type === "eur" || field.type === "number" ? "decimal" : undefined}
          placeholder={field.computed && computed ? formatEur(computed) : undefined}
          onChange={(e) => onChange(e.target.value)} />
      )}
      {hint && <span className="ck-field-hint">{hint}</span>}
    </label>
  );
}

function PartyCard({ role, index, party, canRemove, contacts, onChange, onRemove }: {
  role: string; index: number; party: Party; canRemove: boolean; contacts: ContactLite[];
  onChange: (p: Party) => void; onRemove: () => void;
}) {
  const warn = party.hetu ? checkHetuOrYtunnus(party.hetu) : null;
  const pickContact = (id: string) => {
    const c = contacts.find((x) => x.id === Number(id));
    if (!c) return;
    onChange({
      ...party, contact_id: c.id, nimi: c.name,
      email: c.email ?? party.email, puhelin: c.phone ?? party.puhelin, osoite: c.address ?? party.osoite,
    });
  };
  return (
    <div className="ck-party">
      <div className="ck-party-head">
        {role} {index + 1}
        {contacts.length > 0 && (
          <select value={party.contact_id ?? ""} onChange={(e) => pickContact(e.target.value)} aria-label="Valitse yhteystiedoista">
            <option value="">Valitse yhteystiedoista…</option>
            {contacts.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        )}
        {canRemove && (
          <button type="button" className="icon-btn" style={contacts.length ? undefined : { marginLeft: "auto" }} onClick={onRemove} aria-label={`Poista ${role.toLowerCase()}`}>
            <Icon name="trash" size={14} />
          </button>
        )}
      </div>
      <div className="ck-fields">
        {PARTY_FIELDS.map((f) => (
          <label key={f.key} className={`ck-field ${f.key === "nimi" || f.key === "osoite" ? "ck-wide" : ""}`}>
            {f.label}
            <input value={String(party[f.key as keyof Party] ?? "")}
              inputMode={f.key === "puhelin" ? "tel" : f.key === "email" ? "email" : undefined}
              autoComplete="off" placeholder={f.hint}
              onChange={(e) => onChange({ ...party, [f.key]: e.target.value })} />
            {f.key === "hetu" && warn && <span className="ck-field-warn">{warn}</span>}
          </label>
        ))}
      </div>
    </div>
  );
}

function History({ contractId, refreshKey }: { contractId: number; refreshKey: unknown }) {
  const { users, userName } = useStore();
  const [items, setItems] = useState<Activity[]>([]);
  useEffect(() => {
    api.get<Activity[]>(`/activity?entity_type=contract&entity_id=${contractId}&limit=100`).then(setItems).catch(() => {});
  }, [contractId, refreshKey]);
  return (
    <section className="ck-section">
      <h3>Muutoshistoria</h3>
      <ul className="ck-history">
        {items.map((a) => (
          <li key={a.id}>
            <Avatar user={users.find((u) => u.id === a.user_id)} size={16} />
            <span><strong>{userName(a.user_id)}</strong> {describeContractActivity(a).replace(/ –$/, "")} <span className="muted">· {fmtRelative(a.created_at)}</span></span>
          </li>
        ))}
        {!items.length && <li className="muted">Ei vielä tapahtumia.</li>}
      </ul>
    </section>
  );
}

export function ContractEditor({ id }: { id: number }) {
  const { properties, me, toast } = useStore();
  const { navigate } = useRouter();
  const contacts = useContacts();
  const [contract, setContract] = useState<Contract | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [data, setData] = useState<ContractData>({});
  const [title, setTitle] = useState("");
  const [saving, setSaving] = useState<"idle" | "saving" | "saved" | "error">("idle");
  const [tab, setTab] = useState<"tiedot" | "esikatselu">("tiedot");
  const [menu, setMenu] = useState(false);
  const [editBody, setEditBody] = useState<string | null>(null);
  const [showMissing, setShowMissing] = useState(false);
  const dirty = useRef(false);
  const latest = useRef<{ data: ContractData; contract: Contract | null }>({ data: {}, contract: null });
  latest.current = { data, contract };
  const { print, portal } = usePrint();

  useEffect(() => {
    api.get<Contract>(`/contracts/${id}`)
      .then((c) => { setContract(c); setData(c.data); setTitle(c.title); })
      .catch(() => setNotFound(true));
  }, [id]);

  const apply = (c: Contract) => { setContract(c); setTitle(c.title); };

  const saveData = useCallback(async () => {
    const { data: d, contract: c } = latest.current;
    if (!dirty.current || !c) return;
    dirty.current = false;
    setSaving("saving");
    try {
      const res = await api.patch<Contract>(`/contracts/${c.id}`, { data: d });
      setContract(res);
      setSaving("saved");
    } catch (e) {
      dirty.current = true;
      setSaving("error");
      toast((e as Error).message);
    }
  }, [toast]);

  // Tallennus, kun kentästä poistutaan, sekä varmuuden vuoksi muutaman sekunnin välein ja sivulta poistuttaessa.
  useEffect(() => {
    const t = window.setInterval(saveData, 5000);
    const onHide = () => { if (document.visibilityState === "hidden") saveData(); };
    document.addEventListener("visibilitychange", onHide);
    return () => { window.clearInterval(t); document.removeEventListener("visibilitychange", onHide); saveData(); };
  }, [saveData]);

  const update = (patch: ContractData) => { dirty.current = true; setSaving("idle"); setData((d) => ({ ...d, ...patch })); };

  const savePatch = async (patch: Record<string, unknown>) => {
    if (!contract) return;
    await saveData();
    try {
      apply(await api.patch<Contract>(`/contracts/${contract.id}`, patch));
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    }
  };

  const rendered = useMemo(
    () => (contract ? renderTemplate(contract.body, data, contract.kind) : null),
    [contract?.body, contract?.kind, data],
  );
  const computed = useMemo(() => (contract ? withComputed(data, contract.kind) : {}), [data, contract?.kind]);

  if (notFound) return <EmptyState title="Kauppakirjaa ei löytynyt" />;
  if (!contract || !rendered) return <div className="page-pad muted">Ladataan…</div>;

  const locked = LOCKED_STATUSES.includes(contract.status);
  const used = new Set(templatePlaceholders(contract.body));
  // Näytetään vain ne kentät, joita kauppakirjan teksti käyttää.
  const groups = FIELD_GROUPS.map((g) => ({ ...g, fields: g.fields.filter((f) => used.has(f.key)) })).filter((g) => g.fields.length);
  const custom = customPlaceholders(contract.body);
  const parties = (key: "myyjat" | "ostajat") => ((data[key] as Party[] | undefined) ?? [{}]);
  const setParties = (key: "myyjat" | "ostajat", list: Party[]) => update({ [key]: list });
  const docName = `${contractRef(contract.id)} ${contract.title}`;

  const doPrint = async () => {
    setMenu(false);
    await saveData();
    print({ body: contract.body, data, kind: contract.kind, draft: DRAFT_STATUSES.includes(contract.status), footer: docName });
    if (rendered.missing.length) toast(`${rendered.missing.length} tietoa puuttuu – ne jäävät tulosteeseen tyhjiksi viivoiksi`);
    api.post(`/contracts/${contract.id}/printed`, {}).catch(() => {});
  };

  const changeStatus = async (s: ContractStatus) => {
    if (s === "allekirjoitettu" && rendered.missing.length) toast("Huom: kauppakirjasta puuttuu vielä tietoja");
    if (await savePatch({ status: s })) toast(`Tila: ${CONTRACT_STATUS_LABELS[s]}`);
  };

  const action = async (what: "duplicate" | "refresh" | "delete") => {
    setMenu(false);
    await saveData();
    try {
      if (what === "duplicate") {
        const c = await api.post<Contract>(`/contracts/${contract.id}/duplicate`, {});
        toast("Kauppakirja kopioitu");
        navigate(`/kauppakirjat/${c.id}`);
      } else if (what === "refresh") {
        apply(await api.post<Contract>(`/contracts/${contract.id}/refresh-template`, {}));
        toast("Teksti päivitetty pohjan uusimpaan versioon");
      } else {
        await api.del(`/contracts/${contract.id}`);
        toast("Kauppakirja poistettu");
        navigate("/kauppakirjat");
      }
    } catch (e) {
      toast((e as Error).message);
    }
  };

  return (
    <div>
      <header className="detail-head">
        <button className="icon-btn" onClick={() => (history.length > 1 ? history.back() : navigate("/kauppakirjat"))} aria-label="Takaisin">
          <Icon name="back" />
        </button>
        <span className="muted ck-hide-mobile">Kauppakirjat › {contractRef(contract.id)}</span>
        <span className="spacer" />
        <span className="ck-saving ck-hide-mobile">
          {saving === "saving" ? "Tallennetaan…" : saving === "saved" ? "Tallennettu" : saving === "error" ? "Tallennus epäonnistui" : ""}
        </span>
        <label className="ck-head-status">
          <select value={contract.status} onChange={(e) => changeStatus(e.target.value as ContractStatus)} aria-label="Tila">
            {CONTRACT_STATUSES.map((s) => <option key={s} value={s}>{CONTRACT_STATUS_LABELS[s]}</option>)}
          </select>
        </label>
        <button className="btn btn-primary" onClick={doPrint}><Icon name="print" size={14} /><span className="ck-hide-mobile">Tulosta / PDF</span></button>
        <div className="ck-menu">
          <button className="icon-btn" onClick={() => setMenu((m) => !m)} aria-label="Lisää toimintoja">⋯</button>
          {menu && (
            <div className="ck-menu-pop" onMouseLeave={() => setMenu(false)}>
              <button onClick={() => action("duplicate")}>Kopioi uudeksi kauppakirjaksi</button>
              {!locked && <button onClick={() => { setMenu(false); setEditBody(contract.body); }}>Muokkaa tämän kauppakirjan tekstiä</button>}
              {!locked && contract.template_id && <button onClick={() => action("refresh")}>Päivitä teksti pohjan uusimpaan versioon</button>}
              {(me?.is_admin || ["luonnos", "peruttu"].includes(contract.status)) && (
                <button className="danger" onClick={() => action("delete")}>Poista kauppakirja</button>
              )}
            </div>
          )}
        </div>
      </header>
      <div className="ck-mobile-tabs">
        <button className={`tab ${tab === "tiedot" ? "tab-active" : ""}`} onClick={() => setTab("tiedot")}>Tiedot</button>
        <button className={`tab ${tab === "esikatselu" ? "tab-active" : ""}`} onClick={() => { saveData(); setTab("esikatselu"); }}>
          Esikatselu{rendered.missing.length ? ` (${rendered.missing.length} puuttuu)` : ""}
        </button>
      </div>
      <div className="ck-editor" data-tab={tab}>
        <form className="ck-form" onSubmit={(e) => e.preventDefault()} onBlur={() => saveData()}>
          <input className="ck-title-input" value={title} disabled={locked} aria-label="Kauppakirjan nimi"
            onChange={(e) => setTitle(e.target.value)}
            onBlur={() => title.trim() && title !== contract.title && savePatch({ title })} />

          {!contract.template_approved && (
            <div className="ck-banner ck-banner-warn">
              <strong>Tarkistamaton pohja.</strong> Tämä kauppakirja perustuu pohjaan, jota ei ole merkitty juristin tarkistamaksi.
              Tarkistuta pohja juristilla ja korvaa se omalla pohjallanne ennen kuin käytätte sitä allekirjoitettavana sopimuksena.
            </div>
          )}
          {locked && (
            <div className="ck-banner ck-banner-info">
              Kauppakirja on tilassa <strong>{CONTRACT_STATUS_LABELS[contract.status]}</strong>, joten sitä ei voi muokata.
              Vaihda tila, jos tietoja pitää korjata. Muutos kirjautuu historiaan.
            </div>
          )}
          {rendered.missing.length > 0 ? (
            <div className="ck-banner ck-banner-warn">
              <button type="button" className="btn btn-small" style={{ float: "right" }} onClick={() => setShowMissing((s) => !s)}>
                {showMissing ? "Piilota" : "Näytä"}
              </button>
              Puuttuu {rendered.missing.length} tietoa. Puuttuvat kohdat näkyvät esikatselussa keltaisella ja tulosteessa tyhjänä viivana.
              {showMissing && <ul className="ck-missing-list">{rendered.missing.map((m) => <li key={m}>{m}</li>)}</ul>}
            </div>
          ) : (
            <div className="ck-banner ck-banner-ok">Kaikki pohjan tiedot on täytetty.</div>
          )}

          <fieldset disabled={locked} style={{ border: 0, padding: 0, margin: 0, display: "flex", flexDirection: "column", gap: 16, minWidth: 0 }}>
            <section className="ck-section">
              <h3>Perustiedot</h3>
              <div className="ck-fields">
                <label className="ck-field ck-wide">Kohde
                  <select value={contract.property_id ?? ""} onChange={(e) => savePatch({ property_id: e.target.value ? Number(e.target.value) : null })}>
                    <option value="">Ei kohdetta</option>
                    {properties.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
                  </select>
                  {contract.property_id && (
                    <a className="ck-field-hint" href={`/kohteet/${contract.property_id}`}
                      onClick={(e) => { e.preventDefault(); navigate(`/kohteet/${contract.property_id}`); }}>Avaa kohde →</a>
                  )}
                </label>
                <div className="ck-field ck-wide">
                  Pohja
                  <span style={{ color: "var(--text)", fontSize: 14 }}>
                    {contract.template_name ?? "–"} · {CONTRACT_KIND_LABELS[contract.kind]}
                  </span>
                </div>
              </div>
            </section>

            {(["myyjat", "ostajat"] as const).map((key) => {
              const role = key === "myyjat" ? "Myyjä" : "Ostaja";
              const list = parties(key);
              return (
                <section key={key} className="ck-section">
                  <h3>{key === "myyjat" ? "Myyjät" : "Ostajat"}</h3>
                  {list.map((p, i) => (
                    <PartyCard key={i} role={role} index={i} party={p} contacts={contacts} canRemove={list.length > 1}
                      onChange={(np) => setParties(key, list.map((x, j) => (j === i ? np : x)))}
                      onRemove={() => { setParties(key, list.filter((_, j) => j !== i)); window.setTimeout(saveData, 0); }} />
                  ))}
                  <button type="button" className="btn btn-small" style={{ alignSelf: "flex-start" }}
                    onClick={() => setParties(key, [...list, {}])}>
                    <Icon name="plus" size={12} />Lisää {role.toLowerCase()}
                  </button>
                </section>
              );
            })}

            {groups.map((g) => (
              <section key={g.title} className="ck-section">
                <h3>{g.title}</h3>
                <div className="ck-fields">
                  {g.fields.map((f) => (
                    <FieldInput key={f.key} field={f} value={data[f.key]} computed={computed[f.key]}
                      onChange={(v) => update({ [f.key]: v })} />
                  ))}
                </div>
              </section>
            ))}

            {custom.length > 0 && (
              <section className="ck-section">
                <h3>Pohjan omat kentät</h3>
                <div className="ck-fields">
                  {custom.map((k) => (
                    <FieldInput key={k} field={{ key: k, label: labelFor(k), type: "text" }} value={data[k]}
                      onChange={(v) => update({ [k]: v })} />
                  ))}
                </div>
              </section>
            )}
          </fieldset>

          <History contractId={contract.id} refreshKey={contract.updated_at} />
          <div className="muted small">
            Laadittu {formatDate(contract.created_at.slice(0, 10))}
            {contract.printed_at && <> · tulostettu viimeksi {formatDate(contract.printed_at.slice(0, 10))}</>}
            {contract.signed_at && <> · allekirjoitettu {formatDate(contract.signed_at.slice(0, 10))}</>}
          </div>
        </form>
        <ScaledPreview body={contract.body} data={data} kind={contract.kind}
          draft={DRAFT_STATUSES.includes(contract.status)} footer={docName} />
      </div>
      {editBody !== null && (
        <Modal title="Tämän kauppakirjan teksti" onClose={() => setEditBody(null)}>
          <div className="form">
            <p className="muted small" style={{ margin: 0 }}>
              Muutos koskee vain tätä kauppakirjaa, ei pohjaa. Kentät merkitään kaksoisaaltosulkeilla, esim. {"{{kauppahinta}}"}.
            </p>
            <textarea className="ck-tpl-body" style={{ minHeight: "50vh" }} value={editBody} onChange={(e) => setEditBody(e.target.value)} />
            <div className="modal-foot">
              <span className="muted small">Ohje merkintöihin: Kauppakirjat → Pohjat</span>
              <button className="btn btn-primary" onClick={async () => { if (await savePatch({ body: editBody })) { setEditBody(null); toast("Teksti tallennettu"); } }}>
                Tallenna teksti
              </button>
            </div>
          </div>
        </Modal>
      )}
      {portal}
    </div>
  );
}
