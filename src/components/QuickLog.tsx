// Kirjaa-nappi: yksi paikka kaikelle kirjaamiselle. Ensin valitaan mitä kirjataan; yhteydenoton kirjaus
// (puhelu, viesti, tapaaminen, muistiinpano) hoituu tässä samassa ikkunassa: henkilö, kohde, muistiinpano,
// vaihe ja seuraava askel tallentuvat yhdellä kertaa liidille tekijän nimellä. Muut valinnat avaavat
// olemassa olevat lomakkeet (näyttö, tarjous, kauppa, uusi asiakas, tehtävä, kohde, idea).
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api";
import { useStore } from "../store";
import { useRouter } from "../router";
import { Modal } from "./ui";
import { Icon } from "./icons";
import { bumpLeads, type ContactDetailData, type ContactItem, type LeadItem } from "../leadsStore";
import { LIcon, fmtPhone } from "../views/leads/common";
import { LEAD_STAGES, LEAD_STAGE_LABELS, type LeadStage } from "../../shared/leads";

export type QuickLogContext = { propertyId?: number | null; contactId?: number | null; leadId?: number | null };
export type QuickLogAction = "naytto" | "tarjous" | "kauppa" | "liidi" | "tehtava" | "kohde" | "idea";

const KINDS = [
  { key: "puhelu", label: "Puhelu" },
  { key: "viesti", label: "Viesti" },
  { key: "tapaaminen", label: "Tapaaminen" },
  { key: "muistiinpano", label: "Muistiinpano" },
] as const;
type Kind = (typeof KINDS)[number]["key"];

const CHOICES: { key: "yhteys" | QuickLogAction; label: string; desc: string; icon: React.ReactNode }[] = [
  { key: "yhteys", label: "Yhteydenotto", desc: "Puhelu, viesti tai tapaaminen ja seuraava askel", icon: <LIcon name="phone" size={18} /> },
  { key: "naytto", label: "Näyttö", desc: "Uusi näyttö kohteelle", icon: <Icon name="calendar" size={18} /> },
  { key: "tarjous", label: "Tarjous", desc: "Ostajan tarjous kohteesta", icon: <Icon name="key" size={18} /> },
  { key: "kauppa", label: "Kauppa", desc: "Sovittu tai toteutunut kauppa", icon: <Icon name="doc" size={18} /> },
  { key: "liidi", label: "Uusi asiakas", desc: "Henkilö ja kiinnostus kohteeseen", icon: <LIcon name="people" size={18} /> },
  { key: "tehtava", label: "Tehtävä", desc: "Tehtävä itselle tai tiimille", icon: <Icon name="issues" size={18} /> },
  { key: "kohde", label: "Uusi kohde", desc: "Tuleva tai myyntiin tuleva kohde", icon: <Icon name="building" size={18} /> },
  { key: "idea", label: "Idea", desc: "Ideapankkiin", icon: <Icon name="bulb" size={18} /> },
];

export function QuickLogModal({ context, onClose, onAction }: { context: QuickLogContext; onClose: () => void; onAction: (a: QuickLogAction) => void }) {
  const [mode, setMode] = useState<"valinta" | "yhteys">(context.contactId || context.leadId ? "yhteys" : "valinta");
  if (mode === "yhteys") return <ContactLogModal context={context} onClose={onClose} onBack={() => setMode("valinta")} />;
  return (
    <Modal title="Kirjaa" onClose={onClose}>
      <div className="ql-choices">
        {CHOICES.map((c) => (
          <button key={c.key} className="ql-choice" onClick={() => (c.key === "yhteys" ? setMode("yhteys") : (onClose(), onAction(c.key)))}>
            <span className="ql-icon">{c.icon}</span>
            <span><b>{c.label}</b><span className="muted small">{c.desc}</span></span>
          </button>
        ))}
      </div>
    </Modal>
  );
}

type Picked = { id: number; name: string | null; phone: string | null; email: string | null };

function ContactLogModal({ context, onClose, onBack }: { context: QuickLogContext; onClose: () => void; onBack: () => void }) {
  const { properties, toast } = useStore();
  const { path, navigate } = useRouter();
  const [picked, setPicked] = useState<Picked | null>(null);
  const [detail, setDetail] = useState<ContactDetailData | null>(null);
  const [q, setQ] = useState("");
  const [results, setResults] = useState<ContactItem[]>([]);
  const [isNew, setIsNew] = useState(false);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [leadId, setLeadId] = useState<number | "uusi" | "">("");
  const [property, setProperty] = useState<number | "">(context.propertyId ?? "");
  const [kind, setKind] = useState<Kind>("puhelu");
  const [note, setNote] = useState("");
  const [stage, setStage] = useState<LeadStage | "">("");
  const [next, setNext] = useState("");
  const [nextDate, setNextDate] = useState("");
  const [saving, setSaving] = useState(false);

  // Avattu henkilön tai liidin sivulta: henkilö valmiiksi valittuna.
  useEffect(() => {
    (async () => {
      try {
        let cid = context.contactId ?? null;
        if (!cid && context.leadId) cid = (await api.get<LeadItem>(`/leads/${context.leadId}`)).contact_id;
        if (cid) await pick(cid, context.leadId ?? null);
      } catch { /* valitaan käsin */ }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (picked || isNew || q.trim().length < 2) { setResults([]); return; }
    const t = window.setTimeout(() => {
      api.get<ContactItem[]>(`/contacts?q=${encodeURIComponent(q.trim())}&limit=8`).then(setResults).catch(() => {});
    }, 200);
    return () => window.clearTimeout(t);
  }, [q, picked, isNew]);

  const openLeads = (detail?.leads ?? []).filter((l) => l.stage !== "kauppa" && l.stage !== "menetetty");

  async function pick(id: number, preferLead: number | null) {
    const d = await api.get<ContactDetailData>(`/contacts/${id}`);
    setDetail(d);
    setPicked({ id: d.id, name: d.name, phone: d.phone, email: d.email });
    const open = d.leads.filter((l) => l.stage !== "kauppa" && l.stage !== "menetetty");
    const match = (preferLead && open.find((l) => l.id === preferLead))
      || (context.propertyId ? open.find((l) => l.property_id === context.propertyId) : null)
      || open[0];
    if (match) {
      setLeadId(match.id);
      setProperty(match.property_id ?? "");
      setNext(match.next_action ?? "");
      setNextDate(match.next_action_date ?? "");
    } else setLeadId("uusi");
  }

  const chooseLead = (v: string) => {
    if (v === "uusi") { setLeadId("uusi"); setProperty(context.propertyId ?? ""); return; }
    const l = openLeads.find((x) => x.id === Number(v));
    setLeadId(Number(v));
    if (l) { setProperty(l.property_id ?? ""); setNext(l.next_action ?? ""); setNextDate(l.next_action_date ?? ""); }
  };

  const valid = (picked || (isNew && (name.trim() || phone.trim() || email.trim()))) && (note.trim() || next.trim() || stage);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!valid || saving) return;
    setSaving(true);
    try {
      let lead: LeadItem;
      if (picked && typeof leadId === "number") {
        lead = await api.get<LeadItem>(`/leads/${leadId}`);
      } else {
        lead = await api.post<LeadItem>("/leads", {
          ...(picked ? { contact_id: picked.id } : { name, phone, email }),
          property_id: property === "" ? null : property,
          source: kind === "puhelu" ? "puhelu" : "manuaalinen",
        });
      }
      const patch: Record<string, unknown> = {};
      const newStage = stage || (lead.stage === "uusi" && kind !== "muistiinpano" ? "yhteydessa" : "");
      if (newStage && newStage !== lead.stage) patch.stage = newStage;
      if (next.trim() !== (lead.next_action ?? "")) patch.next_action = next.trim() || null;
      if ((nextDate || null) !== (lead.next_action_date ?? null)) patch.next_action_date = nextDate || null;
      if (property !== "" && property !== lead.property_id) patch.property_id = property;
      if (Object.keys(patch).length) await api.patch(`/leads/${lead.id}`, patch);
      if (note.trim()) {
        const label = KINDS.find((k) => k.key === kind)!.label;
        await api.post("/comments", { entity_type: "lead", entity_id: lead.id, body: `${label}: ${note.trim()}` });
      }
      bumpLeads();
      toast(nextDate ? `Kirjattu. Muistutus Tänään-listalla ${new Date(nextDate).toLocaleDateString("fi-FI")}` : "Kirjattu");
      onClose();
      const target = `/liidit/${lead.id}`;
      if (!path.startsWith("/henkilot/") && !path.startsWith("/liidit/") && !path.startsWith("/kohteet/") && path !== "/") navigate(target);
      else window.dispatchEvent(new Event("kirjaus:tallennettu"));
    } catch (err) {
      toast((err as Error).message);
      setSaving(false);
    }
  };

  return (
    <Modal title="Kirjaa yhteydenotto" onClose={onClose}>
      <form className="form ql-form" onSubmit={submit}
        onKeyDown={(e) => { if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) e.currentTarget.requestSubmit(); }}>
        {picked ? (
          <div className="ql-picked">
            <LIcon name="people" size={14} />
            <b>{picked.name || picked.email || fmtPhone(picked.phone)}</b>
            <span className="muted small">{fmtPhone(picked.phone) || picked.email || ""}</span>
            <span className="spacer" />
            <button type="button" className="link-btn" onClick={() => { setPicked(null); setDetail(null); setLeadId(""); }}>Vaihda</button>
          </div>
        ) : isNew ? (
          <>
            <input className="input-title" autoFocus placeholder="Nimi" value={name} onChange={(e) => setName(e.target.value)} autoComplete="off" />
            <div className="grid-2">
              <label>Puhelin<input type="tel" inputMode="tel" value={phone} onChange={(e) => setPhone(e.target.value)} autoComplete="off" /></label>
              <label>Sähköposti<input type="email" inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" /></label>
            </div>
            <button type="button" className="link-btn small" onClick={() => setIsNew(false)}>Hae olemassa olevaa henkilöä</button>
          </>
        ) : (
          <div className="ql-search">
            <input autoFocus type="search" placeholder="Kenen kanssa? Hae nimellä, puhelimella tai sähköpostilla" value={q} onChange={(e) => setQ(e.target.value)} />
            {results.length > 0 && (
              <div className="ql-results">
                {results.map((r) => (
                  <button type="button" key={r.id} className="ql-result" onClick={() => pick(r.id, null).catch((err) => toast((err as Error).message))}>
                    <b>{r.name || r.email || fmtPhone(r.phone)}</b><span className="muted small">{fmtPhone(r.phone) || r.email || ""}</span>
                  </button>
                ))}
              </div>
            )}
            <button type="button" className="link-btn small" onClick={() => { setIsNew(true); setName(q); setLeadId("uusi"); }}>＋ Uusi henkilö</button>
          </div>
        )}

        <div className="ql-kinds" role="group" aria-label="Mitä tapahtui">
          {KINDS.map((k) => (
            <button type="button" key={k.key} className={`ql-kind ${kind === k.key ? "on" : ""}`} onClick={() => setKind(k.key)}>{k.label}</button>
          ))}
        </div>

        <div className="grid-2">
          {picked && openLeads.length > 0 && (
            <label>Kiinnostus
              <select value={leadId} onChange={(e) => chooseLead(e.target.value)}>
                {openLeads.map((l) => <option key={l.id} value={l.id}>{l.property_title ?? l.title ?? `L-${l.id}`} · {LEAD_STAGE_LABELS[l.stage]}</option>)}
                <option value="uusi">Uusi kiinnostus…</option>
              </select>
            </label>
          )}
          <label>Kohde
            <select value={property} onChange={(e) => setProperty(e.target.value ? Number(e.target.value) : "")}>
              <option value="">Ei kohdetta</option>
              {properties.filter((p) => p.status !== "arkisto" || p.id === property).map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
            </select>
          </label>
          <label>Vaihe
            <select value={stage} onChange={(e) => setStage(e.target.value as LeadStage | "")}>
              <option value="">Ei muutosta</option>
              {LEAD_STAGES.map((s) => <option key={s} value={s}>{LEAD_STAGE_LABELS[s]}</option>)}
            </select>
          </label>
        </div>

        <textarea className="input-desc" rows={3} placeholder="Miten meni? (näkyy historiassa nimelläsi)" value={note} onChange={(e) => setNote(e.target.value)} />

        <div className="grid-2">
          <label>Seuraava askel<input placeholder="Esim. soita tarjouksesta" value={next} onChange={(e) => setNext(e.target.value)} /></label>
          <label>Milloin<input type="date" value={nextDate} onChange={(e) => setNextDate(e.target.value)} /></label>
        </div>
        <div className="ql-quick">
          {[["Huomenna", 1], ["3 pv", 3], ["Viikko", 7]].map(([l, d]) => (
            <button type="button" key={l} className="chip" onClick={() => setNextDate(addDays(Number(d)))}>{l}</button>
          ))}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onBack}>Muu kirjaus</button>
          <span className="spacer" />
          <button className="btn btn-primary" disabled={!valid || saving}>Tallenna</button>
        </div>
      </form>
    </Modal>
  );
}

function addDays(n: number) {
  const d = new Date();
  d.setDate(d.getDate() + n);
  if (d.getDay() === 6) d.setDate(d.getDate() + 2);
  if (d.getDay() === 0) d.setDate(d.getDate() + 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
