// CRM:ssä ladatut kohteen kuvat ja asiakirjat kohdesynkan feediin (lisäosa 4.51.0), ks. worker/sitePublish.ts.

type FileRow = { property_id: number; kind: string; url: string; thumb: string | null; name: string | null; label: string | null };
export type FeedMedia = Record<string, { kuvat: { url: string; thumb: string; nimi: string }[]; asiakirjat: { label: string; url: string }[] }>;

/** Kohdesynkan feediin: site_ref -> { kuvat, asiakirjat }. */
export async function feedMedia(db: D1Database, refs: Map<number, string>, onlyId?: number) {
  const out: FeedMedia = {};
  if (!refs.size) return out;
  const { results } = await (onlyId
    ? db.prepare("SELECT * FROM property_files WHERE property_id = ? ORDER BY kind, sort, id").bind(onlyId)
    : db.prepare("SELECT * FROM property_files ORDER BY property_id, kind, sort, id")).all<FileRow>();
  for (const f of results) {
    const ref = refs.get(f.property_id);
    if (!ref) continue;
    const m = (out[ref] ??= { kuvat: [], asiakirjat: [] });
    if (f.kind === "kuva") m.kuvat.push({ url: f.url, thumb: f.thumb || f.url, nimi: f.name ?? "" });
    else m.asiakirjat.push({ label: f.label || f.name || "Asiakirja", url: f.url });
  }
  return out;
}

