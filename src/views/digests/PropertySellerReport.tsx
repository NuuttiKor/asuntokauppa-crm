// Kohdesivun kortti: myyjän automaattinen viikkoraportti. Oletuksena pois päältä, jotta asiakkaalle ei lähde mitään vahingossa.
import { useEffect, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { isEmail, type DigestPreview, type PropertyDigest, type SellerRecipient } from "../../../shared/digests";
import { PreviewModal, Switch, fmtDateTime, STATUS_LABELS } from "./common";

export function PropertySellerReport({ propertyId }: { propertyId: number }) {
  const { toast, userName } = useStore();
  const [d, setD] = useState<PropertyDigest | null>(null);
  const [email, setEmail] = useState("");
  const [msg, setMsg] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [preview, setPreview] = useState<DigestPreview | null>(null);

  useEffect(() => {
    api.get<PropertyDigest>(`/digests/property/${propertyId}`).then((x) => { setD(x); setMsg(x.message ?? ""); }).catch(() => {});
  }, [propertyId]);
  useEffect(() => { if (!confirm) return; const t = setTimeout(() => setConfirm(false), 6000); return () => clearTimeout(t); }, [confirm]);
  if (!d) return null;

  const update = async (patch: Partial<{ enabled: boolean; recipients: SellerRecipient[]; message: string | null; cc_owner: boolean }>) => {
    setBusy(true);
    try { setD(await api.patch<PropertyDigest>(`/digests/property/${propertyId}`, patch)); }
    catch (e) { toast((e as Error).message); }
    finally { setBusy(false); }
  };

  const addRecipient = (r: SellerRecipient) => {
    const e = r.email.trim().toLowerCase();
    if (!isEmail(e)) { toast("Tarkista sähköpostiosoite"); return; }
    if (d.recipients.some((x) => x.email === e)) return;
    update({ recipients: [...d.recipients, { ...r, email: e }] });
    setEmail("");
  };
  const remove = (e: string) => {
    const left = d.recipients.filter((x) => x.email !== e);
    update({ recipients: left, ...(left.length ? {} : { enabled: false }) });
  };
  const send = async (test: boolean) => {
    setBusy(true);
    setConfirm(false);
    try {
      setD(await api.post<PropertyDigest>(`/digests/property/${propertyId}/send`, { test }));
      toast(test ? "Esikatselu lähetetty sinulle" : "Raportti lähetetty myyjälle");
    } catch (e) {
      toast((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const openPreview = async () => {
    try { setPreview(await api.get<DigestPreview>(`/digests/property/${propertyId}/preview?message=${encodeURIComponent(msg)}`)); }
    catch (e) { toast((e as Error).message); }
  };

  const suggestions = d.sellers.filter((s) => !d.recipients.some((r) => r.email === s.email.toLowerCase()));
  const status = !d.recipients.length
    ? "Lisää myyjän sähköposti, niin voit kytkeä raportin päälle."
    : !d.enabled ? "Pois päältä. Raporttia ei lähetetä automaattisesti."
    : !d.mail_ready ? "Päällä, mutta sähköpostin lähetystä ei ole vielä kytketty."
    : !d.auto ? "Päällä, mutta automaattinen lähetys on vielä pois päältä koko CRM:ssä."
    : `Päällä. Lähtee automaattisesti ${d.next_send}, kun kohde on markkinoinnissa tai varattu.`;

  return (
    <section>
      <div className="section-head">
        <h3 className="section-title">Myyjän viikkoraportti</h3>
        <Switch checked={d.enabled} disabled={busy || !d.recipients.length} label={d.enabled ? "Päällä" : "Pois"} onChange={(v) => update({ enabled: v })} />
      </div>
      <div className="dg-box">
        <p className="dg-text">{status}</p>
        {d.enabled && (!d.mail_ready || !d.auto) && (
          <div className="dg-warn">Ylläpitäjä kytkee lähetyksen kohdassa <Link to="/asetukset/koosteet">Asetukset → Koosteet</Link>.</div>
        )}

        <div>
          <div className="dg-muted" style={{ marginBottom: 6 }}>Vastaanottajat</div>
          {d.recipients.length > 0 && (
            <div className="dg-chips" style={{ marginBottom: 8 }}>
              {d.recipients.map((r) => (
                <span key={r.email} className="dg-chip" title={r.email}>
                  <span>{r.name ? `${r.name} · ${r.email}` : r.email}</span>
                  <button onClick={() => remove(r.email)} disabled={busy} aria-label={`Poista ${r.email}`}>×</button>
                </span>
              ))}
            </div>
          )}
          <div className="dg-add">
            <input type="email" placeholder="myyja@esimerkki.fi" value={email} onChange={(e) => setEmail(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && email.trim() && addRecipient({ email })} />
            <button className="btn" disabled={busy || !email.trim()} onClick={() => addRecipient({ email })}>Lisää</button>
            {suggestions.length > 0 && (
              <select value="" onChange={(e) => {
                const s = suggestions.find((x) => String(x.id) === e.target.value);
                if (s) addRecipient({ email: s.email, name: s.name, contact_id: s.id });
              }}>
                <option value="">Valitse myyjä henkilöistä…</option>
                {suggestions.map((s) => <option key={s.id} value={s.id}>{s.name ? `${s.name} (${s.email})` : s.email}</option>)}
              </select>
            )}
          </div>
        </div>

        <div>
          <div className="dg-muted" style={{ marginBottom: 6 }}>Viesti myyjälle (tulee raportin alkuun)</div>
          <textarea className="dg-message" rows={3} value={msg} placeholder="Esim. Tällä viikolla kaksi kävijää pyysi yksityisnäyttöä. Ehdotan, että pidämme vielä yhden yleisesittelyn sunnuntaina."
            onChange={(e) => setMsg(e.target.value)} onBlur={() => msg !== (d.message ?? "") && update({ message: msg })} />
          {d.message_at && <div className="dg-muted">Viesti päivitetty {fmtDateTime(d.message_at)}. Muista päivittää ennen seuraavaa raporttia.</div>}
        </div>

        <label className="dg-row" style={{ fontSize: 13 }}>
          <input type="checkbox" checked={d.cc_owner} disabled={busy} onChange={(e) => update({ cc_owner: e.target.checked })} />
          Kopio vastuuhenkilölle
        </label>

        <div className="dg-actions">
          <button className="btn" onClick={openPreview}>Esikatsele</button>
          <button className="btn" disabled={busy || !d.mail_ready} onClick={() => send(true)}>Lähetä testi itselleni</button>
          {confirm ? (
            <button className="btn dg-confirm" disabled={busy} onClick={() => send(false)}>Vahvista: lähetä {d.recipients.map((r) => r.email).join(", ")}</button>
          ) : (
            <button className="btn btn-primary" disabled={busy || !d.mail_ready || !d.recipients.length} onClick={() => setConfirm(true)}>Lähetä myyjälle nyt</button>
          )}
        </div>
        {d.last && (
          <div className="dg-muted">
            Viimeksi: <span className={`dg-status dg-status-${d.last.status}`}>{STATUS_LABELS[d.last.status]}</span>{" "}
            {fmtDateTime(d.last.created_at)} {d.last.sent_by ? `(${userName(d.last.sent_by)})` : "(automaattinen)"}
            {d.last.recipients.length > 0 && ` → ${d.last.recipients.join(", ")}`}
            {d.last.error && <div className="dg-error">{d.last.error}</div>}
          </div>
        )}
        <div className="dg-muted">Raportissa on kohdesivun katselut, yhteydenottojen ja näyttöjen määrät, tulevat näytöt ja käynnissä oleva markkinointi. Ostajien nimiä tai tarjousten summia ei näytetä.</div>
      </div>
      {preview && <PreviewModal preview={preview} onClose={() => setPreview(null)} />}
    </section>
  );
}
