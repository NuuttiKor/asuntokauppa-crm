// Kohteen kuvat ja asiakirjat: ladataan CRM:ssä, tallentuvat sivuston mediakirjastoon (lisäosa 4.51.0).
// Kun kohteelle on ladattu kuvia, kohdesivu käyttää niitä Driven kuvien sijaan (ensimmäinen = kansikuva).
import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../../api";
import { Icon } from "../../components/icons";

export type PropertyFile = {
  id: number; property_id: number; kind: "kuva" | "asiakirja"; wp_id: number | null; url: string; thumb: string | null;
  name: string | null; label: string | null; mime: string | null; size: number | null; sort: number;
};

const IMG_ACCEPT = "image/jpeg,image/png,image/webp,image/gif,image/heic,image/heif,image/avif";
const DOC_ACCEPT = "application/pdf,.doc,.docx,.xls,.xlsx,image/jpeg,image/png";

/** Pienentää ison kuvan selaimessa ennen latausta (pidempi sivu enintään 2560 px), jottei lataus kestä. */
async function shrink(file: File): Promise<File> {
  if (!/^image\/(jpeg|png|webp)$/.test(file.type) || file.size < 1.5 * 1024 * 1024) return file;
  try {
    const bmp = await createImageBitmap(file);
    const max = 2560;
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    if (k === 1 && file.size < 6 * 1024 * 1024) return file;
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * k);
    canvas.height = Math.round(bmp.height * k);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, "image/jpeg", 0.86));
    if (!blob || blob.size >= file.size) return file;
    return new File([blob], file.name.replace(/\.[a-z0-9]+$/i, "") + ".jpg", { type: "image/jpeg" });
  } catch {
    return file;
  }
}

export function PropertyFiles({ propertyId, onChange }: { propertyId: number; onChange?: () => void }) {
  const [files, setFiles] = useState<PropertyFile[] | null>(null);
  const [busy, setBusy] = useState<string>("");
  const [err, setErr] = useState("");
  const load = useCallback(() => {
    api.get<PropertyFile[]>(`/properties/${propertyId}/files`).then(setFiles).catch((e) => setErr((e as Error).message));
  }, [propertyId]);
  useEffect(load, [load]);

  const changed = () => { load(); onChange?.(); };

  async function uploadMany(list: FileList | null, kind: "kuva" | "asiakirja") {
    if (!list?.length) return;
    setErr("");
    const arr = [...list];
    for (let i = 0; i < arr.length; i++) {
      setBusy(`Ladataan ${i + 1}/${arr.length}: ${arr[i].name}`);
      try {
        const f = kind === "kuva" ? await shrink(arr[i]) : arr[i];
        const fd = new FormData();
        fd.append("file", f, f.name);
        fd.append("kind", kind);
        await api.upload(`/properties/${propertyId}/files`, fd);
      } catch (e) {
        setErr(`${arr[i].name}: ${(e as Error).message}`);
      }
    }
    setBusy("");
    changed();
  }

  async function move(list: PropertyFile[], i: number, d: -1 | 1) {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const ids = list.map((f) => f.id);
    [ids[i], ids[j]] = [ids[j], ids[i]];
    setFiles((cur) => (cur ? [...cur.filter((f) => f.kind !== list[0].kind), ...ids.map((id) => list.find((f) => f.id === id)!)] : cur));
    await api.post(`/properties/${propertyId}/files/order`, { ids }).catch((e) => setErr((e as Error).message));
    changed();
  }

  async function remove(f: PropertyFile) {
    if (!confirm(`Poistetaanko ${f.kind === "kuva" ? "kuva" : "asiakirja"} ${f.label || f.name || ""}? Se poistuu myös sivustolta.`)) return;
    await api.del(`/property-files/${f.id}`).catch((e) => setErr((e as Error).message));
    changed();
  }

  const kuvat = (files ?? []).filter((f) => f.kind === "kuva");
  const docs = (files ?? []).filter((f) => f.kind === "asiakirja");

  return (
    <>
      <section className="lp-group">
        <h3 className="section-title">Kuvat</h3>
        <p className="muted small">
          {kuvat.length
            ? "Sivu näyttää nämä kuvat tässä järjestyksessä. Ensimmäinen on kansikuva kohdelistassa."
            : "Lataa kohteen kuvat tähän. Ilman ladattuja kuvia sivusto hakee kuvat Driven pääkansiosta osoitteen perusteella kuten ennenkin."}
        </p>
        {kuvat.length > 0 && (
          <ul className="pf-grid">
            {kuvat.map((f, i) => (
              <li key={f.id} className="pf-img">
                <img src={f.thumb || f.url} alt={f.name ?? ""} loading="lazy" />
                {i === 0 && <span className="pf-badge">Kansikuva</span>}
                <div className="pf-tools">
                  <button type="button" className="icon-btn" title="Aiemmaksi" disabled={i === 0} onClick={() => move(kuvat, i, -1)}>←</button>
                  <button type="button" className="icon-btn" title="Myöhemmäksi" disabled={i === kuvat.length - 1} onClick={() => move(kuvat, i, 1)}>→</button>
                  <button type="button" className="icon-btn" title="Poista" onClick={() => remove(f)}><Icon name="trash" size={12} /></button>
                </div>
              </li>
            ))}
          </ul>
        )}
        <UploadButton accept={IMG_ACCEPT} label="Lisää kuvia" disabled={!!busy} onFiles={(l) => uploadMany(l, "kuva")} />
      </section>

      <section className="lp-group">
        <h3 className="section-title">Asiakirjat</h3>
        <p className="muted small">Näkyvät kohdesivun Asiakirjat-osiossa ennen Driven asiakirjoja. Nimeä asiakirja niin kuin sen pitää sivulla näkyä.</p>
        {docs.length > 0 && (
          <ul className="pf-docs">
            {docs.map((f, i) => (
              <li key={f.id}>
                <Icon name="doc" size={14} />
                <DocLabel f={f} onSaved={changed} />
                <a className="muted small" href={f.url} target="_blank" rel="noreferrer">Avaa</a>
                <button type="button" className="icon-btn" title="Aiemmaksi" disabled={i === 0} onClick={() => move(docs, i, -1)}>↑</button>
                <button type="button" className="icon-btn" title="Myöhemmäksi" disabled={i === docs.length - 1} onClick={() => move(docs, i, 1)}>↓</button>
                <button type="button" className="icon-btn" title="Poista" onClick={() => remove(f)}><Icon name="trash" size={12} /></button>
              </li>
            ))}
          </ul>
        )}
        <UploadButton accept={DOC_ACCEPT} label="Lisää asiakirjoja" disabled={!!busy} onFiles={(l) => uploadMany(l, "asiakirja")} />
        <p className="muted small">Tiedostot tallentuvat asuntokauppa.comin mediakirjastoon. Niiden osoitteessa on satunnainen osa, joten julkaisemattoman kohteen tiedostoja ei löydä arvaamalla.</p>
      </section>
      {busy && <p className="small">{busy}…</p>}
      {err && <p className="small lp-warn">{err}</p>}
    </>
  );
}

export function UploadButton({ accept, label, onFiles, disabled, multiple = true }: { accept: string; label: string; onFiles: (l: FileList | null) => void; disabled?: boolean; multiple?: boolean }) {
  const ref = useRef<HTMLInputElement>(null);
  return (
    <>
      <input ref={ref} type="file" accept={accept} multiple={multiple} hidden
        onChange={(e) => { onFiles(e.target.files); e.target.value = ""; }} />
      <button type="button" className="btn btn-small pf-add" disabled={disabled} onClick={() => ref.current?.click()}>
        <Icon name="plus" size={12} />{label}
      </button>
    </>
  );
}

function DocLabel({ f, onSaved }: { f: PropertyFile; onSaved: () => void }) {
  const [v, setV] = useState(f.label ?? f.name ?? "");
  useEffect(() => setV(f.label ?? f.name ?? ""), [f.label, f.name]);
  return (
    <input className="pf-label" value={v} aria-label="Asiakirjan nimi" onChange={(e) => setV(e.target.value)}
      onBlur={() => { if (v.trim() !== (f.label ?? "")) api.patch(`/property-files/${f.id}`, { label: v }).then(onSaved).catch(() => {}); }}
      onKeyDown={(e) => { if (e.key === "Enter") (e.target as HTMLInputElement).blur(); }} />
  );
}
