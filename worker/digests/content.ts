// Koosteiden sisältö: tiimin aamukooste ja myyjän viikkoraportti. Palauttaa valmiin HTML- ja tekstiversion.
// Myyjän raportissa EI ole ostajien henkilötietoja eikä tarjousten summia: vain katselut, yhteydenottojen
// ja näyttöjen määrät, tulevat näytöt, markkinointikanavat ja vastuuhenkilön oma viesti.
import { computeLeadScore, type ScoreEvent } from "../scoring";
import { LEAD_STAGE_LABELS, type LeadStage } from "../../shared/leads";
import { CHANNEL_LABELS, type Channel, type ChannelRow } from "../../shared/marketing";
import { autoChannels, mergeChannels } from "../marketingAuto";
import type { User } from "../../shared/constants";
import { ensureCallLists } from "../callLists";
import { bestCallsFor } from "../smart";
import { BEST_CALL_KIND_LABELS, type BestCallKind } from "../../shared/smart";

export const CRM_URL_DEFAULT = "https://asuntokauppa-crm.ap-kodit.workers.dev";

// ---------------------------------------------------------------------------
// Aika (Suomen aika)
// ---------------------------------------------------------------------------

const TZ = "Europe/Helsinki";
const DAY = 86_400_000;
const fmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
});
const WD: Record<string, number> = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

/** Hetki Suomen aikana: päivämäärä, viikonpäivä (1 = ma) ja tunti. */
export function helsinki(d: Date = new Date()) {
  const p = Object.fromEntries(fmt.formatToParts(d).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, weekday: WD[p.weekday] ?? 1, hour: Number(p.hour) % 24, minute: Number(p.minute) };
}

export const addDays = (date: string, n: number) => new Date(Date.parse(date + "T12:00:00Z") + n * DAY).toISOString().slice(0, 10);

/** Suomen päivämäärän alku UTC-aikana. */
export function utcStart(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const noon = new Date(Date.UTC(y, m - 1, d, 12));
  const offsetH = helsinki(noon).hour - 12;
  return new Date(Date.UTC(y, m - 1, d) - offsetH * 3600000).toISOString();
}

/** ISO-viikko muodossa 2026-W50. */
export function isoWeek(date: string): string {
  const d = new Date(date + "T12:00:00Z");
  const wd = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - wd + 3);
  const firstThu = new Date(Date.UTC(d.getUTCFullYear(), 0, 4));
  const week = 1 + Math.round(((d.getTime() - firstThu.getTime()) / DAY - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const WEEKDAYS = ["", "maanantai", "tiistai", "keskiviikko", "torstai", "perjantai", "lauantai", "sunnuntai"];
const fiDate = (date: string) => { const [, m, d] = date.split("-").map(Number); return `${d}.${m}.`; };
const fiDateY = (date: string) => { const [y, m, d] = date.split("-").map(Number); return `${d}.${m}.${y}`; };
const fiRange = (a: string, b: string) => `${fiDate(a)}–${fiDateY(b)}`;
const time = (t: string | null) => (t ? t.slice(0, 5).replace(":", ".") : "");
const fmtInt = (n: number) => new Intl.NumberFormat("fi-FI").format(Math.round(n));
const daysAgoIso = (n: number) => new Date(Date.now() - n * DAY).toISOString();

// ---------------------------------------------------------------------------
// HTML-pohja (sähköpostiohjelmia varten taulukot ja inline-tyylit)
// ---------------------------------------------------------------------------

export const esc = (s: unknown) =>
  String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const GREEN = "#06402b", MINT = "#E6F0EB", TEXT = "#1d2622", MUTED = "#5f6b66", LINE = "#e3e8e5";
const FONT = "Montserrat, -apple-system, 'Segoe UI', Roboto, Arial, sans-serif";

function layout(opts: { preheader: string; title: string; intro?: string; body: string; footer: string }): string {
  return `<!DOCTYPE html><html lang="fi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(opts.title)}</title></head>
<body style="margin:0;padding:0;background:#f4f6f5;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(opts.preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f5;"><tr><td align="center" style="padding:24px 12px;">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:12px;overflow:hidden;font-family:${FONT};color:${TEXT};">
<tr><td style="background:${GREEN};padding:18px 24px;color:#ffffff;font-size:15px;font-weight:700;letter-spacing:.02em;">Asuntokauppa.com</td></tr>
<tr><td style="padding:24px 24px 8px;">
<h1 style="margin:0 0 8px;font-size:21px;line-height:1.3;color:${GREEN};">${esc(opts.title)}</h1>
${opts.intro ? `<p style="margin:0 0 8px;font-size:14px;line-height:1.6;color:${MUTED};">${opts.intro}</p>` : ""}
</td></tr>
${opts.body}
<tr><td style="padding:20px 24px 24px;font-size:12px;line-height:1.6;color:${MUTED};border-top:1px solid ${LINE};">${opts.footer}</td></tr>
</table></td></tr></table></body></html>`;
}

function section(title: string, inner: string): string {
  return `<tr><td style="padding:14px 24px 4px;"><h2 style="margin:0 0 8px;font-size:13px;letter-spacing:.06em;text-transform:uppercase;color:${MUTED};">${esc(title)}</h2>${inner}</td></tr>`;
}

function rows(items: { main: string; sub?: string; href?: string; badge?: string; badgeColor?: string }[]): string {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${items.map((it) => `
<tr><td style="padding:9px 0;border-bottom:1px solid ${LINE};font-size:14px;line-height:1.45;">
${it.badge ? `<span style="display:inline-block;margin-right:6px;padding:1px 8px;border-radius:10px;font-size:11px;font-weight:700;background:${it.badgeColor ?? MINT};color:${GREEN};">${esc(it.badge)}</span>` : ""}
${it.href ? `<a href="${esc(it.href)}" style="color:${TEXT};font-weight:600;text-decoration:none;">${it.main}</a>` : `<span style="font-weight:600;">${it.main}</span>`}
${it.sub ? `<div style="color:${MUTED};font-size:13px;margin-top:2px;">${it.sub}</div>` : ""}
</td></tr>`).join("")}</table>`;
}

function stats(items: { label: string; value: string; note?: string }[]): string {
  const w = Math.floor(100 / items.length);
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>${items.map((s) => `
<td width="${w}%" valign="top" style="padding:4px;"><div style="background:${MINT};border-radius:10px;padding:12px 10px;text-align:center;">
<div style="font-size:24px;font-weight:700;color:${GREEN};line-height:1.1;">${esc(s.value)}</div>
<div style="font-size:12px;color:${TEXT};margin-top:4px;">${esc(s.label)}</div>
${s.note ? `<div style="font-size:11px;color:${MUTED};margin-top:2px;">${esc(s.note)}</div>` : ""}
</div></td>`).join("")}</tr></table>`;
}

const button = (href: string, label: string) =>
  `<tr><td style="padding:16px 24px 8px;"><a href="${esc(href)}" style="display:inline-block;background:${GREEN};color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:11px 20px;border-radius:8px;">${esc(label)}</a></td></tr>`;

/** Yksinkertainen tekstiversio HTML:stä (sähköpostiohjelmille, jotka eivät näytä HTML:ää). */
export function htmlToText(html: string): string {
  return html
    .replace(/<div style="display:none[^>]*>[\s\S]*?<\/div>/, "")
    .replace(/<(style|title|head)[\s\S]*?<\/\1>/gi, "")
    .replace(/<a [^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, label) => `${label} (${href.replace(/&amp;/g, "&")})`)
    .replace(/<\/(tr|h1|h2|p|div)>/gi, "\n")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&")
    .replace(/[ \t]+/g, " ")
    .split("\n").map((l) => l.trim()).filter(Boolean).join("\n");
}

export interface BuiltMail { subject: string; html: string; text: string; empty: boolean }

// ---------------------------------------------------------------------------
// Aamukooste
// ---------------------------------------------------------------------------

type Showing = { id: number; property_id: number; title: string; address: string | null; city: string | null; start_time: string | null; end_time: string | null; kind: string; attendees: number; host_name: string | null };
type IssueRow = { id: number; title: string; status: string; priority: number; due_date: string | null; property_title: string | null };
type LeadRow = { id: number; contact_id: number | null; property_id: number | null; stage: LeadStage; next_action: string | null; next_action_date: string | null; created_at: string; updated_at: string; contact_name: string | null; contact_phone: string | null; property_title: string | null; title: string | null };

async function contactEvents(db: D1Database, ids: number[]): Promise<Map<number, ScoreEvent[]>> {
  const map = new Map<number, ScoreEvent[]>();
  if (!ids.length) return map;
  const push = (r: ScoreEvent & { cid: number }) => { const l = map.get(r.cid) ?? []; l.push(r); map.set(r.cid, l); };
  const since = daysAgoIso(30);
  const [{ results: site }, { results: mail }] = await Promise.all([
    db.prepare(
      `SELECT v.contact_id AS cid, e.type, e.property_id, e.session_id, e.created_at,
              CASE WHEN e.type = 'interest_form' THEN json_extract(e.data, '$.form') END AS form
       FROM visitor_events e JOIN visitors v ON v.id = e.visitor_id
       WHERE v.contact_id IN (SELECT value FROM json_each(?)) AND e.created_at >= ?`,
    ).bind(JSON.stringify(ids), since).all<ScoreEvent & { cid: number }>(),
    db.prepare(
      `SELECT contact_id AS cid, CASE type WHEN 'open' THEN 'newsletter_open' ELSE 'newsletter_click' END AS type,
              property_id, NULL AS session_id, created_at
       FROM email_events WHERE contact_id IN (SELECT value FROM json_each(?)) AND created_at >= ?`,
    ).bind(JSON.stringify(ids), since).all<ScoreEvent & { cid: number }>().catch(() => ({ results: [] as (ScoreEvent & { cid: number })[] })),
  ]);
  site.forEach(push);
  mail.forEach(push);
  return map;
}

const leadName = (l: LeadRow) => esc(l.contact_name || l.title || `Liidi #${l.id}`);

export async function buildMorning(db: D1Database, user: User, crmUrl: string, now = new Date()): Promise<BuiltMail> {
  const h = helsinki(now);
  const today = h.date;
  const first = user.name.split(/\s+/)[0];
  const OPEN = "('uusi','yhteydessa','naytto','tarjous')";

  // Soittolistat: hinnanlaskut ja uudet kohteet huomataan ennen koostetta
  await ensureCallLists(db).catch((e) => console.error("Soittolistojen tarkistus epäonnistui", e));
  const { results: callLists } = await db.prepare(
    `SELECT cl.id, cl.reason, p.id AS property_id, p.title,
            (SELECT COUNT(*) FROM call_list_items ci WHERE ci.list_id = cl.id
               AND (ci.status = 'soitettava' OR (ci.status = 'soita_myohemmin' AND (ci.retry_date IS NULL OR ci.retry_date <= ?2)))) AS due
     FROM call_lists cl JOIN properties p ON p.id = cl.property_id
     WHERE cl.status = 'auki' AND (p.owner_id = ?1 OR p.owner_id IS NULL) ORDER BY cl.created_at DESC`,
  ).bind(user.id, today).all<{ id: number; reason: string; property_id: number; title: string; due: number }>();
  const callDue = callLists.filter((l) => l.due > 0);

  const [showings, issues, followups, openLeads, unassigned, calls] = await Promise.all([
    db.prepare(
      `SELECT s.id, s.property_id, p.title, p.address, p.city, s.start_time, s.end_time, s.kind, u.name AS host_name,
              (SELECT COUNT(*) FROM showing_attendees a WHERE a.showing_id = s.id) AS attendees
       FROM showings s JOIN properties p ON p.id = s.property_id LEFT JOIN users u ON u.id = s.host_id
       WHERE s.date = ?1 AND s.status <> 'peruttu' AND (s.host_id = ?2 OR p.owner_id = ?2)
       ORDER BY s.start_time IS NULL, s.start_time`,
    ).bind(today, user.id).all<Showing>(),
    db.prepare(
      `SELECT i.id, i.title, i.status, i.priority, i.due_date, p.title AS property_title
       FROM issues i LEFT JOIN properties p ON p.id = i.property_id
       WHERE i.assignee_id = ? AND i.status NOT IN ('done','canceled','backlog')
         AND (i.due_date <= ? OR i.status = 'in_progress' OR i.priority IN (1,2))
       ORDER BY i.due_date IS NULL, i.due_date, CASE i.priority WHEN 0 THEN 9 ELSE i.priority END, i.id
       LIMIT 30`,
    ).bind(user.id, addDays(today, 1)).all<IssueRow>(),
    db.prepare(
      `SELECT l.*, ct.name AS contact_name, ct.phone AS contact_phone, p.title AS property_title
       FROM leads l LEFT JOIN contacts ct ON ct.id = l.contact_id LEFT JOIN properties p ON p.id = l.property_id
       WHERE l.owner_id = ? AND l.stage IN ${OPEN}
         AND NOT EXISTS (SELECT 1 FROM call_list_items ci JOIN call_lists cl ON cl.id = ci.list_id
           WHERE cl.status = 'auki' AND cl.property_id = l.property_id AND ci.contact_id = l.contact_id AND ci.status IN ('soitettava','soita_myohemmin'))
         AND ((l.next_action_date IS NOT NULL AND l.next_action_date <= ?)
              OR (l.stage = 'uusi' AND l.created_at < ? AND l.updated_at < ?))
       ORDER BY COALESCE(l.next_action_date, substr(l.created_at, 1, 10))
       LIMIT 30`,
    ).bind(user.id, today, daysAgoIso(2), daysAgoIso(2)).all<LeadRow>(),
    db.prepare(
      `SELECT l.*, ct.name AS contact_name, ct.phone AS contact_phone, p.title AS property_title
       FROM leads l LEFT JOIN contacts ct ON ct.id = l.contact_id LEFT JOIN properties p ON p.id = l.property_id
       WHERE l.owner_id = ? AND l.stage IN ${OPEN} AND l.contact_id IS NOT NULL
       ORDER BY l.updated_at DESC LIMIT 200`,
    ).bind(user.id).all<LeadRow>(),
    db.prepare(`SELECT COUNT(*) AS n FROM leads WHERE owner_id IS NULL AND stage IN ${OPEN}`).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM calls WHERE status = 'uusi'").first<{ n: number }>(),
  ]);

  // Lämpimät liidit: lasketaan sama lämpöpisteytys kuin CRM:ssä
  const ev = await contactEvents(db, [...new Set(openLeads.results.map((l) => l.contact_id!).filter(Boolean))]);
  const warm = openLeads.results
    .map((l) => ({ l, s: computeLeadScore(ev.get(l.contact_id!) ?? [], { propertyId: l.property_id, now }) }))
    .filter((x) => x.s.warmth === "kuuma" || x.s.warmth === "lampea")
    .sort((a, b) => b.s.score - a.s.score)
    .slice(0, 6);

  const overdue = issues.results.filter((i) => i.due_date && i.due_date < today);
  const parts: string[] = [];
  const textBits: string[] = [];

  if (showings.results.length) {
    parts.push(section("Päivän näytöt", rows(showings.results.map((s) => ({
      main: `${time(s.start_time) || "Aika avoin"}${s.end_time ? `–${time(s.end_time)}` : ""} · ${esc(s.address || s.title)}${s.city ? `, ${esc(s.city)}` : ""}`,
      sub: [s.kind === "yleisesittely" ? "Yleisesittely" : s.kind === "virtuaali" ? "Virtuaaliesittely" : "Yksityisnäyttö",
        s.attendees ? `${s.attendees} ilmoittautunut` : "", s.host_name ? `pitää ${esc(s.host_name)}` : "ei pitäjää merkitty"].filter(Boolean).join(" · "),
      href: `${crmUrl}/kohteet/${s.property_id}`,
    })))));
    textBits.push(`${showings.results.length} näyttö${showings.results.length === 1 ? "" : "ä"}`);
  }

  // Päivän parhaat soitot (worker/smart.ts): sama lista kuin Tänään-sivun kärjessä
  const best = await bestCallsFor(db, user, 5).catch((e) => { console.error("Parhaiden soittojen haku epäonnistui", e); return []; });
  if (best.length) {
    const BADGE: Partial<Record<BestCallKind, string>> = { heranyt: "#fdf1e3", ostovalmis: "#efe6fa", aiempi_ostaja: "#f3e6fa", tarjous: "#fde2d6" };
    parts.push(section("Päivän parhaat soitot", rows(best.map((x) => ({
      badge: BEST_CALL_KIND_LABELS[x.kind],
      badgeColor: BADGE[x.kind] ?? MINT,
      main: `${esc(x.contact.name || x.contact.email || x.contact.phone || "Nimetön")}${x.contact.phone ? ` · ${esc(x.contact.phone)}` : ""}`,
      sub: [esc(x.why), x.offer ? esc(x.offer) : ""].filter(Boolean).join("<br>"),
      href: `${crmUrl}/henkilot/${x.contact.id}`,
    }))) + `<p style="margin:8px 0 0;font-size:13px;"><a href="${crmUrl}/tanaan/soitot" style="color:${GREEN};">Kaikki soittoehdotukset</a></p>`));
    textBits.push(`${best.length} parasta soittoa`);
  }

  if (callDue.length) {
    const REASON: Record<string, string> = { hinnanlasku: "Hinta laski", tuleva: "Tulossa myyntiin", uusi_myynnissa: "Uusi kohde myynnissä", kasin: "Soittolista" };
    const n = callDue.reduce((s, l) => s + l.due, 0);
    parts.push(section("Soittolista", rows(callDue.slice(0, 6).map((l) => ({
      badge: REASON[l.reason] ?? "Soittolista",
      badgeColor: l.reason === "hinnanlasku" ? "#fde2d6" : MINT,
      main: esc(l.title),
      sub: `${l.due} soitettavaa, tärkeimmät ensin`,
      href: `${crmUrl}/tanaan/soittolistat`,
    })))));
    textBits.push(`${n} soitettavaa`);
  }

  if (warm.length) {
    parts.push(section("Lämpimät liidit", rows(warm.map(({ l, s }) => ({
      badge: s.warmth === "kuuma" ? "Kuuma" : "Lämmin",
      badgeColor: s.warmth === "kuuma" ? "#fde2d6" : MINT,
      main: `${leadName(l)}${l.property_title ? ` · ${esc(l.property_title)}` : ""}`,
      sub: [esc(s.reasons[0] ?? ""), l.contact_phone ? esc(l.contact_phone) : "", LEAD_STAGE_LABELS[l.stage]].filter(Boolean).join(" · "),
      href: `${crmUrl}/liidit/${l.id}`,
    })))));
    textBits.push(`${warm.length} lämmin${warm.length === 1 ? " liidi" : "tä liidiä"}`);
  }

  if (followups.results.length) {
    parts.push(section("Yhteydenotot tänään", rows(followups.results.slice(0, 10).map((l) => {
      const late = l.next_action_date && l.next_action_date < today;
      const sub = l.next_action_date
        ? `${esc(l.next_action || "Sovittu yhteydenotto")} · ${late ? `myöhässä, sovittu ${fiDate(l.next_action_date)}` : "tänään"}`
        : `Uusi liidi, ei yhteydenottoa ${Math.max(2, Math.floor((now.getTime() - Date.parse(l.created_at)) / DAY))} päivään`;
      return { main: `${leadName(l)}${l.property_title ? ` · ${esc(l.property_title)}` : ""}`, sub, href: `${crmUrl}/liidit/${l.id}`, badge: late || !l.next_action_date ? "Myöhässä" : undefined, badgeColor: "#fbeedd" };
    })) + (followups.results.length > 10 ? `<p style="margin:8px 0 0;font-size:13px;color:${MUTED};">ja ${followups.results.length - 10} muuta</p>` : "")));
    textBits.push(`${followups.results.length} yhteydenottoa`);
  }

  if (issues.results.length) {
    parts.push(section("Omat tehtävät", rows(issues.results.slice(0, 10).map((i) => ({
      main: esc(i.title),
      sub: [i.due_date ? (i.due_date < today ? `Myöhässä, eräpäivä ${fiDate(i.due_date)}` : i.due_date === today ? "Erääntyy tänään" : `Erääntyy ${fiDate(i.due_date)}`) : i.status === "in_progress" ? "Työn alla" : "",
        i.property_title ? esc(i.property_title) : ""].filter(Boolean).join(" · "),
      href: `${crmUrl}/tehtavat/${i.id}`,
      badge: i.priority === 1 ? "Kiireellinen" : i.due_date && i.due_date < today ? "Myöhässä" : undefined,
      badgeColor: "#fbeedd",
    }))) + (issues.results.length > 10 ? `<p style="margin:8px 0 0;font-size:13px;color:${MUTED};">ja ${issues.results.length - 10} muuta</p>` : "")));
    textBits.push(`${issues.results.length} tehtävää${overdue.length ? ` (${overdue.length} myöhässä)` : ""}`);
  }

  const teamBits: string[] = [];
  if ((unassigned?.n ?? 0) > 0) teamBits.push(`<a href="${crmUrl}/asiakkaat/putki" style="color:${GREEN};">${unassigned!.n} avointa liidiä ilman vastuuhenkilöä</a>`);
  if ((calls?.n ?? 0) > 0) teamBits.push(`<a href="${crmUrl}/asiakkaat/puhelut" style="color:${GREEN};">${calls!.n} käsittelemätöntä soittoa</a>`);
  if (teamBits.length) parts.push(section("Koko tiimi", `<p style="margin:0;font-size:14px;line-height:1.7;">${teamBits.join("<br>")}</p>`));

  const empty = parts.length === 0;
  const summary = textBits.length ? `Tänään: ${textBits.join(", ")}.` : "Ei kiireellisiä asioita tälle päivälle.";
  const html = layout({
    preheader: summary,
    title: `Huomenta ${first}!`,
    intro: `${WEEKDAYS[h.weekday][0].toUpperCase()}${WEEKDAYS[h.weekday].slice(1)} ${fiDateY(today)}. ${esc(summary)}`,
    body: (empty ? section("Tänään", `<p style="margin:0;font-size:14px;">Ei näyttöjä, myöhässä olevia tehtäviä eikä lämpimiä liidejä. Hyvää päivää!</p>`) : parts.join("")) + button(crmUrl, "Avaa CRM"),
    footer: `Tämä on Asuntokauppa.com CRM:n aamukooste sinulle (${esc(user.email)}). Voit lopettaa tilauksen CRM:ssä: Asetukset → Koosteet.`,
  });
  return { subject: `Aamukooste ${fiDate(today)}: ${textBits.length ? textBits.join(", ") : "ei kiireellistä"}`, html, text: htmlToText(html), empty };
}

// ---------------------------------------------------------------------------
// Myyjän viikkoraportti
// ---------------------------------------------------------------------------

type PropRow = { id: number; title: string; address: string | null; city: string | null; status: string; site_url: string | null; image_url: string | null; price: number | null; sale_price: number | null; created_at: string; owner_id: number | null; owner_name: string | null; owner_email: string | null };

export async function buildSeller(db: D1Database, propertyId: number, message: string | null, now = new Date()): Promise<BuiltMail & { owner: { name: string | null; email: string | null } }> {
  const p = await db.prepare(
    `SELECT p.*, u.name AS owner_name, u.email AS owner_email FROM properties p LEFT JOIN users u ON u.id = p.owner_id WHERE p.id = ?`,
  ).bind(propertyId).first<PropRow>();
  if (!p) throw new Error("Kohdetta ei löytynyt");
  const today = helsinki(now).date;
  const end = addDays(today, -1);           // raporttijakso: edelliset 7 täyttä päivää
  const start = addDays(end, -6);
  const prevStart = addDays(start, -7);
  const fromIso = utcStart(start), toIso = utcStart(today);

  const [views, viewsPrev, viewsAll, leads, leadsAll, calls, callsAll, held, heldAll, upcoming, channels, interest] = await Promise.all([
    db.prepare("SELECT COALESCE(SUM(views),0) AS n FROM property_views WHERE property_id = ? AND day BETWEEN ? AND ?").bind(p.id, start, end).first<{ n: number }>(),
    db.prepare("SELECT COALESCE(SUM(views),0) AS n FROM property_views WHERE property_id = ? AND day BETWEEN ? AND ?").bind(p.id, prevStart, addDays(start, -1)).first<{ n: number }>(),
    db.prepare("SELECT COALESCE(SUM(views),0) AS n FROM property_views WHERE property_id = ?").bind(p.id).first<{ n: number }>(),
    // Yhteydenotoiksi lasketaan vain ostajan oma yhteydenotto, ei kiinnostuksen merkkejä (hakuvahti, suosikki…) eikä myyjän tarjoamia.
    db.prepare("SELECT COUNT(*) AS n FROM leads WHERE property_id = ? AND intent = 'yhteydenotto' AND created_at >= ? AND created_at < ?").bind(p.id, fromIso, toIso).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM leads WHERE property_id = ? AND intent = 'yhteydenotto'").bind(p.id).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM calls WHERE property_id = ? AND lead_id IS NULL AND created_at >= ? AND created_at < ?").bind(p.id, fromIso, toIso).first<{ n: number }>(),
    db.prepare("SELECT COUNT(*) AS n FROM calls WHERE property_id = ? AND lead_id IS NULL").bind(p.id).first<{ n: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(visitor_count, (SELECT COUNT(*) FROM showing_attendees a WHERE a.showing_id = s.id))),0) AS visitors
       FROM showings s WHERE property_id = ? AND status <> 'peruttu' AND date BETWEEN ? AND ?`,
    ).bind(p.id, start, end).first<{ n: number; visitors: number }>(),
    db.prepare(
      `SELECT COUNT(*) AS n, COALESCE(SUM(COALESCE(visitor_count, (SELECT COUNT(*) FROM showing_attendees a WHERE a.showing_id = s.id))),0) AS visitors
       FROM showings s WHERE property_id = ? AND status <> 'peruttu' AND date <= ?`,
    ).bind(p.id, end).first<{ n: number; visitors: number }>(),
    db.prepare("SELECT date, start_time, end_time, kind FROM showings WHERE property_id = ? AND status = 'suunniteltu' AND date >= ? AND date <= ? ORDER BY date, start_time")
      .bind(p.id, today, addDays(today, 21)).all<{ date: string; start_time: string | null; end_time: string | null; kind: string }>(),
    // Käynnissä olevat kanavat samoin kuin kohteen sivulla: verkkosivu, sähköposti ja mainostilit päätellään datasta.
    Promise.all([
      db.prepare("SELECT * FROM marketing_channels WHERE property_id = ?").bind(p.id).all<ChannelRow>(),
      autoChannels(db, [p.id]),
    ]).then(([rows, a]) => ({ results: mergeChannels(p.id, rows.results, a.auto.get(p.id)).filter((r) => r.status === "kaynnissa") })),
    db.prepare("SELECT COUNT(*) AS n FROM leads WHERE property_id = ? AND intent = 'kiinnostus'").bind(p.id).first<{ n: number }>(),
  ]);

  const v = views?.n ?? 0, vp = viewsPrev?.n ?? 0;
  const trend = vp > 0 ? Math.round(((v - vp) / vp) * 100) : null;
  const contacts = (leads?.n ?? 0) + (calls?.n ?? 0);
  const contactsAll = (leadsAll?.n ?? 0) + (callsAll?.n ?? 0);
  const name = p.address || p.title;

  const parts: string[] = [];
  if (message?.trim()) {
    parts.push(`<tr><td style="padding:6px 24px 4px;"><div style="border-left:3px solid ${GREEN};background:#f7faf8;padding:12px 14px;font-size:14px;line-height:1.6;white-space:pre-line;">${esc(message.trim())}${p.owner_name ? `<div style="margin-top:8px;color:${MUTED};font-size:13px;">${esc(p.owner_name)}</div>` : ""}</div></td></tr>`);
  }
  parts.push(section(`Viikko ${fiRange(start, end)}`, stats([
    { label: "Kohdesivun katselua", value: fmtInt(v), note: trend == null ? undefined : `${trend >= 0 ? "+" : ""}${trend} % edellisestä viikosta` },
    { label: "Yhteydenottoa", value: fmtInt(contacts) },
    { label: "Näyttökävijää", value: fmtInt(held?.visitors ?? 0), note: held?.n ? `${held.n} näyttö${held.n === 1 ? "" : "ä"}` : undefined },
  ])));
  parts.push(section("Koko myyntiaika", rows([
    { main: `${fmtInt(viewsAll?.n ?? 0)} ${(viewsAll?.n ?? 0) === 1 ? "katselu" : "katselua"} kohdesivulla` },
    { main: `${fmtInt(contactsAll)} ${contactsAll === 1 ? "yhteydenotto" : "yhteydenottoa"}` },
    ...((interest?.n ?? 0) > 0 ? [{ main: interest!.n === 1 ? "1 muu kiinnostuksen merkki" : `${fmtInt(interest!.n)} muuta kiinnostuksen merkkiä`, sub: "esim. tallennettu suosikiksi tai sopii ostajan hakuvahtiin" }] : []),
    { main: `${fmtInt(heldAll?.n ?? 0)} ${(heldAll?.n ?? 0) === 1 ? "näyttö" : "näyttöä"}, ${fmtInt(heldAll?.visitors ?? 0)} ${(heldAll?.visitors ?? 0) === 1 ? "kävijä" : "kävijää"}` },
  ])));
  if (upcoming.results.length) {
    parts.push(section("Tulevat näytöt", rows(upcoming.results.map((s) => {
      const wd = WEEKDAYS[helsinki(new Date(s.date + "T12:00:00Z")).weekday];
      return { main: `${wd[0].toUpperCase()}${wd.slice(1)} ${fiDate(s.date)}${s.start_time ? ` klo ${time(s.start_time)}${s.end_time ? `–${time(s.end_time)}` : ""}` : ""}`, sub: s.kind === "yleisesittely" ? "Yleisesittely" : s.kind === "virtuaali" ? "Virtuaaliesittely" : "Yksityisnäyttö" };
    }))));
  }
  if (channels.results.length) {
    const names = channels.results.map((c) => CHANNEL_LABELS[c.channel as Channel] ?? c.channel);
    parts.push(section("Markkinointi käynnissä", `<p style="margin:0;font-size:14px;line-height:1.6;">${esc(names.join(", "))}</p>`));
  }
  if (p.site_url) parts.push(button(p.site_url, "Katso kohdesivu"));

  const contactLine = p.owner_name
    ? `Kysyttävää? Vastaa tähän viestiin tai ota yhteyttä: ${esc(p.owner_name)}${p.owner_email ? `, <a href="mailto:${esc(p.owner_email)}" style="color:${GREEN};">${esc(p.owner_email)}</a>` : ""}.`
    : "Kysyttävää? Vastaa tähän viestiin.";
  const html = layout({
    preheader: `${fmtInt(v)} katselua, ${fmtInt(contacts)} yhteydenottoa viikolla ${fiRange(start, end)}`,
    title: `Myyntiraportti: ${name}`,
    intro: `Viikkokatsaus kohteesi ${esc(name)}${p.city ? `, ${esc(p.city)}` : ""} markkinoinnista.`,
    body: parts.join(""),
    footer: `${contactLine}<br>Luvut ovat Asuntokauppa.comin kohdesivulta ja myyntijärjestelmästä. Ostajien henkilötietoja ei raportoida.`,
  });
  return {
    subject: `Kohteesi ${name}: viikkoraportti ${fiRange(start, end)}`,
    html, text: htmlToText(html), empty: false,
    owner: { name: p.owner_name, email: p.owner_email },
  };
}

