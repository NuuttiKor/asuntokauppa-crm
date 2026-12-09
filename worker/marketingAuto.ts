// Kohteen markkinointikanavien automaattinen tilannekuva.
// CRM päättelee kanavan tilan ja luvut datasta, joka sillä jo on, jotta kenenkään ei tarvitse merkitä niitä käsin:
//  - Verkkosivu: kohteen tila ja julkaisu asuntokauppa.comissa (kohdesynkka), katselut WP-lisäosalta
//  - Meta, Google Ads, ChatGPT Ads: mainostilien luvut, jotka worker/mdata/store.ts kokoaa marketing_channels-tauluun
//  - Sähköpostilista: CRM:n listajono ja lähetykset sekä ActiveCampaignin uutiskirjeklikit
//  - Kaikki kanavat: liidien määrä kanavittain (sama päättely kuin raporteissa)
// Etuovi, Oikotie ja orgaaninen some jäävät käsin merkittäviksi; niillekin näytetään CRM:ään tulleet yhteydenotot.

import { leadChannels, type LeadRow } from "./reports";
import {
  CHANNELS, type Channel, type ChannelAuto, type ChannelRow, type ChannelStatus,
} from "../shared/marketing";
import type { ReportChannel } from "../shared/reports";

const DAY = 86400000;
const todayUtc = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => new Date(Date.parse(iso.slice(0, 10) + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
/** Sähköpostikanava näkyy käynnissä olevana kaksi viikkoa lähetyksen tai viimeisen klikin jälkeen. */
const EMAIL_ACTIVE_DAYS = 14;
/** Mainoskanavan rivi on mainostilin koostama (worker/mdata/store.ts, REF_PREFIX). */
export const isAdRollup = (r: Pick<ChannelRow, "data_source" | "external_ref"> | undefined | null) =>
  !!r && r.data_source === "auto" && !!r.external_ref?.startsWith("ads:");

const fmtFi = (iso: string) => {
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${Number(d)}.${Number(m)}.${y}`;
};
const nf = (n: number) => n.toLocaleString("fi-FI");

/** Liidin kanava (raporttien päättely) → markkinoinnin kanava. Suosittelijat ja käsin lisätyt eivät kuulu millekään kanavalle. */
function toMarketingChannel(ch: ReportChannel, utm: Record<string, string> | null): Channel | null {
  switch (ch) {
    case "meta": return "meta";
    case "google_ads": return "google_ads";
    case "chatgpt_ads": return "chatgpt_ads";
    case "sahkoposti": return "email";
    case "some": return "some";
    case "portaalit": return JSON.stringify(utm ?? {}).toLowerCase().includes("oikotie") ? "oikotie" : "etuovi";
    case "haku": case "ai": case "suora": case "muu": return "website";
    default: return null;
  }
}

type PropInfo = {
  id: number; status: string; site_ref: string | null; site_url: string | null; web_published: number;
  listed_at: string | null; marketing_since: string | null; first_view: string | null; views: number; views_7d: number;
  publish_date: string | null;
};

export type AutoMap = Map<number, Partial<Record<Channel, ChannelAuto>>>;

/**
 * Laskee kohteiden kanavien automaattisen tilan. `ids` rajaa kohteet (tyhjä = kaikki paitsi arkistoidut).
 * Palauttaa myös kohteen kaikkien liidien määrän.
 */
export async function autoChannels(db: D1Database, ids?: number[]): Promise<{ auto: AutoMap; leadsTotal: Map<number, number> }> {
  const filter = ids ? "p.id IN (SELECT value FROM json_each(?1))" : "p.status != 'arkisto'";
  const bind = ids ? [JSON.stringify(ids)] : [];
  const weekAgo = addDays(todayUtc(), -6);
  const [props, leads, queue, clicks, adRows] = await Promise.all([
    db.prepare(
      `SELECT p.id, p.status, p.site_ref, p.site_url, COALESCE(p.web_published, 0) AS web_published,
         (SELECT l.listed_at FROM property_listed l WHERE l.property_id = p.id) AS listed_at,
         (SELECT MAX(a.created_at) FROM activity_log a WHERE a.entity_type = 'property' AND a.entity_id = p.id
            AND a.action = 'updated' AND json_extract(a.changes, '$.status[1]') = 'markkinoinnissa') AS marketing_since,
         (SELECT MIN(v.day) FROM property_views v WHERE v.property_id = p.id) AS first_view,
         COALESCE((SELECT SUM(v.views) FROM property_views v WHERE v.property_id = p.id), 0) AS views,
         COALESCE((SELECT SUM(v.views) FROM property_views v WHERE v.property_id = p.id AND v.day >= '${weekAgo}'), 0) AS views_7d,
         (SELECT m.publish_date FROM property_marketing m WHERE m.property_id = p.id) AS publish_date
       FROM properties p WHERE ${filter}`,
    ).bind(...bind).all<PropInfo>(),
    db.prepare(
      `SELECT l.id, l.contact_id, l.property_id, l.source, l.utm, l.created_by FROM leads l JOIN properties p ON p.id = l.property_id WHERE l.intent = 'yhteydenotto' AND ${filter}`,
    ).bind(...bind).all<Pick<LeadRow, "id" | "contact_id" | "property_id" | "source" | "utm" | "created_by">>(),
    db.prepare(
      `SELECT q.property_id, q.status, s.title AS send_title, s.planned_date, s.sent_at, s.status AS send_status
       FROM email_queue q LEFT JOIN email_sends s ON s.id = q.send_id JOIN properties p ON p.id = q.property_id
       WHERE q.status != 'hylatty' AND ${filter} ORDER BY q.id`,
    ).bind(...bind).all<{ property_id: number; status: string; send_title: string | null; planned_date: string | null; sent_at: string | null; send_status: string | null }>(),
    db.prepare(
      `SELECT e.property_id, COUNT(*) AS n, MIN(e.created_at) AS first_at, MAX(e.created_at) AS last_at
       FROM email_events e JOIN properties p ON p.id = e.property_id WHERE e.type = 'click' AND ${filter} GROUP BY e.property_id`,
    ).bind(...bind).all<{ property_id: number; n: number; first_at: string; last_at: string }>(),
    db.prepare(
      `SELECT ch.property_id, ch.channel, ch.status, ch.start_date, ch.end_date, ch.data_source, ch.external_ref
       FROM marketing_channels ch JOIN properties p ON p.id = ch.property_id
       WHERE ch.channel IN ('meta','google_ads','chatgpt_ads') AND ${filter}`,
    ).bind(...bind).all<Pick<ChannelRow, "property_id" | "channel" | "status" | "start_date" | "end_date" | "data_source" | "external_ref">>(),
  ]);

  // Liidit kanavittain
  const leadCount = new Map<string, number>();
  const leadsTotal = new Map<number, number>();
  if (leads.results.length) {
    const chOf = await leadChannels(db, leads.results as LeadRow[]);
    for (const l of leads.results) {
      leadsTotal.set(l.property_id!, (leadsTotal.get(l.property_id!) ?? 0) + 1);
      const info = chOf.get(l.id);
      const ch = info ? toMarketingChannel(info.channel, info.utm) : null;
      if (ch) leadCount.set(`${l.property_id}|${ch}`, (leadCount.get(`${l.property_id}|${ch}`) ?? 0) + 1);
    }
  }
  const leadsOf = (pid: number, ch: Channel) => leadCount.get(`${pid}|${ch}`) ?? 0;

  const queueBy = new Map<number, typeof queue.results>();
  for (const q of queue.results) queueBy.set(q.property_id, [...(queueBy.get(q.property_id) ?? []), q]);
  const clicksBy = new Map(clicks.results.map((r) => [r.property_id, r]));
  const adBy = new Map(adRows.results.map((r) => [`${r.property_id}|${r.channel}`, r]));

  const t = todayUtc();
  const auto: AutoMap = new Map();
  for (const p of props.results) {
    const out: Partial<Record<Channel, ChannelAuto>> = {};
    const base = (ch: Channel): ChannelAuto => ({
      status: "ei", locked: false, start_date: null, end_date: null, views: null, views_7d: null, clicks: null, leads: leadsOf(p.id, ch), note: "",
    });

    // --- Verkkosivu ---
    // Sama ehto kuin kohteen Verkkosivut-osion "Näkyy sivuilla": julkaisu päällä. Tuoreet katselut kertovat saman.
    const onSite = !!p.web_published || p.views_7d > 0;
    const listed = p.listed_at && p.listed_at >= "2001" ? p.listed_at.slice(0, 10) : null;
    const web = base("website");
    web.locked = true;
    web.views = p.views;
    web.views_7d = p.views_7d;
    web.start_date = listed ?? p.first_view ?? p.marketing_since?.slice(0, 10) ?? null;
    const viewsText = p.views ? `${nf(p.views)} katselua, ${nf(p.views_7d)} viimeisen 7 päivän aikana` : "Katseluja ei ole vielä kirjattu";
    if (p.status === "tuleva") {
      web.status = onSite ? "valmis" : "suunnitteilla";
      web.start_date = null;
      web.note = onSite ? "Kohde on sivustolla tulevana. Se näkyy myynnissä, kun tila vaihtuu markkinoinnissa olevaksi." : `Julkaistaan sivustolle, kun kohde siirtyy markkinointiin${p.publish_date ? ` (suunniteltu ${fmtFi(p.publish_date)})` : ""}.`;
    } else if (p.status === "markkinoinnissa" || p.status === "varattu") {
      web.status = onSite ? "kaynnissa" : "ei";
      web.note = onSite ? `Kohde on asuntokauppa.comissa${p.status === "varattu" ? " (varattu)" : ""}. ${viewsText}.` : "Kohde ei näy sivustolla. Julkaise se kohteen Verkkosivut-osiosta (Näytä kohde asuntokauppa.comissa).";
    } else {
      web.status = onSite || p.views ? "paattynyt" : "ei";
      web.note = onSite || p.views ? `Myynti päättynyt. ${viewsText}.` : "Kohde ei ollut sivustolla.";
    }
    if (!onSite && web.status === "ei" && p.status !== "tuleva" && p.views) web.note += ` Sivustolta on kirjattu ${nf(p.views)} katselua.`;
    out.website = web;

    // --- Mainoskanavat ---
    for (const ch of ["meta", "google_ads", "chatgpt_ads"] as const) {
      const a = base(ch);
      const r = adBy.get(`${p.id}|${ch}`);
      if (isAdRollup(r)) {
        a.locked = true;
        a.status = r!.status as ChannelStatus;
        a.start_date = r!.start_date;
        a.end_date = r!.end_date;
        a.note = a.status === "kaynnissa" ? "Mainostilin mukaan kampanja on käynnissä." : "Mainostilin mukaan kampanja ei ole enää käytössä.";
      } else {
        a.status = r?.status as ChannelStatus ?? "ei";
        a.note = "Tila päivittyy automaattisesti, kun mainostililtä tulee tälle kohteelle kytketyn kampanjan lukuja.";
      }
      out[ch] = a;
    }

    // --- Sähköpostilista ---
    const em = base("email");
    em.locked = true;
    const qs = queueBy.get(p.id) ?? [];
    const sent = qs.filter((q) => q.status === "lahetetty");
    const pending = qs.find((q) => q.status === "valittu" || q.status === "ehdolla");
    const ck = clicksBy.get(p.id);
    em.clicks = ck?.n ?? null;
    const sentDates = sent.map((q) => (q.sent_at ?? q.planned_date ?? "").slice(0, 10)).filter(Boolean).sort();
    const lastSent = sentDates[sentDates.length - 1] ?? null;
    const lastActivity = [lastSent, ck?.last_at.slice(0, 10)].filter(Boolean).sort().pop() ?? null;
    em.start_date = [sentDates[0], ck?.first_at.slice(0, 10)].filter(Boolean).sort()[0] ?? null;
    const clickText = ck ? ` Uutiskirjeistä ${nf(ck.n)} klikkiä kohteeseen.` : "";
    if (lastActivity && lastActivity >= addDays(t, -EMAIL_ACTIVE_DAYS)) {
      em.status = "kaynnissa";
      em.note = (lastSent ? `Lähetetty listalle ${fmtFi(lastSent)}${sent.length > 1 ? ` (${sent.length} kertaa)` : ""}.` : "Kohde on ollut uutiskirjeessä.") + clickText;
    } else if (pending) {
      em.status = pending.status === "valittu" ? "valmis" : "suunnitteilla";
      em.note = pending.status === "valittu" && pending.send_title
        ? `Mukana lähetyksessä ${pending.send_title}${pending.planned_date ? ` (${fmtFi(pending.planned_date)})` : ""}.`
        : "Ehdolla seuraavaan sähköpostilähetykseen.";
      if (lastSent) em.note += ` Lähetetty aiemmin ${fmtFi(lastSent)}.`;
      em.note += clickText;
    } else if (lastActivity) {
      em.status = "paattynyt";
      em.end_date = lastActivity;
      em.note = (lastSent ? `Lähetetty listalle viimeksi ${fmtFi(lastSent)}${sent.length > 1 ? ` (${sent.length} kertaa)` : ""}.` : "Kohde on ollut uutiskirjeessä.") + clickText;
    } else {
      em.status = "ei";
      em.note = "Kohdetta ei ole vielä tarjottu sähköpostilistalle. Lisää se ehdokkaaksi alta.";
    }
    out.email = em;

    // --- Käsin merkittävät ---
    for (const ch of ["etuovi", "oikotie", "some"] as const) {
      const m = base(ch);
      m.note = ch === "some"
        ? "Merkitse käsin, kun kohteesta julkaistaan somepostaus."
        : "Merkitse käsin. Portaalien katselut ja klikit tuodaan myöhemmin.";
      out[ch] = m;
    }
    auto.set(p.id, out);
  }
  return { auto, leadsTotal };
}

/**
 * Yhdistää tallennetut kanavarivit ja automaattisen tilan. Lukitut kanavat saavat tilansa, päivänsä ja
 * katselut tai klikit datasta; käsin merkittävissä kanavissa käytetään tallennettua riviä sellaisenaan.
 * Jokaiselle kohteelle palautetaan rivi jokaisesta kanavasta, jolla on tila tai dataa.
 */
export function mergeChannels(propertyId: number, rows: ChannelRow[], auto: Partial<Record<Channel, ChannelAuto>> | undefined): ChannelRow[] {
  const by = new Map(rows.map((r) => [r.channel, r]));
  const out: ChannelRow[] = [];
  for (const ch of CHANNELS) {
    const r = by.get(ch);
    const a = auto?.[ch];
    if (a?.locked) {
      out.push({
        id: r?.id ?? 0, property_id: propertyId, channel: ch, status: a.status,
        start_date: a.start_date ?? r?.start_date ?? null,
        end_date: a.end_date ?? (ch === "website" || ch === "email" ? null : r?.end_date ?? null),
        budget_eur: r?.budget_eur ?? null, spend_eur: r?.spend_eur ?? null, impressions: r?.impressions ?? null,
        clicks: ch === "email" ? a.clicks : ch === "website" ? null : r?.clicks ?? null,
        leads: ch === "website" || ch === "email" ? a.leads : r?.leads ?? a.leads,
        url: r?.url ?? null, notes: r?.notes ?? null, data_source: "auto", external_ref: r?.external_ref ?? null,
        synced_at: r?.synced_at ?? null, updated_by: r?.updated_by ?? null, updated_at: r?.updated_at ?? "",
        auto_locked: true,
      });
    } else if (r) out.push(r);
  }
  return out;
}
