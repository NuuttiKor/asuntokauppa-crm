// Vuokrailmoitukset ja vuokralaiset (rajapinta worker/rentals.ts).
//
// - Kohteen Myyntisivulla laatikko "Vuokrailmoitus": Tee vuokrailmoitus / Avaa.
// - Kohteen Vuokraus-välilehti (/kohteet/:id/vuokraus): vuokrakohtaiset tiedot, ilmoituksen esikatselu ja
//   kopioitava teksti, tila (luonnos, haussa, vuokrattu) ja kohteen vuokralaiset.
// - Asiakkaat › Vuokralaiset: kaikki vuokralaiset vaiheineen, erillään ostajista.
// - Kohteet › Vuokrailmoitukset: kaikki vuokrailmoitukset.
import { useCallback, useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { Icon } from "../../components/icons";
import { EmptyState, Modal, fmtDate, fmtRelative } from "../../components/ui";
import type { Property } from "../../../shared/constants";
import {
  APPLICANT_SOURCES, APPLICANT_SOURCE_LABELS, APPLICANT_STAGES, APPLICANT_STAGE_LABELS, OPEN_STAGES, RENTAL_STATUS_LABELS,
  adFacts, adPlainText, defaultHeadline, listingMissing,
  type ApplicantSource, type ApplicantStage, type RentalApplicant, type RentalListing, type RentalStatus,
} from "../../../shared/rentals";
import "./rentals.css";

type PropertyRental = { listing: RentalListing | null; applicants: RentalApplicant[]; image_count: number };
type FileRow = { kind: "kuva" | "asiakirja"; url: string; thumb: string | null };

function usePropertyRental(propertyId: number) {
  const [data, setData] = useState<PropertyRental | null>(null);
  const [err, setErr] = useState("");
  const reload = useCallback(() => {
    api.get<PropertyRental>(`/rentals/properties/${propertyId}`).then(setData).catch((e) => setErr((e as Error).message));
  }, [propertyId]);
  useEffect(reload, [reload]);
  return { data, setData, err, reload };
}

// ---------------------------------------------------------------------------
// Myyntisivun laatikko
// ---------------------------------------------------------------------------

export function RentalBox({ p }: { p: Property }) {
  const { data } = usePropertyRental(p.id);
  const { navigate } = useRouter();
  const { toast } = useStore();
  const [busy, setBusy] = useState(false);
  const create = async () => {
    setBusy(true);
    try {
      await api.post(`/rentals/properties/${p.id}`, {});
      navigate(`/kohteet/${p.id}/vuokraus`);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const l = data?.listing;
  return (
    <section className="lp-group rl-box">
      <h3 className="section-title">Vuokrailmoitus</h3>
      {!data ? <p className="muted small">Ladataan…</p> : !l ? (
        <>
          <p className="small">Tee asunnosta vuokrailmoitus. Osoite, koko, huoneet ja kuvat tulevat tältä sivulta, joten täydennät vain vuokraan liittyvät tiedot. Kiinnostuneet vuokralaiset kirjautuvat CRM:ään erilleen ostajista.</p>
          <button className="btn btn-primary btn-small rl-start" disabled={busy} onClick={create}><Icon name="plus" size={12} />Tee vuokrailmoitus</button>
        </>
      ) : (
        <>
          <p className="small">
            <span className={`rl-badge rl-${l.status}`}>{RENTAL_STATUS_LABELS[l.status]}</span>{" "}
            {l.rent != null && <>{l.rent.toLocaleString("fi-FI")} €/kk · </>}
            {l.applicants_open ? `${l.applicants_open} vuokralaista mukana` : "ei vielä vuokralaisia"}
            {l.applicants_new ? <b> · {l.applicants_new} uutta</b> : null}
          </p>
          <Link to={`/kohteet/${p.id}/vuokraus`} className="btn btn-small rl-start">Avaa vuokrailmoitus →</Link>
        </>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Kohteen Vuokraus-välilehti
// ---------------------------------------------------------------------------

type RField = { key: keyof RentalListing; label: string; kind?: "number" | "date" | "long"; placeholder?: string; hint?: string; options?: string[] };

const GROUPS: { title: string; note?: string; fields: RField[] }[] = [
  {
    title: "Vuokra ja vapautuminen",
    fields: [
      { key: "rent", label: "Vuokra €/kk", kind: "number" },
      { key: "deposit", label: "Vakuus €", kind: "number", hint: "Yleensä 1–3 kk vuokra." },
      { key: "available_from", label: "Vapautuu", kind: "date" },
      { key: "available_note", label: "Tai tekstinä", placeholder: "heti / sopimuksen mukaan" },
    ],
  },
  {
    title: "Maksut ja varustelu",
    fields: [
      { key: "water_fee", label: "Vesimaksu", placeholder: "esim. 20 €/hlö/kk" },
      { key: "electricity", label: "Sähkö", placeholder: "esim. oma sopimus" },
      { key: "internet", label: "Nettiyhteys", placeholder: "esim. sisältyy vastikkeeseen" },
      { key: "sauna", label: "Sauna", placeholder: "esim. taloyhtiön sauna, vuoro 10 €/kk" },
      { key: "parking", label: "Pysäköinti", placeholder: "esim. autopaikka 25 €/kk" },
      { key: "other_fees", label: "Muut maksut", placeholder: "–" },
      { key: "pets", label: "Lemmikit", placeholder: "esim. sopimuksen mukaan" },
      { key: "smoking", label: "Tupakointi", placeholder: "esim. ei sallittu" },
    ],
  },
  {
    title: "Ilmoitusteksti",
    note: "Vuokralaisille kirjoitettu teksti. Myyntisivun sijoittajateksti ei tule tähän.",
    fields: [
      { key: "headline", label: "Otsikko" },
      { key: "description", label: "Teksti", kind: "long" },
      { key: "viewing_info", label: "Näyttö", placeholder: "esim. näytöt sopimuksen mukaan, soita tai laita viesti" },
    ],
  },
];

function RentalInput({ f, value, onSave }: { f: RField; value: unknown; onSave: (v: unknown) => void }) {
  const str = value == null ? "" : String(value);
  const [v, setV] = useState(str);
  useEffect(() => setV(str), [str]);
  const commit = () => {
    if (v === str) return;
    if (f.kind === "number") {
      const n = v.trim() === "" ? null : Number(v.replace(/\s/g, "").replace(",", "."));
      if (n !== null && !Number.isFinite(n)) return setV(str);
      onSave(n);
    } else onSave(v.trim() === "" ? null : v.trim());
  };
  return (
    <label className="prop">
      <span className="prop-label">{f.label}</span>
      <span className="prop-value prop-input">
        {f.kind === "long" ? (
          <textarea value={v} rows={Math.max(6, v.split("\n").length + 1)} placeholder={f.placeholder ?? "–"}
            onChange={(e) => setV(e.target.value)} onBlur={commit} />
        ) : (
          <input value={v} type={f.kind === "date" ? "date" : "text"} inputMode={f.kind === "number" ? "decimal" : undefined}
            placeholder={f.placeholder ?? "–"} onChange={(e) => setV(e.target.value)}
            onBlur={commit} onKeyDown={(e) => e.key === "Enter" && f.kind !== "date" && (e.target as HTMLInputElement).blur()} />
        )}
      </span>
      {f.hint && <span className="prop-hint muted small">{f.hint}</span>}
    </label>
  );
}

export function PropertyRentalTab({ p }: { p: Property }) {
  const { data, setData, err, reload } = usePropertyRental(p.id);
  const { toast, users } = useStore();
  const [busy, setBusy] = useState(false);
  const [images, setImages] = useState<string[]>([]);
  useEffect(() => {
    api.get<FileRow[]>(`/properties/${p.id}/files`)
      .then((f) => setImages(f.filter((x) => x.kind === "kuva").map((x) => x.thumb || x.url)))
      .catch(() => {});
  }, [p.id]);

  if (err) return <p className="lp-warn small">{err}</p>;
  if (!data) return <p className="muted">Ladataan…</p>;
  const l = data.listing;

  if (!l) {
    return (
      <EmptyState title="Kohteella ei ole vuokrailmoitusta">
        <p>Vuokrailmoitus käyttää kohteen osoitetta, kokoa, huoneita, kerrosta ja kuvia Myyntisivulta. Täydennät vain vuokran, vakuuden, vapautumisen ja ilmoitustekstin.</p>
        <button className="btn btn-primary" disabled={busy} onClick={async () => {
          setBusy(true);
          try { await api.post(`/rentals/properties/${p.id}`, {}); reload(); } catch (e) { toast((e as Error).message); } finally { setBusy(false); }
        }}><Icon name="plus" size={14} />Tee vuokrailmoitus</button>
      </EmptyState>
    );
  }

  const save = async (patch: Partial<RentalListing>) => {
    try {
      const listing = await api.patch<RentalListing>(`/rentals/listings/${l.id}`, patch);
      setData({ ...data, listing });
    } catch (e) {
      toast((e as Error).message);
    }
  };
  const imageCount = Math.max(images.length, data.image_count, p.image_url ? 1 : 0);
  const missing = listingMissing(l, p, imageCount);

  return (
    <div className="rl">
      <div className="lp rl-layout">
        <div className="lp-form">
          <section className="lp-group">
            <h3 className="section-title">Kohteen tiedot</h3>
            <p className="muted small">Nämä tulevat kohteelta, ja niitä muokataan yhdessä paikassa Myyntisivulla, jolloin ne päivittyvät myös vuokrailmoitukseen.</p>
            <dl className="rl-base">
              <dt>Osoite</dt><dd>{[p.address, p.postal_code, p.city].filter(Boolean).join(", ") || "–"}</dd>
              <dt>Kaupunginosa</dt><dd>{p.district || "–"}</dd>
              <dt>Huoneet</dt><dd>{p.rooms || p.room_count || "–"}</dd>
              <dt>Pinta-ala</dt><dd>{p.size_m2 ? `${p.size_m2.toLocaleString("fi-FI")} m²` : "–"}</dd>
              <dt>Kerros</dt><dd>{p.floor || "–"}</dd>
              <dt>Kuvia</dt><dd>{imageCount || "–"}</dd>
            </dl>
            <Link to={`/kohteet/${p.id}/myyntisivu`} className="small">Muokkaa Myyntisivulla →</Link>
          </section>
          {GROUPS.map((g) => (
            <section key={g.title} className="lp-group">
              <h3 className="section-title">{g.title}</h3>
              {g.note && <p className="muted small">{g.note}</p>}
              <div className={g.fields.length > 1 && g.title !== "Ilmoitusteksti" ? "lp-grid" : ""}>
                {g.fields.map((f) => <RentalInput key={String(f.key)} f={f} value={l[f.key]} onSave={(v) => save({ [f.key]: v } as Partial<RentalListing>)} />)}
              </div>
              {g.title === "Vuokra ja vapautuminen" && (
                <div className="rl-row">
                  <label className="prop">
                    <span className="prop-label">Sopimus</span>
                    <span className="prop-value">
                      <select value={l.lease_type} onChange={(e) => save({ lease_type: e.target.value as RentalListing["lease_type"] })}>
                        <option value="toistaiseksi">Toistaiseksi voimassa oleva</option>
                        <option value="maaraaikainen">Määräaikainen</option>
                      </select>
                    </span>
                  </label>
                  {l.lease_type === "maaraaikainen" && <RentalInput f={{ key: "lease_end", label: "Päättyy", kind: "date" }} value={l.lease_end} onSave={(v) => save({ lease_end: v as string | null })} />}
                  <label className="check rl-check">
                    <input type="checkbox" checked={!!l.furnished} onChange={(e) => save({ furnished: e.target.checked ? 1 : 0 })} />
                    Kalustettu
                  </label>
                </div>
              )}
              {g.title === "Ilmoitusteksti" && !l.headline && (
                <button className="btn btn-small rl-start" onClick={() => save({ headline: defaultHeadline(p) })}>Käytä otsikkoehdotusta</button>
              )}
            </section>
          ))}
          <section className="lp-group">
            <h3 className="section-title">Yhteyshenkilö</h3>
            <p className="muted small">Uudet vuokralaiset tulevat hänen vastuulleen.</p>
            <select value={l.contact_user_id ?? ""} onChange={(e) => save({ contact_user_id: e.target.value ? Number(e.target.value) : null })} aria-label="Yhteyshenkilö">
              <option value="">–</option>
              {users.filter((u) => u.active || u.id === l.contact_user_id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
            </select>
          </section>
        </div>
        <div className="rl-side">
          <StatusBox l={l} missing={missing} save={save} />
          <AdPreview l={l} p={p} images={images.length ? images : p.image_url ? [p.image_url] : []} />
        </div>
      </div>
      <ApplicantsSection listing={l} applicants={data.applicants}
        onChange={(applicants) => setData({ ...data, applicants })} onReload={reload} />
    </div>
  );
}

function StatusBox({ l, missing, save }: { l: RentalListing; missing: string[]; save: (p: Partial<RentalListing>) => void }) {
  const setStatus = (status: RentalStatus, ask?: string) => { if (!ask || confirm(ask)) save({ status }); };
  return (
    <section className="lp-group rl-status">
      <h3 className="section-title">Tila</h3>
      <p className="small">
        <span className={`rl-badge rl-${l.status}`}>{RENTAL_STATUS_LABELS[l.status]}</span>{" "}
        {l.status === "luonnos" && "Ilmoitus on keskeneräinen. Se ei näy missään."}
        {l.status === "haussa" && <>Haussa{l.published_at ? ` ${fmtDate(l.published_at)} alkaen` : ""}. Kiinnostuneet kirjataan alle.</>}
        {l.status === "vuokrattu" && <>Vuokrattu{l.rented_at ? ` ${fmtDate(l.rented_at)}` : ""}. Kun asunto vapautuu taas, palauta ilmoitus hakuun.</>}
        {l.status === "arkisto" && "Ilmoitus on arkistossa."}
      </p>
      {missing.length > 0 && l.status !== "vuokrattu" && l.status !== "arkisto" && (
        <p className="small lp-warn">Ilmoituksesta puuttuu: {missing.join(", ")}.</p>
      )}
      <div className="pub-actions">
        {l.status !== "haussa" && <button className="btn btn-primary btn-small" onClick={() => setStatus("haussa",
          missing.length ? `Ilmoituksesta puuttuu vielä ${missing.join(", ")}. Merkitäänkö se silti haussa olevaksi?` : undefined)}>
          {l.status === "vuokrattu" ? "Palauta hakuun" : "Merkitse haussa olevaksi"}</button>}
        {l.status === "haussa" && <button className="btn btn-small" onClick={() => setStatus("vuokrattu", "Merkitäänkö asunto vuokratuksi?")}>Merkitse vuokratuksi</button>}
        {l.status !== "luonnos" && l.status !== "vuokrattu" && <button className="btn btn-small" onClick={() => setStatus("luonnos")}>Palauta luonnokseksi</button>}
        {l.status !== "arkisto" && <button className="btn btn-small" onClick={() => setStatus("arkisto", "Siirretäänkö vuokrailmoitus arkistoon?")}>Arkistoon</button>}
      </div>
      <p className="muted small">
        Vuokraoveen ja Oikotielle lähetys tulee tähän, kun portaalijulkaisu on otettu käyttöön. Siihen asti voit kopioida valmiin
        ilmoitustekstin esikatselun alta.
      </p>
    </section>
  );
}

function AdPreview({ l, p, images }: { l: RentalListing; p: Property; images: string[] }) {
  const { toast } = useStore();
  const facts = adFacts(l, p);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(adPlainText(l, p));
      toast("Ilmoitusteksti kopioitu");
    } catch {
      toast("Kopiointi ei onnistunut tässä selaimessa");
    }
  };
  return (
    <section className="rl-ad" aria-label="Vuokrailmoituksen esikatselu">
      <div className="rl-ad-head">
        <h3 className="section-title">Ilmoituksen esikatselu</h3>
        <button className="btn btn-small" onClick={copy}><Icon name="link" size={12} />Kopioi teksti</button>
      </div>
      <article className="rl-ad-card">
        {images.length > 0 && (
          <div className="rl-ad-imgs">
            <img src={images[0]} alt="" loading="lazy" />
            {images.length > 1 && <span className="rl-ad-count">{images.length} kuvaa</span>}
          </div>
        )}
        <div className="rl-ad-body">
          <div className="rl-ad-price">{l.rent != null ? `${l.rent.toLocaleString("fi-FI")} €/kk` : "Vuokra puuttuu"}</div>
          <h4>{l.headline || defaultHeadline(p)}</h4>
          {l.description && <div className="rl-ad-text">{l.description.split(/\n{2,}/).map((para, i) => <p key={i}>{para}</p>)}</div>}
          <dl className="rl-ad-facts">
            {facts.map((f) => <div key={f.label}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}
          </dl>
        </div>
      </article>
      <p className="muted small">Esikatselu näyttää, mitä tietoja ilmoitukseen tulee. Portaalit näyttävät ne omalla ulkoasullaan.</p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Vuokralaiset
// ---------------------------------------------------------------------------

function ApplicantsSection({ listing, applicants, onChange, onReload }: {
  listing: RentalListing; applicants: RentalApplicant[]; onChange: (a: RentalApplicant[]) => void; onReload: () => void;
}) {
  const [adding, setAdding] = useState(false);
  const [showClosed, setShowClosed] = useState(false);
  const open = applicants.filter((a) => OPEN_STAGES.includes(a.stage));
  const closed = applicants.filter((a) => !OPEN_STAGES.includes(a.stage));
  const replace = (a: RentalApplicant) => onChange(applicants.map((x) => (x.id === a.id ? a : x)));
  return (
    <section className="rl-applicants">
      <div className="section-head">
        <h3 className="section-title">Vuokralaiset ({open.length})</h3>
        <button className="btn btn-small" onClick={() => setAdding(true)}><Icon name="plus" size={12} />Kirjaa vuokralainen</button>
      </div>
      <p className="muted small">Vuokralaiset pidetään erillään ostajista: ne eivät näy myyntiputkessa, myynnin raporteissa, ostajaehdotuksissa eivätkä sähköpostilistalla.</p>
      <ApplicantList items={open} onChange={replace} onDeleted={onReload} hideProperty />
      {!open.length && <p className="muted small">Ei vielä kiinnostuneita. Kirjaa puhelut ja viestit tähän.</p>}
      {closed.length > 0 && (
        <>
          <button className="btn btn-small rl-start" onClick={() => setShowClosed(!showClosed)}>{showClosed ? "Piilota" : "Näytä"} päättyneet ({closed.length})</button>
          {showClosed && <ApplicantList items={closed} onChange={replace} onDeleted={onReload} hideProperty />}
        </>
      )}
      {adding && <ApplicantModal listingId={listing.id} onClose={() => setAdding(false)} onSaved={(a) => { onChange([a, ...applicants]); setAdding(false); }} />}
    </section>
  );
}

function ApplicantList({ items, onChange, onDeleted, hideProperty }: {
  items: RentalApplicant[]; onChange: (a: RentalApplicant) => void; onDeleted: () => void; hideProperty?: boolean;
}) {
  const [editing, setEditing] = useState<RentalApplicant | null>(null);
  const { toast, userName } = useStore();
  const setStage = async (a: RentalApplicant, stage: ApplicantStage) => {
    try { onChange(await api.patch<RentalApplicant>(`/rentals/applicants/${a.id}`, { stage })); } catch (e) { toast((e as Error).message); }
  };
  return (
    <>
      <ul className="rl-list">
        {items.map((a) => (
          <li key={a.id} className={`rl-item ${a.stage === "uusi" ? "rl-item-new" : ""}`}>
            <div className="rl-item-main">
              <button className="rl-name" onClick={() => setEditing(a)}>{a.name || a.email || a.phone || "Nimetön"}</button>
              <div className="rl-contact small">
                {a.phone && <a href={`tel:${a.phone}`}>{a.phone}</a>}
                {a.email && <a href={`mailto:${a.email}`}>{a.email}</a>}
              </div>
              <div className="muted small">
                {APPLICANT_SOURCE_LABELS[a.source] ?? a.source} · {fmtRelative(a.created_at)}
                {a.owner_id ? ` · ${userName(a.owner_id)}` : ""}
                {!hideProperty && (a.property_id
                  ? <> · <Link to={`/kohteet/${a.property_id}/vuokraus`}>{a.property_title}</Link></>
                  : " · ei kohdetta")}
                {a.contact_id ? <> · <Link to={`/henkilot/${a.contact_id}`}>myös asiakkaana</Link></> : null}
              </div>
              {(a.move_in || a.household) && <div className="small">{[a.move_in && `Muutto: ${a.move_in}`, a.household].filter(Boolean).join(" · ")}</div>}
              {a.message && <div className="small rl-msg">{a.message}</div>}
              {a.notes && <div className="small rl-notes">{a.notes}</div>}
            </div>
            <select className="chip-select" value={a.stage} onChange={(e) => setStage(a, e.target.value as ApplicantStage)} aria-label="Vaihe">
              {APPLICANT_STAGES.map((s) => <option key={s} value={s}>{APPLICANT_STAGE_LABELS[s]}</option>)}
            </select>
          </li>
        ))}
      </ul>
      {editing && <ApplicantModal applicant={editing} onClose={() => setEditing(null)}
        onSaved={(a) => { onChange(a); setEditing(null); }} onDeleted={() => { setEditing(null); onDeleted(); }} />}
    </>
  );
}

function ApplicantModal({ applicant, listingId, onClose, onSaved, onDeleted }: {
  applicant?: RentalApplicant; listingId?: number | null; onClose: () => void; onSaved: (a: RentalApplicant) => void; onDeleted?: () => void;
}) {
  const { toast } = useStore();
  const [f, setF] = useState({
    name: applicant?.name ?? "", email: applicant?.email ?? "", phone: applicant?.phone ?? "", message: applicant?.message ?? "",
    move_in: applicant?.move_in ?? "", household: applicant?.household ?? "", notes: applicant?.notes ?? "",
    source: (applicant?.source ?? "puhelu") as ApplicantSource, listing_id: listingId ?? applicant?.listing_id ?? null,
  });
  const [listings, setListings] = useState<RentalListing[] | null>(null);
  useEffect(() => {
    if (!applicant && !listingId) api.get<RentalListing[]>("/rentals/listings").then(setListings).catch(() => setListings([]));
  }, [applicant, listingId]);
  const [busy, setBusy] = useState(false);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async () => {
    if (!f.name.trim() && !f.email.trim() && !f.phone.trim()) { toast("Anna nimi, sähköposti tai puhelinnumero"); return; }
    setBusy(true);
    try {
      const { source, listing_id, ...rest } = f;
      const saved = applicant
        ? await api.patch<RentalApplicant>(`/rentals/applicants/${applicant.id}`, rest)
        : await api.post<RentalApplicant>("/rentals/applicants", { ...rest, source, listing_id });
      onSaved(saved);
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const remove = async () => {
    if (!applicant || !confirm("Poistetaanko tämä vuokralainen? Käytä tätä vain virheelliseen kirjaukseen.")) return;
    try { await api.del(`/rentals/applicants/${applicant.id}`); onDeleted?.(); } catch (e) { toast((e as Error).message); }
  };
  return (
    <Modal title={applicant ? "Vuokralaisen tiedot" : "Kirjaa vuokralainen"} onClose={onClose}>
      <div className="rl-form">
        <label>Nimi<input value={f.name} onChange={set("name")} autoFocus /></label>
        <div className="rl-form-2">
          <label>Puhelin<input value={f.phone} onChange={set("phone")} inputMode="tel" /></label>
          <label>Sähköposti<input value={f.email} onChange={set("email")} inputMode="email" type="email" /></label>
        </div>
        {!applicant && (
          <div className="rl-form-2">
            <label>Mistä tuli
              <select value={f.source} onChange={set("source")}>
                {APPLICANT_SOURCES.map((s) => <option key={s} value={s}>{APPLICANT_SOURCE_LABELS[s]}</option>)}
              </select>
            </label>
            {!listingId && (
              <label>Kohde
                <select value={f.listing_id ?? ""} onChange={(e) => setF({ ...f, listing_id: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">Ei tiettyä kohdetta</option>
                  {(listings ?? []).filter((x) => x.status !== "arkisto").map((x) => <option key={x.id} value={x.id}>{x.property_title}</option>)}
                </select>
              </label>
            )}
          </div>
        )}
        <div className="rl-form-2">
          <label>Toivottu muutto<input value={f.move_in} onChange={set("move_in")} placeholder="1.2. tai heti" /></label>
          <label>Ketkä muuttavat<input value={f.household} onChange={set("household")} placeholder="2 aikuista, kissa" /></label>
        </div>
        <label>Viesti<textarea rows={3} value={f.message} onChange={set("message")} /></label>
        <label>Omat muistiinpanot<textarea rows={3} value={f.notes} onChange={set("notes")} placeholder="Luottotiedot tarkistettu, työpaikka…" /></label>
        <p className="muted small">Älä kirjaa henkilötunnuksia tai terveystietoja.</p>
        <div className="rl-form-actions">
          {applicant && <button className="btn btn-small" onClick={remove}>Poista</button>}
          <span className="spacer" />
          <button className="btn" onClick={onClose}>Peruuta</button>
          <button className="btn btn-primary" disabled={busy} onClick={submit}>Tallenna</button>
        </div>
      </div>
    </Modal>
  );
}

// ---------------------------------------------------------------------------
// Asiakkaat › Vuokralaiset
// ---------------------------------------------------------------------------

export function ApplicantsView() {
  const [filter, setFilter] = useState<"avoimet" | "uusi" | "kaikki">("avoimet");
  const [items, setItems] = useState<RentalApplicant[] | null>(null);
  const [adding, setAdding] = useState(false);
  const load = useCallback(() => {
    api.get<RentalApplicant[]>(`/rentals/applicants${filter === "kaikki" ? "" : `?stage=${filter}`}`).then(setItems).catch(() => setItems([]));
  }, [filter]);
  useEffect(load, [load]);
  const groups = useMemo(() => {
    const m = new Map<string, { title: string; id: number | null; items: RentalApplicant[] }>();
    for (const a of items ?? []) {
      const k = String(a.property_id ?? 0);
      if (!m.has(k)) m.set(k, { title: a.property_title ?? "Ei tiettyä kohdetta", id: a.property_id, items: [] });
      m.get(k)!.items.push(a);
    }
    return [...m.values()];
  }, [items]);
  return (
    <div className="sl-page rl-page">
      <div className="rl-toolbar">
        <div className="seg" role="group" aria-label="Näytä">
          {([["avoimet", "Mukana olevat"], ["uusi", "Uudet"], ["kaikki", "Kaikki"]] as const).map(([k, label]) => (
            <button key={k} className={`seg-btn ${filter === k ? "seg-active" : ""}`} onClick={() => setFilter(k)}>{label}</button>
          ))}
        </div>
        <span className="spacer" />
        <button className="btn btn-primary btn-small" onClick={() => setAdding(true)}><Icon name="plus" size={12} />Kirjaa vuokralainen</button>
      </div>
      <p className="muted small">Vuokrailmoituksiin yhteyttä ottaneet. Pidetään erillään ostajista, joten ne eivät vaikuta myynnin lukuihin.</p>
      {items === null ? <p className="muted">Ladataan…</p> : !items.length ? (
        <EmptyState title="Ei vuokralaisia">Vuokralaiset näkyvät täällä, kun kirjaat heitä kohteen Vuokraus-välilehdellä tai he ottavat yhteyttä.</EmptyState>
      ) : groups.map((g) => (
        <section key={String(g.id)} className="rl-group">
          <h3 className="section-title">{g.id ? <Link to={`/kohteet/${g.id}/vuokraus`}>{g.title}</Link> : g.title} <span className="muted">({g.items.length})</span></h3>
          <ApplicantList items={g.items} hideProperty onDeleted={load}
            onChange={(a) => setItems((items ?? []).map((x) => (x.id === a.id ? a : x)))} />
        </section>
      ))}
      {adding && <ApplicantModal onClose={() => setAdding(false)} onSaved={() => { setAdding(false); load(); }} />}
    </div>
  );
}

// ---------------------------------------------------------------------------
// Kohteet › Vuokrailmoitukset
// ---------------------------------------------------------------------------

export function RentalListingsView() {
  const [items, setItems] = useState<RentalListing[] | null>(null);
  useEffect(() => { api.get<RentalListing[]>("/rentals/listings").then(setItems).catch(() => setItems([])); }, []);
  if (items === null) return <p className="muted page-pad">Ladataan…</p>;
  if (!items.length) {
    return (
      <EmptyState title="Ei vuokrailmoituksia">
        Avaa kohde ja valitse Myyntisivu › Tee vuokrailmoitus. Ilmoitus käyttää kohteen tietoja, ja täydennät vain vuokraan liittyvät kohdat.
      </EmptyState>
    );
  }
  return (
    <div className="sl-page rl-page">
      <ul className="rl-listings">
        {items.map((l) => (
          <li key={l.id}>
            <Link to={`/kohteet/${l.property_id}/vuokraus`} className="card rl-card">
              <div className="card-top">
                <span className="card-title">{l.property_title}</span>
                <span className={`rl-badge rl-${l.status}`}>{RENTAL_STATUS_LABELS[l.status]}</span>
              </div>
              <div className="card-facts">
                <span>{[l.property_address, l.property_city].filter(Boolean).join(", ") || "Osoite puuttuu"}</span>
                {l.rent != null && <span>{l.rent.toLocaleString("fi-FI")} €/kk</span>}
                {(l.available_from || l.available_note) && <span>Vapautuu {l.available_from ? fmtDate(l.available_from) : l.available_note}</span>}
              </div>
              <div className="small">
                {l.applicants_open ? `${l.applicants_open} vuokralaista mukana` : "Ei vuokralaisia"}
                {l.applicants_new ? <b> · {l.applicants_new} uutta</b> : null}
              </div>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Asiakkaan sivu: jos sama henkilö on kysynyt vuokra-asuntoa
// ---------------------------------------------------------------------------

export function ContactRentals({ contactId }: { contactId: number }) {
  const [items, setItems] = useState<RentalApplicant[]>([]);
  const load = useCallback(() => { api.get<RentalApplicant[]>(`/rentals/applicants?contact_id=${contactId}`).then(setItems).catch(() => {}); }, [contactId]);
  useEffect(load, [load]);
  if (!items.length) return null;
  return (
    <section>
      <h3 className="section-title">Vuokra-asunnon kysely ({items.length})</h3>
      <p className="muted small">Sama henkilö on ottanut yhteyttä vuokrailmoitukseen. Nämä eivät ole ostajan kiinnostuksia.</p>
      <ApplicantList items={items} onDeleted={load} onChange={(a) => setItems(items.map((x) => (x.id === a.id ? a : x)))} />
    </section>
  );
}
