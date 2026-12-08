import { useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link, useRouter } from "../../router";
import { Icon } from "../../components/icons";
import { EmptyState, fmtDate } from "../../components/ui";
import {
  CONTRACT_KINDS, CONTRACT_KIND_LABELS, FIELD_GROUPS, PARTY_FIELDS, SAMPLE_DATA, customPlaceholders, renderTemplate,
  type ContractKind, type ContractTemplate,
} from "../../../shared/contracts";
import { ScaledPreview } from "./ContractDocument";
import { useTemplates } from "./common";

const canEdit = (u: { is_admin: number; role: string } | null) => !!u && (!!u.is_admin || u.role === "johto");

export function TemplatesList() {
  const { me, userName, toast } = useStore();
  const { navigate } = useRouter();
  const [showArchived, setShowArchived] = useState(false);
  const { templates } = useTemplates(showArchived);

  const create = async () => {
    try {
      const t = await api.post<ContractTemplate>("/contracts/templates", {
        name: "Oma kauppakirjapohja", kind: "asunto_osake", body: "# KAUPPAKIRJA\n\n## 1. Osapuolet\n\n",
      });
      navigate(`/kauppakirjat/pohjat/${t.id}`);
    } catch (e) { toast((e as Error).message); }
  };

  return (
    <>
      <header className="page-head">
        <Link to="/kauppakirjat" className="icon-btn" ><Icon name="back" /></Link>
        <h1>Kauppakirjapohjat</h1>
        <span className="spacer" />
        <label className="muted small" style={{ display: "flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Näytä arkistoidut
        </label>
        {canEdit(me) && <button className="btn btn-primary" onClick={create}><Icon name="plus" size={14} />Uusi pohja</button>}
      </header>
      <div className="page-pad" style={{ paddingBottom: 0 }}>
        <div className="ck-banner ck-banner-warn">
          <strong>Oletuspohjat ovat esimerkkejä.</strong> Ne on laadittu yleisten suomalaisten käytäntöjen pohjalta, mutta niitä ei ole tarkistanut juristi.
          Tarkistuta pohjat juristilla tai liitä tilalle oma kauppakirjapohjanne. Kun pohja on tarkistettu, ylläpitäjä voi merkitä sen tarkistetuksi.
        </div>
      </div>
      {templates === null ? <div className="page-pad muted">Ladataan…</div> : templates.length === 0 ? (
        <EmptyState title="Ei pohjia" />
      ) : (
        <div className="ck-tpl-cards">
          {templates.map((t) => (
            <Link key={t.id} to={`/kauppakirjat/pohjat/${t.id}`} className="card">
              <div className="card-top">
                <span className="muted small">{CONTRACT_KIND_LABELS[t.kind]}</span>
                {t.approved_at
                  ? <span className="ck-badge ck-st-allekirjoitettu">Juristi tarkistanut</span>
                  : <span className="ck-badge ck-st-tarkistettavana">Tarkistamatta</span>}
              </div>
              <div className="card-title">{t.name}</div>
              <div className="card-sub muted small">
                {t.archived ? "Arkistoitu · " : ""}
                {t.updated_by ? `Muokannut ${userName(t.updated_by)} ${fmtDate(t.updated_at)}` : t.is_default ? "Sovelluksen oletuspohja" : ""}
              </div>
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

export function TemplateEditor({ id }: { id: number }) {
  const { me, userName, toast } = useStore();
  const { navigate } = useRouter();
  const [tpl, setTpl] = useState<ContractTemplate | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<ContractKind>("asunto_osake");
  const [body, setBody] = useState("");
  const [tab, setTab] = useState<"tiedot" | "esikatselu">("tiedot");
  const [notFound, setNotFound] = useState(false);
  const area = useRef<HTMLTextAreaElement>(null);
  const editable = canEdit(me);

  const load = (t: ContractTemplate) => { setTpl(t); setName(t.name); setKind(t.kind); setBody(t.body); };
  useEffect(() => { api.get<ContractTemplate>(`/contracts/templates/${id}`).then(load).catch(() => setNotFound(true)); }, [id]);

  if (notFound) return <EmptyState title="Pohjaa ei löytynyt" />;
  if (!tpl) return <div className="page-pad muted">Ladataan…</div>;

  const dirty = name !== tpl.name || kind !== tpl.kind || body !== tpl.body;
  const call = async (fn: () => Promise<ContractTemplate>, msg: string) => {
    try { load(await fn()); toast(msg); } catch (e) { toast((e as Error).message); }
  };
  const save = () => call(() => api.patch(`/contracts/templates/${tpl.id}`, { name, kind, body }), tpl.approved_at && body !== tpl.body ? "Tallennettu. Tarkistusmerkintä poistui, koska tekstiä muutettiin." : "Pohja tallennettu");
  const insert = (text: string) => {
    const el = area.current;
    if (!el || !editable) return;
    const s = el.selectionStart ?? body.length;
    const e = el.selectionEnd ?? body.length;
    const next = body.slice(0, s) + text + body.slice(e);
    setBody(next);
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(s + text.length, s + text.length); });
  };
  const copy = async () => {
    try {
      const t = await api.post<ContractTemplate>("/contracts/templates", { copy_from: tpl.id });
      toast("Pohja kopioitu");
      navigate(`/kauppakirjat/pohjat/${t.id}`);
    } catch (e) { toast((e as Error).message); }
  };
  const custom = customPlaceholders(body);
  const missingSample = renderTemplate(body, SAMPLE_DATA, kind).missing;

  return (
    <div>
      <header className="detail-head">
        <button className="icon-btn" onClick={() => navigate("/kauppakirjat/pohjat")} aria-label="Takaisin"><Icon name="back" /></button>
        <span className="muted ck-hide-mobile">Kauppakirjat › Pohjat</span>
        <span className="spacer" />
        {editable && <button className="btn ck-hide-mobile" onClick={copy}>Kopioi</button>}
        {editable && <button className="btn btn-primary" disabled={!dirty} onClick={save}>Tallenna</button>}
      </header>
      <div className="ck-mobile-tabs">
        <button className={`tab ${tab === "tiedot" ? "tab-active" : ""}`} onClick={() => setTab("tiedot")}>Teksti</button>
        <button className={`tab ${tab === "esikatselu" ? "tab-active" : ""}`} onClick={() => setTab("esikatselu")}>Esikatselu</button>
      </div>
      <div className="ck-tpl-editor" data-tab={tab}>
        <div className="ck-tpl-left">
          <input className="ck-title-input" value={name} disabled={!editable} onChange={(e) => setName(e.target.value)} aria-label="Pohjan nimi" />
          <div className="ck-fields">
            <label className="ck-field">Sopimustyyppi
              <select value={kind} disabled={!editable} onChange={(e) => setKind(e.target.value as ContractKind)}>
                {CONTRACT_KINDS.map((k) => <option key={k} value={k}>{CONTRACT_KIND_LABELS[k]}</option>)}
              </select>
            </label>
            <div className="ck-field">Juristin tarkistus
              {tpl.approved_at
                ? <span className="ck-badge ck-st-allekirjoitettu" style={{ alignSelf: "flex-start" }}>Tarkistettu {fmtDate(tpl.approved_at)} ({userName(tpl.approved_by)})</span>
                : <span className="ck-badge ck-st-tarkistettavana" style={{ alignSelf: "flex-start" }}>Tarkistamatta</span>}
            </div>
          </div>
          {!editable && <div className="ck-banner ck-banner-info">Vain johto ja ylläpitäjät voivat muokata pohjia.</div>}
          <div className="ck-help">
            <strong>Lisää kenttä tekstiin</strong> (napauta):
          </div>
          <div className="ck-chips">
            <button type="button" onClick={() => insert("{{#myyjat}}\n{{nimi}}, {{hetu}}\n{{osoite}}\n\n{{/myyjat}}")}>Myyjät</button>
            <button type="button" onClick={() => insert("{{#ostajat}}\n{{nimi}}, {{hetu}}\n{{osoite}}\n\n{{/ostajat}}")}>Ostajat</button>
            <button type="button" onClick={() => insert("{{allekirjoitukset}}")}>Allekirjoitukset</button>
            <button type="button" onClick={() => insert("{{sivunvaihto}}")}>Sivunvaihto</button>
            <button type="button" onClick={() => insert("{{myyjat_nimet}}")}>Myyjien nimet</button>
            <button type="button" onClick={() => insert("{{ostajat_nimet}}")}>Ostajien nimet</button>
          </div>
          {FIELD_GROUPS.map((g) => (
            <div key={g.title}>
              <div className="ck-help" style={{ marginBottom: 4 }}>{g.title}</div>
              <div className="ck-chips">
                {g.fields.filter((f) => !f.kinds || f.kinds.includes(kind) || kind === "muu").map((f) => (
                  <button type="button" key={f.key} title={`{{${f.key}}}`} onClick={() => insert(`{{${f.key}}}`)}>{f.label}</button>
                ))}
              </div>
            </div>
          ))}
          <textarea ref={area} className="ck-tpl-body" value={body} readOnly={!editable} onChange={(e) => setBody(e.target.value)}
            spellCheck={false} aria-label="Pohjan teksti" />
          {custom.length > 0 && (
            <div className="ck-banner ck-banner-info">
              Pohjan omat kentät (täytetään kauppakirjaa laadittaessa): {custom.map((c) => `{{${c}}}`).join(", ")}
            </div>
          )}
          <details className="ck-help">
            <summary><strong>Ohje: miten pohja kirjoitetaan</strong></summary>
            <p>Kirjoita teksti tavallisesti. Tyhjä rivi aloittaa uuden kappaleen.</p>
            <ul>
              <li><code># Otsikko</code> ja <code>## Väliotsikko</code></li>
              <li><code>- </code> rivin alussa tekee luettelon, <code>**teksti**</code> lihavoi</li>
              <li><code>{"{{kauppahinta}}"}</code> lisää kentän arvon. Tyhjä kenttä näkyy tulosteessa viivana.</li>
              <li><code>{"{{#kasiraha}}"} … {"{{/kasiraha}}"}</code> näyttää tekstin vain, jos kenttä on täytetty, ja <code>{"{{^kasiraha}}"} … {"{{/kasiraha}}"}</code> vain, jos se on tyhjä.</li>
              <li><code>{"{{#myyjat}}"} … {"{{/myyjat}}"}</code> toistetaan jokaiselle myyjälle. Sisällä voi käyttää kenttiä {PARTY_FIELDS.map((f) => `{{${f.key}}}`).join(", ")}.</li>
              <li>Voit keksiä myös omia kenttiä, esim. <code>{"{{autopaikka}}"}</code>. Ne tulevat kauppakirjan lomakkeelle kohtaan "Pohjan omat kentät".</li>
            </ul>
            <p>Oman Word-pohjan voi siirtää kopioimalla sen tekstin tähän ja korvaamalla täytettävät kohdat kentillä.</p>
          </details>
          {editable && (
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginTop: 4 }}>
              {!!me?.is_admin && (
                <button className="btn" disabled={dirty} title={dirty ? "Tallenna ensin" : ""}
                  onClick={() => call(() => api.post(`/contracts/templates/${tpl.id}/approve`, { approved: !tpl.approved_at }),
                    tpl.approved_at ? "Tarkistusmerkintä poistettu" : "Pohja merkitty juristin tarkistamaksi")}>
                  {tpl.approved_at ? "Poista tarkistusmerkintä" : "Merkitse juristin tarkistamaksi"}
                </button>
              )}
              {tpl.default_key && (
                <button className="btn" onClick={() => call(() => api.post(`/contracts/templates/${tpl.id}/reset`, {}), "Oletusteksti palautettu")}>
                  Palauta oletusteksti
                </button>
              )}
              <button className="btn" onClick={() => call(() => api.patch(`/contracts/templates/${tpl.id}`, { archived: !tpl.archived }),
                tpl.archived ? "Pohja palautettu käyttöön" : "Pohja arkistoitu")}>
                {tpl.archived ? "Palauta käyttöön" : "Arkistoi"}
              </button>
            </div>
          )}
          {missingSample.length > 0 && (
            <div className="muted small">Esikatselussa käytetään esimerkkitietoja. Keltaiset kohdat ovat kenttiä, joille ei ole esimerkkiä.</div>
          )}
        </div>
        <ScaledPreview body={body} data={SAMPLE_DATA} kind={kind} draft footer={name} />
      </div>
    </div>
  );
}
