// Kohteen Myyntisivu-välilehti: kaikki asuntokauppa.comin kohdesivulla näkyvät tiedot ja
// esikatselu, jonka sivusto itse piirtää oikealla kohdepohjalla (ks. worker/propertyPreview.ts).
import { useCallback, useEffect, useRef, useState } from "react";
import type React from "react";
import { api } from "../../api";
import { Icon } from "../../components/icons";
import { EditableField, type Field } from "../../components/EditableField";
import { fmtEur } from "../../components/ui";
import { statusToSite } from "../../../shared/propertySync";
import type { Property } from "../../../shared/constants";
import { PropertyFiles } from "./Files";
import { RentalBox } from "../rentals";
import "./listing.css";

type Save = (patch: Partial<Property>) => Promise<void> | void;

// Ryhmät samassa järjestyksessä kuin kohdesivun osiot (Yleiskuva, Sijoituslaskelma, Perustiedot, Taloyhtiö).
const GROUPS: { title: string; note?: string; fields: Field[] }[] = [
  {
    title: "Yleiskuva",
    note: "Osoitteesta tulee sivun otsikko ja verkko-osoite (asuntokauppa.com/kohteet/kaupunki/osoite).",
    fields: [
      { key: "address", label: "Osoite", placeholder: "Vesangantie 2 G 25" },
      { key: "city", label: "Kaupunki", placeholder: "Jyväskylä" },
      { key: "district", label: "Kaupunginosa", placeholder: "Palokunnanmäki" },
      { key: "room_count", label: "Huoneita", placeholder: "kaksio" },
      { key: "size_m2", label: "Pinta-ala m²", type: "number", mode: "decimal" },
    ],
  },
  {
    title: "Hinnat ja vastikkeet",
    fields: [
      { key: "price", label: "Velaton hinta €", type: "number", mode: "numeric" },
      { key: "sale_price", label: "Myyntihinta €", type: "number", mode: "numeric" },
      { key: "company_loan", label: "Yhtiölainaosuus €", type: "number", mode: "numeric", hint: "Tyhjänä sivu laskee sen velattomasta ja myyntihinnasta." },
      { key: "maintenance_fee", label: "Hoitovastike €/kk", type: "number", mode: "decimal" },
      { key: "financing_fee", label: "Rahoitusvastike €/kk", type: "number", mode: "decimal" },
      { key: "rent", label: "Vuokra €/kk", type: "number", mode: "decimal", hint: "Sijoituslaskelma näkyy sivulla, kun vuokra on annettu." },
    ],
  },
  {
    title: "Perustiedot",
    fields: [
      { key: "property_type", label: "Tyyppi", placeholder: "Kerrostalo" },
      { key: "rooms", label: "Huonejako", placeholder: "2h+kt" },
      { key: "floor", label: "Kerros", placeholder: "3/4" },
    ],
  },
  {
    title: "Taloyhtiö",
    fields: [
      { key: "housing_company", label: "Taloyhtiö", placeholder: "As Oy Esimerkki", hint: "Samalla nimellä kohde liittyy taloyhtiösivuun ja saman taloyhtiön muihin asuntoihin." },
      { key: "plot", label: "Tontti", placeholder: "Oma tai Vuokra" },
      { key: "plot_rent", label: "Tontin vuokravastike €/kk", type: "number", mode: "decimal" },
    ],
  },
  {
    title: "Myyntiteksti",
    note: "Näkyy sivun Yleiskuva-osiossa. Tyhjä rivi aloittaa uuden kappaleen. Tämä on julkinen teksti, eri kuin kohteen sisäinen kuvaus.",
    fields: [{ key: "sales_text", label: "Teksti", type: "long", placeholder: "Valmiiksi vuokrattu kaksio vuonna 2018 valmistuneesta taloyhtiöstä!" }],
  },
];

// Sama kaava kuin lisäosan AKU_Data_Merger::normalize_sheets_row (nettovuokratuotto ja kassavirta).
function calc(p: Property) {
  const hinta = p.price || ((p.sale_price ?? 0) + (p.company_loan ?? 0));
  if (!hinta || !p.rent) return null;
  const tuotto = ((p.rent - (p.maintenance_fee ?? 0)) * 12) / hinta * 100;
  const kassavirta = Math.round(p.rent - (p.maintenance_fee ?? 0) - (p.financing_fee ?? 0));
  return { tuotto, kassavirta };
}

function missing(p: Property) {
  const m: string[] = [];
  if (!p.address) m.push("osoite");
  if (!p.city) m.push("kaupunki");
  if (!p.price) m.push("velaton hinta");
  if (!p.size_m2) m.push("pinta-ala");
  return m;
}

const COVER_FIELD: Field = { key: "image_url", label: "Kansikuvan osoite", type: "url", hint: "Vain jos kuvia ei ole ladattu yllä." };

export function ListingPageTab({ p, save }: { p: Property; save: Save }) {
  const [filesRev, setFilesRev] = useState(0);
  const c = calc(p);
  const m = missing(p);
  const native = !p.site_ref || p.site_ref.startsWith("sheets_crm-");
  return (
    <div className="lp">
      <div className="lp-form">
        <button type="button" className="btn btn-small lp-jump" onClick={() => document.getElementById("lp-esikatselu")?.scrollIntoView({ behavior: "smooth" })}>
          Katso esikatselu ↓
        </button>
        <p className="muted small lp-intro">
          {native
            ? "Täytä kohteen myyntisivun tiedot. Esikatselu näyttää sivun täsmälleen sellaisena kuin se tulee asuntokauppa.comiin. Kohde ei näy sivuilla ennen kuin julkaiset sen."
            : "Kohde tulee sivustolta. Täällä muutetut kentät korvaavat sivuston arvot, ja esikatselu näyttää sivun muutosten kanssa."}
        </p>
        {GROUPS.map((g) => (
          <section key={g.title} className="lp-group">
            <h3 className="section-title">{g.title}</h3>
            {g.note && <p className="muted small">{g.note}</p>}
            <div className={g.fields.length > 1 ? "lp-grid" : ""}>
              {g.fields.map((f) => (
                <EditableField key={f.key} field={f} value={p[f.key]} onSave={(v) => save({ [f.key]: v } as Partial<Property>)} />
              ))}
            </div>
            {g.title === "Hinnat ja vastikkeet" && c && (
              <p className="small lp-calc">
                Sivu näyttää vuokratuotoksi <b>{c.tuotto.toLocaleString("fi-FI", { maximumFractionDigits: 2 })} %</b> ja
                kassavirraksi <b>{fmtEur(c.kassavirta)}/kk</b>.
              </p>
            )}
          </section>
        ))}
        <PropertyFiles propertyId={p.id} onChange={() => setFilesRev((n) => n + 1)} />
        <section className="lp-group"><EditableField field={COVER_FIELD} value={p.image_url} onSave={(v) => save({ image_url: v } as Partial<Property>)} /></section>
        <PublishBox p={p} save={save} missing={m} />
        <RentalBox p={p} />
      </div>
      <PreviewPanel p={p} missing={m} rev={filesRev} />
    </div>
  );
}

// Julkaisun tila: luonnos (ei näy), ajastettu (näkyy annettuna hetkenä) tai julkaistu.
export function publishState(p: Pick<Property, "web_published" | "publish_at">): "luonnos" | "ajastettu" | "julkaistu" {
  if (!p.web_published) return "luonnos";
  if (p.publish_at && Date.parse(p.publish_at) > Date.now()) return "ajastettu";
  return "julkaistu";
}

export const fmtDateTime = (iso: string) =>
  new Date(iso).toLocaleString("fi-FI", { weekday: "short", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });

/** ISO -> datetime-local-kentän arvo paikallisessa ajassa. */
export const toLocalInput = (iso: string | null) => {
  const d = iso ? new Date(iso) : new Date(Date.now() + 24 * 3600_000);
  if (!iso) d.setHours(9, 0, 0, 0);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

function PublishBox({ p, save, missing }: { p: Property; save: Save; missing: string[] }) {
  const native = !p.site_ref || p.site_ref.startsWith("sheets_crm-");
  const state = publishState(p);
  const [when, setWhen] = useState(() => toLocalInput(p.publish_at));
  const [scheduling, setScheduling] = useState(false);
  const blocked = missing.some((x) => x === "osoite" || x === "kaupunki");
  const statusOk = !!statusToSite(p.status);

  if (!native) {
    // Sivustolta tullut kohde: julkaisu hoidetaan sivuston puolella, CRM voi vain piilottaa sen.
    return (
      <section className="lp-group lp-publish">
        <h3 className="section-title">Julkaisu</h3>
        <label className="check">
          <input type="checkbox" checked={!!p.web_published}
            onChange={(e) => save({ web_published: e.target.checked ? 1 : 0 })} />
          Näytä kohde asuntokauppa.comissa
        </label>
        <p className="muted small">{p.web_published ? "Kohde näkyy sivuilla. Muutokset päivittyvät noin minuutissa." : "Kohde on piilotettu sivuilta."}</p>
      </section>
    );
  }

  return (
    <section className="lp-group lp-publish">
      <h3 className="section-title">Julkaisu</h3>
      <p className="small">
        <span className={`pub-badge pub-${state}`}>{state === "luonnos" ? "Luonnos" : state === "ajastettu" ? "Ajastettu" : "Julkaistu"}</span>{" "}
        {state === "luonnos" && "Kohde ei näy sivuilla. Esikatselu toimii silti."}
        {state === "ajastettu" && <>Kohde tulee näkyviin {fmtDateTime(p.publish_at!)}.</>}
        {state === "julkaistu" && (statusOk ? "Kohde näkyy sivuilla. Muutokset päivittyvät noin minuutissa." : "Kohde näkyy sivuilla, kun tila on Markkinoinnissa, Varattu tai Myyty.")}
      </p>
      {blocked && <p className="small lp-warn">Täytä osoite ja kaupunki ennen julkaisua.</p>}
      <div className="pub-actions">
        {state !== "julkaistu" && (
          <button className="btn btn-primary btn-small" disabled={blocked} onClick={() => {
            if (!confirm("Julkaistaanko kohde nyt asuntokauppa.comissa? Se näkyy kaikille noin minuutin kuluttua.")) return;
            save({ web_published: 1, publish_at: null });
          }}>Julkaise nyt</button>
        )}
        {state !== "julkaistu" && !scheduling && (
          <button className="btn btn-small" disabled={blocked} onClick={() => setScheduling(true)}>{state === "ajastettu" ? "Muuta ajastusta" : "Ajasta…"}</button>
        )}
        {state !== "luonnos" && (
          <button className="btn btn-small" onClick={() => {
            if (state === "julkaistu" && !confirm("Piilotetaanko kohde sivuilta? Se palaa luonnokseksi.")) return;
            save({ web_published: 0, publish_at: null });
          }}>{state === "ajastettu" ? "Peru ajastus" : "Palauta luonnokseksi"}</button>
        )}
      </div>
      {scheduling && (
        <div className="pub-schedule">
          <input type="datetime-local" value={when} onChange={(e) => setWhen(e.target.value)} aria-label="Julkaisuhetki" />
          <button className="btn btn-primary btn-small" onClick={() => {
            const d = new Date(when);
            if (Number.isNaN(d.getTime()) || d.getTime() < Date.now() + 60_000) { alert("Valitse tuleva päivä ja kellonaika."); return; }
            save({ web_published: 1, publish_at: d.toISOString() });
            setScheduling(false);
          }}>Ajasta</button>
          <button className="btn btn-small" onClick={() => setScheduling(false)}>Peruuta</button>
        </div>
      )}
      <p className="muted small">Kaikki luonnokset ja ajastukset näet Kohteet › Julkaisut -sivulla.</p>
    </section>
  );
}

function PreviewPanel({ p, missing, rev }: { p: Property; missing: string[]; rev: number }) {
  const fetchLink = useCallback(() => api.post<PreviewLink>(`/properties/${p.id}/preview`, {}), [p.id]);
  return (
    <SitePreview fetchLink={fetchLink} reloadKey={`${p.updated_at}#${rev}`} missing={missing} title="Myyntisivun esikatselu"
      note={<>Sivusto piirtää esikatselun itse samalla teemalla ja kohdepohjalla kuin oikeat kohdesivut, joten se näyttää täsmälleen samalta.
        Linkki toimii 2 tuntia, ei näy hakukoneille, ei laske katseluja, eikä sen lomakkeista lähde viestejä.
        Jos tässä näkyy sivuston "sivua ei löytynyt" -sivu, WordPress-lisäosasta puuttuu versio 4.51.0.</>} />
  );
}

type Mode = "tietokone" | "puhelin";
const DESKTOP_W = 1440;

export type PreviewLink = { url: string; expires_at: string };

/** Sivuston itse piirtämä esikatselu kehyksessä (kohteet ja taloyhtiösivut). */
export function SitePreview({ fetchLink: getLink, reloadKey, missing = [], title, note }: {
  fetchLink: () => Promise<PreviewLink>; reloadKey: string; missing?: string[]; title: string; note: React.ReactNode;
}) {
  const [mode, setMode] = useState<Mode>(() => (window.innerWidth < 860 ? "puhelin" : "tietokone"));
  const [link, setLink] = useState<{ url: string; expires_at: string } | null>(null);
  const [err, setErr] = useState("");
  const [reload, setReload] = useState(0);
  const [loading, setLoading] = useState(true);
  const boxRef = useRef<HTMLDivElement>(null);
  const [boxW, setBoxW] = useState(800);

  const fetchLink = useCallback(() => {
    setErr("");
    getLink()
      .then((l) => { setLink(l); setLoading(true); })
      .catch((e) => setErr((e as Error).message));
  }, [getLink]);
  useEffect(fetchLink, [fetchLink]);

  // Tallennuksen jälkeen ladataan sivu uudelleen (sivusto hakee tiedot CRM:stä joka latauksella).
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    const t = setTimeout(() => {
      if (link && Date.parse(link.expires_at) - Date.now() < 10 * 60 * 1000) fetchLink();
      else { setLoading(true); setReload((n) => n + 1); }
    }, 400);
    return () => clearTimeout(t);
  }, [reloadKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const el = boxRef.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBoxW(el.clientWidth));
    ro.observe(el);
    setBoxW(el.clientWidth);
    return () => ro.disconnect();
  }, []);

  // Tietokone: sivu piirretään 1440 px leveänä ja pienennetään mahtumaan. Puhelin: 390 × 844 (iPhone).
  // Sivua vieritetään esikatselun sisällä kuten oikeassa selaimessa.
  const frameW = mode === "tietokone" ? DESKTOP_W : 390;
  const scale = Math.min(1, (mode === "tietokone" ? boxW : boxW - 24) / frameW);
  // Korkeus kuin oikealla näytöllä (700–1000 px), jotta koko näytön osiot asettuvat kuten sivustolla.
  const frameH = mode === "tietokone"
    ? Math.max(700, Math.min(1000, Math.round((window.innerHeight - 230) / Math.max(scale, 0.3))))
    : 844;

  return (
    <section className="lp-preview" id="lp-esikatselu">
      <div className="lp-preview-bar">
        <h3 className="section-title">Esikatselu</h3>
        <div className="seg" role="group" aria-label="Näkymän koko">
          <button className={`seg-btn ${mode === "tietokone" ? "seg-active" : ""}`} onClick={() => setMode("tietokone")}>Tietokone</button>
          <button className={`seg-btn ${mode === "puhelin" ? "seg-active" : ""}`} onClick={() => setMode("puhelin")}>Puhelin</button>
        </div>
        <span className="spacer" />
        <button className="btn btn-small" onClick={() => { setLoading(true); setReload((n) => n + 1); }} disabled={!link}>Päivitä</button>
        {link && <a className="btn btn-small" href={link.url} target="_blank" rel="noreferrer"><Icon name="link" size={12} />Avaa omaan ikkunaan</a>}
      </div>
      {missing.length > 0 && <p className="small lp-warn">Sivulta puuttuu vielä: {missing.join(", ")}.</p>}
      {err && <p className="small lp-warn">{err}</p>}
      <div ref={boxRef} className={`lp-stage lp-stage-${mode}`}>
        {link && (
          <div className="lp-frame-wrap" style={{ width: Math.round(frameW * scale), height: Math.round(frameH * scale) }}>
            {loading && <div className="lp-loading muted small">Sivusto piirtää esikatselua…</div>}
            <iframe key={`${link.url}#${reload}#${mode}`} title={title} src={link.url}
              className="lp-frame" onLoad={() => setLoading(false)}
              style={{ width: frameW, height: frameH, transform: scale < 1 ? `scale(${scale})` : undefined }} />
          </div>
        )}
      </div>
      <p className="muted small">{note}</p>
    </section>
  );
}
