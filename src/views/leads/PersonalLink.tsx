// Henkilökohtainen linkki: myyjä lähettää henkilölle linkin kohteeseen tai etusivulle.
// Kun henkilö avaa linkin (ja hyväksyy tilastoevästeet), hänen sivustokäyntinsä liitetään tähän
// henkilöön ja näkyvät lämpöpisteissä. Jokainen lähetys kirjataan lokiin lähettäjän nimellä.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { useStore } from "../../store";
import { LIcon } from "./common";

type Channel = "kopio" | "sahkoposti" | "tekstiviesti" | "whatsapp";

export function PersonalLinkCard({ contact }: { contact: { id: number; name: string | null; email: string | null; phone: string | null } }) {
  const { properties, toast } = useStore();
  const options = useMemo(
    () => properties.filter((p) => p.site_url && (p.status === "markkinoinnissa" || p.status === "tuleva" || p.status === "varattu"))
      .sort((a, b) => a.title.localeCompare(b.title, "fi")),
    [properties],
  );
  const [pid, setPid] = useState<number | "">("");
  const [link, setLink] = useState<{ url: string; title: string | null } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let off = false;
    setLink(null);
    setErr(null);
    api.get<{ url: string; title: string | null }>(`/contacts/${contact.id}/link${pid ? `?property_id=${pid}` : ""}`)
      .then((r) => { if (!off) setLink(r); })
      .catch((e) => { if (!off) setErr((e as Error).message); });
    return () => { off = true; };
  }, [contact.id, pid]);

  const first = (contact.name ?? "").trim().split(/\s+/)[0];
  const text = link
    ? `Hei${first ? " " + first : ""}! ${link.title ? `Tässä kohde, joka voisi kiinnostaa sinua: ${link.title}` : "Tässä linkki asuntokauppa.comiin"} ${link.url}`
    : "";
  const logSent = (channel: Channel) => {
    api.post(`/contacts/${contact.id}/link/sent`, { property_id: pid || null, channel }).catch(() => {});
  };
  const copy = async () => {
    if (!link) return;
    try { await navigator.clipboard.writeText(link.url); toast("Linkki kopioitu"); logSent("kopio"); }
    catch { window.prompt("Kopioi linkki", link.url); logSent("kopio"); }
  };
  const phoneDigits = (contact.phone ?? "").replace(/\D/g, "");
  const subject = link?.title ? `Kohde: ${link.title}` : "Asuntokauppa.com";

  return (
    <section className="plink">
      <div className="section-head"><h3 className="section-title">Henkilökohtainen linkki</h3></div>
      <p className="muted small plink-help">
        Lähetä linkki tälle henkilölle. Kun hän avaa sen, hänen käyntinsä sivustolla näkyvät täällä ja nostavat hänet listan kärkeen.
        Älä jaa linkkiä muille, koska se tunnistaa juuri tämän henkilön.
      </p>
      <select className="plink-select" value={pid} onChange={(e) => setPid(e.target.value ? Number(e.target.value) : "")} aria-label="Kohde">
        <option value="">Sivuston etusivu</option>
        {options.map((p) => <option key={p.id} value={p.id}>{p.title}</option>)}
      </select>
      {err ? <div className="muted small">{err}</div> : (
        <>
          <input className="plink-url" readOnly value={link?.url ?? "Luodaan linkkiä…"} onFocus={(e) => e.target.select()} />
          <div className="plink-actions">
            <button className="btn btn-small" disabled={!link} onClick={copy}><LIcon name="link" size={13} />Kopioi</button>
            {contact.email && link && (
              <a className="btn btn-small" onClick={() => logSent("sahkoposti")}
                href={`mailto:${contact.email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`}>
                <LIcon name="mail" size={13} />Sähköposti
              </a>
            )}
            {phoneDigits && link && (
              <>
                <a className="btn btn-small" onClick={() => logSent("tekstiviesti")} href={`sms:${contact.phone}?body=${encodeURIComponent(text)}`}>
                  <LIcon name="chat" size={13} />Tekstiviesti
                </a>
                <a className="btn btn-small" onClick={() => logSent("whatsapp")} target="_blank" rel="noreferrer"
                  href={`https://wa.me/${phoneDigits}?text=${encodeURIComponent(text)}`}>
                  <LIcon name="chat" size={13} />WhatsApp
                </a>
              </>
            )}
          </div>
        </>
      )}
    </section>
  );
}
