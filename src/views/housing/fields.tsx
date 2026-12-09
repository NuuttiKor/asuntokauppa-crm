// Taloyhtiösivun lomakkeen kentät. Kuvaus kentistä on tiedostossa shared/housing.ts (samat kuin
// taloyhtiölisäosan omassa muokkaimessa), täällä vain niiden piirtäminen.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { Icon } from "../../components/icons";
import { UploadButton } from "../listing/Files";
import type { AktRow, HField, HousingImage } from "../../../shared/housing";

export type Images = Record<string, HousingImage>;
type Media = { id: number; url: string; thumb: string; name: string };

const IMG_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/avif";

export async function uploadImage(file: File): Promise<Media> {
  const fd = new FormData();
  fd.append("file", file, file.name);
  return api.upload<Media>("/media", fd);
}

/** Tekstikenttä, joka tallentaa vasta kun kirjoittaminen loppuu (ei joka näppäimellä). */
function TextInput({ value, onChange, area, rows, ph, type = "text" }: { value: string; onChange: (v: string) => void; area?: boolean; rows?: number; ph?: string; type?: string }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v !== value) onChange(v); };
  return area ? (
    <textarea className="hp-input" rows={rows ?? 4} value={v} placeholder={ph} onChange={(e) => setV(e.target.value)} onBlur={commit} />
  ) : (
    <input className="hp-input" type={type} value={v} placeholder={ph} onChange={(e) => setV(e.target.value)} onBlur={commit}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
  );
}

export function FieldView({ f, value, onChange, images, addImages }: {
  f: HField; value: unknown; onChange: (v: unknown) => void; images: Images; addImages: (m: Images) => void;
}) {
  const label = <label className="hp-label">{f.label}</label>;
  const hint = f.hint ? <p className="muted small hp-hint">{f.hint}</p> : null;
  switch (f.t) {
    case "text":
    case "url":
      return <div className="hp-field">{label}<TextInput value={String(value ?? "")} onChange={onChange} ph={f.ph} type={f.t === "url" ? "url" : "text"} />{hint}</div>;
    case "area":
      return <div className="hp-field">{label}<TextInput area rows={f.rows} value={String(value ?? "")} onChange={onChange} ph={f.ph} />{hint}</div>;
    case "html":
      return <div className="hp-field">{label}<TextInput area rows={8} value={String(value ?? "")} onChange={onChange} ph={f.ph} />{hint}</div>;
    case "check":
      return (
        <div className="hp-field">
          <label className="check"><input type="checkbox" checked={!!Number(value)} onChange={(e) => onChange(e.target.checked ? 1 : 0)} /> {f.label}</label>
          {hint}
        </div>
      );
    case "select":
      return (
        <div className="hp-field">
          {label}
          <div className="hp-options">
            {f.options.map(([v, l, d]) => (
              <label key={v} className={`hp-option ${value === v ? "hp-option-on" : ""}`}>
                <input type="radio" checked={value === v} onChange={() => onChange(v)} />
                <span><b>{l}</b>{d && <small className="muted"> {d}</small>}</span>
              </label>
            ))}
          </div>
          {hint}
        </div>
      );
    case "image":
      return <div className="hp-field">{label}<ImagePicker ids={Number(value) ? [Number(value)] : []} single images={images} addImages={addImages} onChange={(ids) => onChange(ids[0] ?? 0)} />{hint}</div>;
    case "images":
      return <div className="hp-field">{label}<ImagePicker ids={(value as number[]) ?? []} images={images} addImages={addImages} onChange={onChange} />{hint}</div>;
    case "rows":
      return <div className="hp-field">{label}<RowsEditor f={f} rows={(value as AktRow[]) ?? []} onChange={onChange} />{hint}</div>;
  }
}

export function ImagePicker({ ids, onChange, images, addImages, single }: {
  ids: number[]; onChange: (ids: number[]) => void; images: Images; addImages: (m: Images) => void; single?: boolean;
}) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [library, setLibrary] = useState(false);
  const list = ids.filter((n) => Number(n) > 0).map(Number);

  async function upload(files: FileList | null) {
    if (!files?.length) return;
    setErr("");
    const added: number[] = [];
    const meta: Images = {};
    const arr = single ? [files[0]] : [...files];
    for (let i = 0; i < arr.length; i++) {
      setBusy(`Ladataan ${i + 1}/${arr.length}`);
      try {
        const m = await uploadImage(arr[i]);
        added.push(m.id);
        meta[String(m.id)] = { url: m.url, thumb: m.thumb, name: m.name };
      } catch (e) {
        setErr(`${arr[i].name}: ${(e as Error).message}`);
      }
    }
    setBusy("");
    if (!added.length) return;
    addImages(meta);
    onChange(single ? [added[0]] : [...list, ...added]);
  }

  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const n = list.slice();
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  const others = Object.entries(images).filter(([id]) => !list.includes(Number(id)));

  return (
    <div className="hp-images">
      {list.length > 0 && (
        <ul className="pf-grid">
          {list.map((id, i) => {
            const im = images[String(id)];
            return (
              <li key={id} className="pf-img">
                {im ? <img src={im.thumb || im.url} alt={im.name ?? ""} loading="lazy" /> : <span className="hp-noimg muted small">Kuva {id}</span>}
                <div className="pf-tools">
                  {!single && <button type="button" className="icon-btn" title="Aiemmaksi" disabled={i === 0} onClick={() => move(i, -1)}>←</button>}
                  {!single && <button type="button" className="icon-btn" title="Myöhemmäksi" disabled={i === list.length - 1} onClick={() => move(i, 1)}>→</button>}
                  <button type="button" className="icon-btn" title="Poista sivulta" onClick={() => onChange(list.filter((x) => x !== id))}><Icon name="close" size={12} /></button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <div className="hp-row-actions">
        <UploadButton accept={IMG_ACCEPT} multiple={!single} label={single ? (list.length ? "Vaihda kuva" : "Lataa kuva") : "Lataa kuvia"} disabled={!!busy} onFiles={upload} />
        {others.length > 0 && <button type="button" className="btn btn-small" onClick={() => setLibrary((v) => !v)}>{library ? "Sulje" : "Valitse aiemmista"}</button>}
      </div>
      {library && (
        <ul className="pf-grid hp-library">
          {others.map(([id, im]) => (
            <li key={id} className="pf-img hp-pick" onClick={() => { onChange(single ? [Number(id)] : [...list, Number(id)]); if (single) setLibrary(false); }}>
              <img src={im.thumb || im.url} alt={im.name ?? ""} loading="lazy" />
            </li>
          ))}
        </ul>
      )}
      {busy && <p className="small">{busy}…</p>}
      {err && <p className="small lp-warn">{err}</p>}
    </div>
  );
}

function RowsEditor({ f, rows, onChange }: { f: Extract<HField, { t: "rows" }>; rows: AktRow[]; onChange: (v: AktRow[]) => void }) {
  const [busy, setBusy] = useState<number | null>(null);
  const set = (i: number, k: string, v: string) => onChange(rows.map((r, j) => (j === i ? { ...r, [k]: v } : r)));
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= rows.length) return;
    const n = rows.slice();
    [n[i], n[j]] = [n[j], n[i]];
    onChange(n);
  };
  return (
    <div className="hp-rows">
      {rows.map((r, i) => (
        <div key={i} className="hp-rowline">
          {f.cols.map(([k, l, ph]) => (
            <div key={k} className={`hp-cell hp-cell-${k}`}>
              <TextInput value={r[k] ?? ""} ph={ph ?? l} onChange={(v) => set(i, k, v)} />
            </div>
          ))}
          {f.upload && (
            <UploadButton accept="application/pdf,.doc,.docx,.xls,.xlsx,image/jpeg,image/png" multiple={false} label={busy === i ? "Ladataan…" : "Lataa"} disabled={busy !== null}
              onFiles={async (l) => {
                if (!l?.[0]) return;
                setBusy(i);
                try {
                  const m = await uploadImage(l[0]);
                  onChange(rows.map((x, j) => (j === i ? { ...x, url: m.url, nimi: x.nimi || l[0].name.replace(/\.[a-z0-9]+$/i, "") } : x)));
                } catch (e) { alert((e as Error).message); }
                setBusy(null);
              }} />
          )}
          <button type="button" className="icon-btn" title="Ylös" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
          <button type="button" className="icon-btn" title="Alas" disabled={i === rows.length - 1} onClick={() => move(i, 1)}>↓</button>
          <button type="button" className="icon-btn" title="Poista rivi" onClick={() => onChange(rows.filter((_, j) => j !== i))}><Icon name="trash" size={12} /></button>
        </div>
      ))}
      <button type="button" className="btn btn-small" onClick={() => onChange([...rows, Object.fromEntries(f.cols.map(([k]) => [k, ""]))])}>
        <Icon name="plus" size={12} />{f.add}
      </button>
    </div>
  );
}

// --- Asuntojen valinta --------------------------------------------------------

export type SiteListing = { uid: string; osoite: string; kaupunki: string; taloyhtio: string; tyyppi: string; status: string; velaton: number; kuva: string; nakyvyys: string };

const norm = (s: string) => s.toLowerCase().replace(/\b(asunto\s*oy|as\.?\s*oy|kiinteistö\s*oy|koy)\b/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();

export function ListingsPicker({ group, perus, onChange, images, addImages }: {
  group: Record<string, unknown>; perus: Record<string, unknown>; onChange: (patch: Record<string, unknown>) => void; images: Images; addImages: (m: Images) => void;
}) {
  const [all, setAll] = useState<SiteListing[] | null>(null);
  const [err, setErr] = useState("");
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => { api.get<SiteListing[]>("/housing-listings").then(setAll).catch((e) => setErr((e as Error).message)); }, []);
  const chosen = ((group.kohteet as string[]) ?? []).map(String);
  const lisatiedot = (group.lisatiedot as Record<string, string>) ?? {};
  const paneelikuvat = (group.paneelikuvat as Record<string, number[]>) ?? {};
  const byId = useMemo(() => new Map((all ?? []).map((l) => [l.uid, l])), [all]);

  const suggested = useMemo(() => {
    const names = [String(perus.virallinen_nimi ?? ""), ...String(perus.nimet ?? "").split(/\r?\n/)].map(norm).filter(Boolean);
    const street = String(perus.osoite ?? "").trim().toLowerCase();
    return (all ?? []).filter((l) => {
      if (chosen.includes(l.uid)) return false;
      const n = norm(l.taloyhtio);
      if (n && names.includes(n)) return true;
      const o = l.osoite.toLowerCase();
      return !!street && (o === street || o.startsWith(street + " "));
    });
  }, [all, perus, chosen]);
  const search = q.trim().toLowerCase();
  const results = search ? (all ?? []).filter((l) => !chosen.includes(l.uid) && `${l.osoite} ${l.kaupunki} ${l.taloyhtio}`.toLowerCase().includes(search)).slice(0, 20) : [];

  const setKohteet = (k: string[]) => onChange({ kohteet: k });
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= chosen.length) return;
    const n = chosen.slice();
    [n[i], n[j]] = [n[j], n[i]];
    setKohteet(n);
  };
  const row = (l: SiteListing | undefined, uid: string) => (
    <span className="hp-listing">
      <b>{l?.osoite || uid}</b>
      <span className="muted small"> {[l?.kaupunki, l?.tyyppi, l?.status, l?.velaton ? `${Math.round(l.velaton).toLocaleString("fi-FI")} €` : ""].filter(Boolean).join(" · ")}</span>
      {l && !["public", "vip", "both", "taloyhtio"].includes(l.nakyvyys) && (
        <span className="small lp-warn"> Piilotettu sivustolla, joten ei näy taloyhtiösivulla. Aseta näkyvyys WordPressin Näkyvyys-hallinnassa.</span>
      )}
    </span>
  );

  return (
    <div className="hp-field">
      <label className="hp-label">Sivun asunnot</label>
      <p className="muted small hp-hint">Asunnot tulevat sivustolta kuten muuallakin, ja jokaisella on oma kohdesivunsa. Myynnissä olevat näytetään ensin, sitten varatut ja myydyt.</p>
      {err && <p className="small lp-warn">{err}</p>}
      {chosen.length > 0 && (
        <ul className="hp-chosen">
          {chosen.map((uid, i) => (
            <li key={uid}>
              <div className="hp-chosen-line">
                {row(byId.get(uid), uid)}
                <span className="spacer" />
                <button type="button" className="btn btn-small" onClick={() => setOpen(open === uid ? null : uid)}>Lisätiedot</button>
                <button type="button" className="icon-btn" title="Ylös" disabled={i === 0} onClick={() => move(i, -1)}>↑</button>
                <button type="button" className="icon-btn" title="Alas" disabled={i === chosen.length - 1} onClick={() => move(i, 1)}>↓</button>
                <button type="button" className="icon-btn" title="Poista sivulta" onClick={() => setKohteet(chosen.filter((x) => x !== uid))}><Icon name="close" size={12} /></button>
              </div>
              {open === uid && (
                <div className="hp-chosen-extra">
                  <label className="hp-label">Lisätiedot asunnon paneeliin</label>
                  <TextInput area rows={3} value={lisatiedot[uid] ?? ""} onChange={(v) => onChange({ lisatiedot: { ...lisatiedot, [uid]: v } })} />
                  <label className="hp-label">Lisäkuvat paneeliin</label>
                  <ImagePicker ids={paneelikuvat[uid] ?? []} images={images} addImages={addImages}
                    onChange={(ids) => onChange({ paneelikuvat: { ...paneelikuvat, [uid]: ids } })} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
      {suggested.length > 0 && (
        <>
          <p className="small"><b>Ehdotukset</b> (taloyhtiön nimi tai katuosoite täsmää)</p>
          <ul className="hp-suggest">
            {suggested.map((l) => (
              <li key={l.uid}>{row(l, l.uid)}<span className="spacer" /><button type="button" className="btn btn-small" onClick={() => setKohteet([...chosen, l.uid])}>Lisää</button></li>
            ))}
          </ul>
          <button type="button" className="btn btn-small" onClick={() => setKohteet([...chosen, ...suggested.map((l) => l.uid)])}>Lisää kaikki ehdotukset</button>
        </>
      )}
      <input className="hp-input" placeholder="Hae muita kohteita osoitteella…" value={q} onChange={(e) => setQ(e.target.value)} />
      {results.length > 0 && (
        <ul className="hp-suggest">
          {results.map((l) => (
            <li key={l.uid}>{row(l, l.uid)}<span className="spacer" /><button type="button" className="btn btn-small" onClick={() => { setKohteet([...chosen, l.uid]); setQ(""); }}>Lisää</button></li>
          ))}
        </ul>
      )}
      {!all && !err && <p className="muted small">Haetaan sivuston kohteita…</p>}
    </div>
  );
}
