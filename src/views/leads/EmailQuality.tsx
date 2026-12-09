// Feikki- ja bottiosoitteet: varoitus liidin sivulla, ilmoitus Liidit-sivulla ja tarkistusnäkymä
// (Asetukset → Roskapostisuoja). Rajapinta: worker/emailQuality/routes.ts
import { useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { Link } from "../../router";
import { EmptyState, fmtDate } from "../../components/ui";
import { bumpLeads, useApiData } from "../../leadsStore";
import "./emailQuality.css";

type Verdict = "ok" | "epailyttava" | "esto";
type Assessment = { email: string; verdict: Verdict; reasons: string[]; suggestion?: string; override: "ok" | "roskaposti" | null };
type ReviewLead = {
  id: number; title: string | null; stage: string; source: string; created_at: string;
  contact_id: number | null; contact_name: string | null; contact_email: string; contact_phone: string | null;
  verdict: "epailyttava" | "esto"; reasons: string[]; suggestion?: string;
};
type Blocked = {
  id: number; email: string | null; name: string | null; phone: string | null; form: string | null; page_url: string | null;
  reasons: string[]; created_at: string; restored_lead_id: number | null; restored_at: string | null;
};
type Review = {
  leads: ReviewLead[]; dns_pending: number; blocked: Blocked[]; blocked_total: number; blocked_week: number;
  contacts: { id: number; name: string | null; email: string; reasons: string[] }[]; contacts_total: number;
};

const VERDICT_LABEL: Record<Exclude<Verdict, "ok">, string> = { esto: "Feikkiosoite", epailyttava: "Epäilyttävä" };

/** Merkitse roskapostiksi / kunnossa. Palauttaa true, jos onnistui. */
async function decide(leadId: number, what: "spam" | "ok", toast: (m: string) => void): Promise<boolean> {
  try {
    await api.post(`/email-quality/leads/${leadId}/${what}`, {});
    toast(what === "spam" ? "Merkitty roskapostiksi: liidi siirrettiin Menetetyt-vaiheeseen" : "Osoite merkitty kunnossa olevaksi");
    bumpLeads();
    return true;
  } catch (e) {
    toast((e as Error).message);
    return false;
  }
}

/** Liidin sivun varoitus, jos sähköpostiosoite näyttää feikiltä. */
export function EmailWarning({ leadId, email, stage }: { leadId: number; email: string | null; stage: string }) {
  const { toast } = useStore();
  const { data, reload } = useApiData<Assessment>(email ? `/email-quality/check?email=${encodeURIComponent(email)}` : null);
  const [busy, setBusy] = useState(false);
  if (!email || !data || data.verdict === "ok") return null;
  const spam = data.override === "roskaposti";
  const act = async (what: "spam" | "ok") => {
    setBusy(true);
    if (await decide(leadId, what, toast)) await reload();
    setBusy(false);
  };
  return (
    <section className={`eq-warning eq-${data.verdict}`}>
      <div className="eq-warning-head">
        <strong>{spam ? "Merkitty roskapostiksi" : data.verdict === "esto" ? "Sähköpostiosoite näyttää feikiltä" : "Tarkista sähköpostiosoite"}</strong>
      </div>
      <ul>{data.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      {data.suggestion && <p className="eq-suggestion">Ehkä tarkoitettu: <strong>{data.suggestion}</strong></p>}
      {!spam && (
        <div className="eq-actions">
          {(stage !== "menetetty") && <button className="btn btn-small eq-spam-btn" disabled={busy} onClick={() => act("spam")}>Merkitse roskapostiksi</button>}
          <button className="btn btn-small" disabled={busy} onClick={() => act("ok")}>Osoite on kunnossa</button>
          <Link to="/asetukset/roskaposti" className="eq-link">Kaikki tarkistettavat →</Link>
        </div>
      )}
    </section>
  );
}

/** Liidit-sivun ilmoitus: montako avointa liidiä odottaa tarkistusta. */
export function SuspiciousLeadsBanner() {
  const { data } = useApiData<{ suspicious: number }>("/email-quality/count");
  const n = data?.suspicious ?? 0;
  if (!n) return null;
  return (
    <Link to="/asetukset/roskaposti" className="lb-calls-banner eq-banner">
      <span><strong>{n} {n === 1 ? "liidi" : "liidiä"}</strong> {n === 1 ? "näyttää" : "näyttävät"} feikkiosoitteelta</span>
      <span className="spacer" /><span className="lb-calls-go">Tarkista →</span>
    </Link>
  );
}

/** Asetukset → Roskapostisuoja */
export function EmailQualityPage() {
  const { toast } = useStore();
  const { data, loading, error, reload } = useApiData<Review>("/email-quality/review");
  const [busy, setBusy] = useState<string | null>(null);

  if (loading && !data) return <div className="lb-loading muted">Tarkistetaan osoitteita…</div>;
  if (error || !data) return <EmptyState title="Tarkistusta ei voitu ladata">{error}</EmptyState>;

  const act = async (key: string, fn: () => Promise<boolean>) => {
    setBusy(key);
    if (await fn()) await reload();
    setBusy(null);
  };
  const spamAll = () => act("all", async () => {
    const targets = data.leads.filter((l) => l.verdict === "esto");
    if (!window.confirm(`Merkitäänkö ${targets.length} feikkiosoitteen liidiä roskapostiksi? Ne siirtyvät Menetetyt-vaiheeseen (ei poisteta).`)) return false;
    for (const l of targets) await api.post(`/email-quality/leads/${l.id}/spam`, {}).catch(() => undefined);
    toast(`${targets.length} liidiä merkitty roskapostiksi`);
    bumpLeads();
    return true;
  });
  const restore = (b: Blocked) => act(`b${b.id}`, async () => {
    try {
      const r = await api.post<{ lead_id: number }>(`/email-quality/blocked/${b.id}/restore`, {});
      toast(`Palautettu liidiksi L-${r.lead_id}`);
      bumpLeads();
      return true;
    } catch (e) {
      toast((e as Error).message);
      return false;
    }
  });
  const fakeCount = data.leads.filter((l) => l.verdict === "esto").length;

  return (
    <div className="eq-page">
      <p className="eq-intro">
        Sivuston lomakkeet ja lataukset hylkäävät jo valmiiksi kertakäyttöiset ja olemattomat sähköpostiosoitteet.
        Jos sellainen silti tulee CRM:ään, se pysäytetään tässä eikä siitä tule liidiä. Väärin pysäytetyn voi palauttaa liidiksi.
      </p>

      <section className="eq-section">
        <header className="eq-section-head">
          <h2>Tarkistettavat liidit</h2>
          <span className="muted small">{data.leads.length ? `${data.leads.length} kpl` : ""}</span>
          <span className="spacer" />
          {fakeCount > 1 && <button className="btn btn-small eq-spam-btn" disabled={!!busy} onClick={spamAll}>Merkitse kaikki {fakeCount} feikkiä roskapostiksi</button>}
        </header>
        {data.dns_pending > 0 && <p className="muted small">Osa verkkotunnuksista tarkistetaan vielä. Päivitä sivu hetken päästä.</p>}
        {!data.leads.length ? <p className="muted">Kaikkien avoimien liidien osoitteet näyttävät kunnollisilta.</p> : (
          <ul className="eq-list">
            {data.leads.map((l) => (
              <li key={l.id} className="eq-row">
                <div className="eq-row-main">
                  <div className="eq-row-top">
                    <span className={`eq-badge eq-badge-${l.verdict}`}>{VERDICT_LABEL[l.verdict]}</span>
                    <Link to={`/liidit/${l.id}`} className="eq-email">{l.contact_email}</Link>
                  </div>
                  <div className="muted small">L-{l.id} · {l.title ?? "Liidi"} · {fmtDate(l.created_at)}{l.contact_phone ? " · puhelinnumero annettu" : ""}</div>
                  <div className="eq-reasons">{l.reasons.join(" · ")}{l.suggestion ? ` · ehkä ${l.suggestion}` : ""}</div>
                </div>
                <div className="eq-row-actions">
                  <button className="btn btn-small eq-spam-btn" disabled={!!busy} onClick={() => act(`s${l.id}`, () => decide(l.id, "spam", toast))}>Roskapostia</button>
                  <button className="btn btn-small" disabled={!!busy} onClick={() => act(`o${l.id}`, () => decide(l.id, "ok", toast))}>Kunnossa</button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="eq-section">
        <header className="eq-section-head">
          <h2>Pysäytetyt lähetykset</h2>
          <span className="muted small">yhteensä {data.blocked_total}, viimeisen viikon aikana {data.blocked_week}</span>
        </header>
        {!data.blocked.length ? <p className="muted">Yhtään lähetystä ei ole vielä pysäytetty.</p> : (
          <ul className="eq-list">
            {data.blocked.map((b) => (
              <li key={b.id} className="eq-row">
                <div className="eq-row-main">
                  <div className="eq-row-top"><span className="eq-email">{b.email ?? "–"}</span>{b.name && <span className="muted small">{b.name}</span>}</div>
                  <div className="muted small">{fmtDate(b.created_at)}{b.form ? ` · ${b.form}` : ""}</div>
                  <div className="eq-reasons">{b.reasons.join(" · ")}</div>
                </div>
                <div className="eq-row-actions">
                  {b.restored_lead_id
                    ? <Link to={`/liidit/${b.restored_lead_id}`} className="small">Palautettu L-{b.restored_lead_id}</Link>
                    : <button className="btn btn-small" disabled={!!busy} onClick={() => restore(b)}>Palauta liidiksi</button>}
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {data.contacts_total > 0 && (
        <section className="eq-section">
          <header className="eq-section-head">
            <h2>Henkilöt, joiden osoite on virheellinen tai kertakäyttöinen</h2>
            <span className="muted small">{data.contacts_total} kpl</span>
          </header>
          <p className="muted small">Nämä ovat tulleet esimerkiksi ActiveCampaignista. Niitä ei poisteta automaattisesti; voit poistaa ne ActiveCampaignista.</p>
          <ul className="eq-list">
            {data.contacts.map((ct) => (
              <li key={ct.id} className="eq-row">
                <div className="eq-row-main">
                  <div className="eq-row-top"><Link to={`/henkilot/${ct.id}`} className="eq-email">{ct.email}</Link>{ct.name && <span className="muted small">{ct.name}</span>}</div>
                  <div className="eq-reasons">{ct.reasons.join(" · ")}</div>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}
      <p className="muted small">Ratkaisut kirjataan tekijän nimellä liidin historiaan.</p>
    </div>
  );
}
