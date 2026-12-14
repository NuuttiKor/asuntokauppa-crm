// Fiksut ehdotukset myyjälle (worker/smart.ts, src/views/smart/). Puhtaat funktiot: ei tietokantaa eikä
// kelloa (päivä annetaan parametrina), joten ne voi testata suoraan (scripts/test-smart.mts).
//
// 1. Heräsi taas: tuttu ihminen (ostanut, ollut liidinä tai kanssamme tekemisissä) palaa sivustolle tai
//    klikkaa uutiskirjeestä pitkän hiljaisen jakson jälkeen.
// 2. Ostorytmi ja salkku: mitä sijoittaja on ostanut meiltä ja milloin hän todennäköisesti ostaa taas.
// 3. Päivän parhaat soitot: kaikki signaalit yhdeksi lyhyeksi listaksi, jokaisella syy ja mitä tarjota.
// 4. Kohteen terveystarkastus: miksi kohde ei myy ja mitä seuraavaksi.

const DAY = 86_400_000;
const dayDiff = (a: string, b: string) => Math.round((Date.parse(b.slice(0, 10)) - Date.parse(a.slice(0, 10))) / DAY);
const median = (xs: number[]): number | null => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const monthsText = (days: number) => {
  const m = Math.round(days / 30.44);
  if (m < 1) return `${Math.max(1, Math.round(days / 7))} vk`;
  if (m < 12) return `${m} kk`;
  const y = Math.floor(m / 12), r = m % 12;
  return r ? `${y} v ${r} kk` : `${y} v`;
};
export const fmtEurShort = (n: number) => (n >= 1_000_000 ? `${(n / 1_000_000).toFixed(1).replace(".", ",")} M€` : `${Math.round(n / 1000)} t€`);

// ---------------------------------------------------------------------------
// 1. Heräsi taas
// ---------------------------------------------------------------------------

/** Ihmisen oma aktiivisuus: sivustokäynti tai uutiskirjeen linkin klikkaus (pelkkä avaus ei riitä). */
export interface ActivityPoint { t: string; kind: "site" | "mail_click"; property_id: number | null }

export const AWAKE_RECENT_DAYS = 3;   // paluu on tapahtunut viimeisen 3 päivän aikana
export const AWAKE_QUIET_DAYS = 21;   // sitä ennen hiljaista vähintään 3 viikkoa

export interface Awakening {
  returned_at: string;         // ensimmäinen paluun tapahtuma
  last_at: string;             // viimeisin tapahtuma
  quiet_days: number;          // kuinka pitkä tauko oli
  quiet_basis: "kaynti" | "suhde"; // tauko edellisestä käynnistä vai viimeisestä yhteydestä (kauppa, liidi, soitto)
  property_ids: number[];      // mitä katsoi (tuorein ensin, enintään 5)
  views: number;               // kohdekatseluja paluun jälkeen
  mail_clicks: number;
}

/**
 * Onko ihminen palannut pitkän tauon jälkeen? Tauko lasketaan edellisestä omasta käynnistä, tai jos
 * käyntejä ei ole (seuranta on alkanut vasta), viimeisimmästä suhteesta meihin: kauppa, liidi tai
 * tiimin yhteydenotto. Tuntematon ihminen ilman mitään aiempaa ei ole "herännyt" (hän on uusi kävijä).
 */
export function detectAwakening(
  events: ActivityPoint[], lastRelation: string | null, now: Date,
  recentDays = AWAKE_RECENT_DAYS, quietDays = AWAKE_QUIET_DAYS,
): Awakening | null {
  const nowMs = now.getTime();
  const evs = events
    .map((e) => ({ ...e, ms: Math.min(nowMs, Date.parse(e.t)) }))
    .filter((e) => Number.isFinite(e.ms))
    .sort((a, b) => a.ms - b.ms);
  const since = nowMs - recentDays * DAY;
  const recent = evs.filter((e) => e.ms >= since);
  if (!recent.length) return null;
  const first = recent[0];
  const before = evs.filter((e) => e.ms < first.ms);
  // Tuoreen käyntijakson alku: peräkkäiset käynnit alle quietDays välein kuuluvat samaan jaksoon
  let start = first.ms;
  for (let i = before.length - 1; i >= 0; i--) {
    if (start - before[i].ms >= quietDays * DAY) break;
    start = before[i].ms;
  }
  if (start < since) return null; // ollut aktiivinen koko ajan, ei paluu
  const prevVisit = before.filter((e) => e.ms < start).pop()?.ms ?? null;
  const rel = lastRelation ? Date.parse(lastRelation) : NaN;
  const relMs = Number.isFinite(rel) && rel < start ? rel : null;
  const prev = prevVisit != null && (relMs == null || prevVisit >= relMs) ? prevVisit : relMs;
  if (prev == null) return null;
  const quiet = Math.floor((start - prev) / DAY);
  if (quiet < quietDays) return null;
  const fromStart = evs.filter((e) => e.ms >= start);
  const ids: number[] = [];
  for (const e of [...fromStart].reverse()) if (e.property_id != null && !ids.includes(e.property_id)) ids.push(e.property_id);
  return {
    returned_at: new Date(start).toISOString(),
    last_at: new Date(fromStart[fromStart.length - 1].ms).toISOString(),
    quiet_days: quiet,
    quiet_basis: prev === prevVisit ? "kaynti" : "suhde",
    property_ids: ids.slice(0, 5),
    views: fromStart.filter((e) => e.kind === "site" && e.property_id != null).length,
    mail_clicks: fromStart.filter((e) => e.kind === "mail_click").length,
  };
}

/** "Kävi eilen sivustolla ensimmäistä kertaa 7 viikkoon ja katsoi 3 kohdetta" */
export function awakeningText(a: Awakening, nowIso: string): string {
  const ago = dayDiff(a.last_at, nowIso);
  const when = ago <= 0 ? "tänään" : ago === 1 ? "eilen" : `${ago} pv sitten`;
  const gap = a.quiet_basis === "kaynti" ? `ensimmäistä kertaa ${monthsText(a.quiet_days)} tauon jälkeen` : `${monthsText(a.quiet_days)} hiljaisuuden jälkeen`;
  const what = a.views
    ? `katsoi ${a.property_ids.length > 1 ? `${a.property_ids.length} kohdetta` : "kohdetta"}${a.views > a.property_ids.length ? ` (${a.views} katselua)` : ""}`
    : a.mail_clicks ? "klikkasi uutiskirjeen linkkiä" : "kävi sivustolla";
  return `Palasi ${when} ${gap} ja ${what}`;
}

// ---------------------------------------------------------------------------
// 2. Ostorytmi ja salkku
// ---------------------------------------------------------------------------

export interface PortfolioPurchase {
  deal_id: number;
  property_id: number | null;
  date: string | null;
  summary: string;
  area: string | null;
  price: number | null;
  tags: string[];
  status: string;           // sovittu | toteutunut
}

export type RhythmLevel = "nyt" | "pian" | "ei_viela" | "oma_kaytto" | "tuntematon";
export const RHYTHM_LABELS: Record<RhythmLevel, string> = {
  nyt: "Todennäköisesti ostovalmis", pian: "Ostovalmis pian", ei_viela: "Osti äskettäin", oma_kaytto: "Osti omaan käyttöön", tuntematon: "Rytmi ei tiedossa",
};

export interface Rhythm {
  level: RhythmLevel;
  text: string;                       // valmis lause myyjälle
  occasions: number;                  // ostokerrat (samana kuukautena ostetut = yksi kerta)
  interval_days: number | null;       // tyypillinen väli ostokertojen välillä
  days_since_last: number | null;
  next_on: string | null;             // arvioitu seuraava osto
}

export interface Portfolio {
  contact_id: number;
  purchases: PortfolioPurchase[];     // uusin ensin
  count: number;
  total_eur: number | null;           // vain hinnalliset
  areas: string[];                    // useimmin ostetut ensin
  first_date: string | null;
  last_date: string | null;
  investor: boolean;                  // ostanut ≥2 tai sijoitusasunnoksi / yritykselle
  rhythm: Rhythm;
}

const OWN_USE = "Omaan käyttöön";
const INVESTOR_TAGS = ["Sijoitusasunnoksi", "Yritykselle"];
export const SINGLE_BUY_CYCLE_DAYS = 365;   // kerran ostanut sijoittaja: toinen osto usein vuoden sisällä
const SAME_OCCASION_DAYS = 45;              // samaan aikaan ostetut asunnot = yksi ostokerta
const SILENT_AFTER_DAYS = 5 * 365;

const addDaysIso = (iso: string, n: number) => new Date(Date.parse(iso.slice(0, 10)) + n * DAY).toISOString().slice(0, 10);

/** Milloin sijoittaja todennäköisesti ostaa seuraavaksi, ostohistorian perusteella. */
export function buyingRhythm(purchases: Pick<PortfolioPurchase, "date" | "tags">[], todayIso: string): Rhythm {
  const dated = purchases.map((p) => p.date).filter((d): d is string => !!d).sort();
  const ownUseOnly = purchases.length > 0 && purchases.every((p) => p.tags.includes(OWN_USE) && !p.tags.some((t) => INVESTOR_TAGS.includes(t)));
  // Ostokerrat: lähekkäin ostetut asunnot yhdeksi kerraksi
  const occ: string[] = [];
  for (const d of dated) if (!occ.length || dayDiff(occ[occ.length - 1], d) > SAME_OCCASION_DAYS) occ.push(d);
  const base = { occasions: occ.length || (purchases.length ? 1 : 0), interval_days: null, days_since_last: null, next_on: null };
  if (!dated.length) {
    return { ...base, level: "tuntematon", text: purchases.length ? "Ostopäivä puuttuu, joten seuraavaa ostoa ei voi arvioida. Lisää kauppapäivä kaupalle." : "Ei ostoja meiltä." };
  }
  const last = dated[dated.length - 1];
  const since = Math.max(0, dayDiff(last, todayIso));
  if (ownUseOnly) {
    return { ...base, days_since_last: since, level: "oma_kaytto", text: `Osti omaan käyttöön ${monthsText(since)} sitten. Voi silti kiinnostua sijoitusasunnosta.` };
  }
  if (since > SILENT_AFTER_DAYS) {
    return { ...base, days_since_last: since, level: "tuntematon", text: `Edellinen osto ${monthsText(since)} sitten. Kysy, onko tilanne muuttunut.` };
  }
  if (occ.length >= 2) {
    const gaps = occ.slice(1).map((d, i) => dayDiff(occ[i], d));
    const interval = Math.max(60, Math.round(median(gaps)!));
    const next = addDaysIso(occ[occ.length - 1], interval);
    const ratio = since / interval;
    const lead = `Ostaa noin ${monthsText(interval)} välein (${occ.length} ostokertaa), edellisestä ${monthsText(since)}.`;
    const r = { ...base, interval_days: interval, days_since_last: since, next_on: next };
    if (ratio >= 0.8) return { ...r, level: "nyt", text: ratio > 2.5 ? `${lead} Tauko on tavallista pidempi: hyvä hetki soittaa.` : `${lead} Todennäköisesti valmis ostamaan taas.` };
    if (ratio >= 0.6) return { ...r, level: "pian", text: `${lead} Seuraava osto arviolta ${monthsText(interval - since)} päästä.` };
    return { ...r, level: "ei_viela", text: `${lead} Seuraava osto arviolta ${monthsText(interval - since)} päästä.` };
  }
  const next = addDaysIso(occ[0], SINGLE_BUY_CYCLE_DAYS);
  const r = { ...base, interval_days: null, days_since_last: since, next_on: next };
  const many = purchases.length > 1 ? `${purchases.length} asuntoa kerralla` : "kerran";
  if (since >= 0.75 * SINGLE_BUY_CYCLE_DAYS) return { ...r, level: "nyt", text: `Osti meiltä ${many} ${monthsText(since)} sitten. Moni sijoittaja ostaa seuraavan 1–2 vuoden sisällä: hyvä hetki kysyä.` };
  if (since >= 0.5 * SINGLE_BUY_CYCLE_DAYS) return { ...r, level: "pian", text: `Osti meiltä ${many} ${monthsText(since)} sitten. Seuraava osto on usein ajankohtainen vuoden kohdalla.` };
  return { ...r, level: "ei_viela", text: `Osti meiltä ${many} ${monthsText(since)} sitten.` };
}

/** Salkku ostoista: määrä, summa, alueet ja ostorytmi. */
export function buildPortfolio(contactId: number, purchases: PortfolioPurchase[], todayIso: string): Portfolio {
  const list = [...purchases].sort((a, b) => (b.date ?? "").localeCompare(a.date ?? ""));
  const priced = list.filter((p) => p.price != null && p.price > 0);
  const areaCount = new Map<string, number>();
  for (const p of list) if (p.area) areaCount.set(p.area, (areaCount.get(p.area) ?? 0) + 1);
  const dated = list.map((p) => p.date).filter((d): d is string => !!d).sort();
  return {
    contact_id: contactId,
    purchases: list,
    count: list.length,
    total_eur: priced.length ? priced.reduce((s, p) => s + p.price!, 0) : null,
    areas: [...areaCount.entries()].sort((a, b) => b[1] - a[1]).map(([a]) => a),
    first_date: dated[0] ?? null,
    last_date: dated[dated.length - 1] ?? null,
    investor: list.length >= 2 || list.some((p) => p.tags.some((t) => INVESTOR_TAGS.includes(t))),
    rhythm: buyingRhythm(list, todayIso),
  };
}

// ---------------------------------------------------------------------------
// 3. Päivän parhaat soitot
// ---------------------------------------------------------------------------

export const BEST_CALL_KINDS = ["heranyt", "ostovalmis", "aiempi_ostaja", "hakutoive", "soittolista", "tarjous", "lampea"] as const;
export type BestCallKind = (typeof BEST_CALL_KINDS)[number];
export const BEST_CALL_KIND_LABELS: Record<BestCallKind, string> = {
  heranyt: "Heräsi taas",
  ostovalmis: "Ostovalmis",
  aiempi_ostaja: "Aiempi ostaja",
  hakutoive: "Sopii hakutoiveisiin",
  soittolista: "Soittolista",
  tarjous: "Avoin tarjous",
  lampea: "Lämmin",
};

export interface CallSignal {
  kind: BestCallKind;
  weight: number;               // 0–100
  why: string;                  // miksi nyt
  offer?: string | null;        // mitä tarjota tai puhua
  property_id?: number | null;
  property_title?: string | null;
  call_item_id?: number | null; // soittolistan rivi: kirjaus soittolistan kautta
  suggestion_id?: number | null;
}

export interface BestCallContact {
  id: number; name: string | null; email: string | null; phone: string | null; owner_id: number | null; marketing_ok: number;
}

export interface BestCall {
  contact: BestCallContact;
  score: number;
  kind: BestCallKind;           // vahvin syy
  kinds: BestCallKind[];
  why: string;
  offer: string | null;
  more: string[];               // muut syyt (enintään 2)
  property_id: number | null;
  property_title: string | null;
  call_item_id: number | null;
  suggestion_id: number | null;
}

/**
 * Yksi rivi ihmistä kohden: vahvin syy otsikoksi, muut lisäävät tärkeyttä vähän. Sama ihminen voi olla
 * monella listalla (esim. aiempi ostaja + heräsi taas), ja silloin hän nousee kärkeen.
 */
export function rankBestCalls(cands: { contact: BestCallContact; signals: CallSignal[] }[], limit: number): BestCall[] {
  const byContact = new Map<number, { contact: BestCallContact; signals: CallSignal[] }>();
  for (const c of cands) {
    const cur = byContact.get(c.contact.id);
    if (cur) cur.signals.push(...c.signals);
    else byContact.set(c.contact.id, { contact: c.contact, signals: [...c.signals] });
  }
  const out: BestCall[] = [];
  for (const { contact, signals } of byContact.values()) {
    if (!signals.length) continue;
    const sorted = [...signals].sort((a, b) => b.weight - a.weight);
    const top = sorted[0];
    // Lisäsyyt: eri tyyppiset syyt painavat, saman tyypin toistot eivät
    const seen = new Set<BestCallKind>([top.kind]);
    let bonus = 0;
    for (const s of sorted.slice(1)) {
      if (seen.has(s.kind)) continue;
      seen.add(s.kind);
      bonus += s.weight * 0.2;
    }
    const withProp = sorted.find((s) => s.property_id != null);
    const offerSig = sorted.find((s) => s.offer);
    const propId = (top.property_id ?? withProp?.property_id) ?? null;
    const more: string[] = [];
    for (const s of sorted.slice(1)) if (s.why !== top.why && !more.includes(s.why) && more.length < 2) more.push(s.why);
    out.push({
      contact,
      score: Math.min(100, Math.round(top.weight + Math.min(20, bonus))),
      kind: top.kind,
      kinds: [...seen],
      why: top.why,
      offer: offerSig?.offer ?? null,
      more,
      property_id: propId,
      property_title: (top.property_id != null ? top.property_title : withProp?.property_title) ?? null,
      call_item_id: sorted.find((s) => s.call_item_id && s.property_id === propId)?.call_item_id ?? null,
      suggestion_id: sorted.find((s) => s.suggestion_id && s.property_id === propId)?.suggestion_id ?? null,
    });
  }
  return out.sort((a, b) => b.score - a.score || a.contact.id - b.contact.id).slice(0, limit);
}

// ---------------------------------------------------------------------------
// 4. Kohteen terveystarkastus
// ---------------------------------------------------------------------------

export interface HealthMetrics {
  status: string;
  days_on_market: number | null;
  target_days: number;
  alert_days: number;
  weeks_measured: number;           // monelta viikolta katselut on laskettu
  views: number;                    // katselut mittausjaksolla
  views_per_week: number | null;
  favorites: number;
  contacts: number;                 // yhteydenotot (liidit, joiden tyyppi on yhteydenotto)
  interest: number;                 // kiinnostuksen merkit (lataukset, hakuvahdit ym.)
  uncontacted: number;              // uudet yhteydenotot, joihin ei ole vastattu 2 päivään
  showings_held: number;
  attendees: number;
  attendees_hot: number;            // kuuma tai kiinnostunut
  price_complaints: number;         // näyttökävijät, joiden mielestä hinta on korkea
  offers: number;
  best_offer: number | null;
  price: number | null;
  ad_spend: number;
  has_image: boolean;
  has_sales_text: boolean;
  on_site: boolean;
  open_suggestions: number;         // aiemmat ostajat ja hakutoiveisiin sopivat, joille ei ole vielä tarjottu
}

export interface HealthBenchmark {
  basis: "myydyt" | "myynnissa" | "yleinen";
  n: number;
  views_per_week: number | null;
  contacts_per_100: number | null;
  ad_spend: number | null;
  days_to_sale: number | null;
}

export const HEALTH_FALLBACK: HealthBenchmark = { basis: "yleinen", n: 0, views_per_week: 20, contacts_per_100: 2, ad_spend: null, days_to_sale: null };

export type HealthLevel = "hyva" | "huomio" | "ongelma" | "info";
export type HealthTab = "" | "ostajat" | "markkinointi" | "myyntisivu" | "talous";

export interface HealthFinding {
  key: string;
  level: HealthLevel;
  title: string;
  text: string;
  action?: { label: string; tab: HealthTab } | null;
}

export interface HealthReport {
  verdict: "kunnossa" | "seuraa" | "toimia" | "alku";
  headline: string;
  findings: HealthFinding[];
  metrics: HealthMetrics;
  benchmark: HealthBenchmark;
  funnel: { label: string; value: string; note?: string; level?: HealthLevel }[];
}

export const HEALTH_VERDICT_LABELS: Record<HealthReport["verdict"], string> = {
  kunnossa: "Kunnossa", seuraa: "Seuraa", toimia: "Vaatii toimia", alku: "Alkuvaihe",
};

const pct = (n: number) => `${Math.round(n)} %`;
const num1 = (n: number) => (Math.round(n * 10) / 10).toLocaleString("fi-FI");

/** Kohteen myyntisuppilo verrattuna muihin: missä kohdassa ostajat putoavat pois ja mitä tehdä. */
export function diagnoseHealth(m: HealthMetrics, b: HealthBenchmark): HealthReport {
  const f: HealthFinding[] = [];
  const add = (x: HealthFinding) => f.push(x);
  const early = m.days_on_market != null && m.days_on_market < 14;
  const conv = m.views > 0 ? (m.contacts / m.views) * 100 : null;
  const bView = b.views_per_week ?? HEALTH_FALLBACK.views_per_week!;
  const bConv = b.contacts_per_100 ?? HEALTH_FALLBACK.contacts_per_100!;
  const cmpLabel = b.basis === "myydyt" ? "myydyillä kohteilla keskimäärin" : b.basis === "myynnissa" ? "muilla myynnissä olevilla keskimäärin" : "tavoite vähintään";

  if (!m.on_site) {
    add({ key: "nakyvyys", level: "ongelma", title: "Kohde ei näy sivustolla",
      text: "Kohdetta ei ole julkaistu asuntokauppa.comissa, joten katseluja ja yhteydenottoja ei voi kertyä.",
      action: { label: "Avaa myyntisivu", tab: "myyntisivu" } });
  }
  if (m.uncontacted > 0) {
    add({ key: "vastaamatta", level: "ongelma", title: `${m.uncontacted} yhteydenotto${m.uncontacted === 1 ? "" : "a"} odottaa vastausta`,
      text: "Yhteyttä ottanut ostaja on kohteen arvokkain. Soita ennen kuin hän katsoo muualta.",
      action: { label: "Näytä ostajat", tab: "ostajat" } });
  }

  // Tavoittavuus
  let lowReach = false;
  if (m.views_per_week != null && m.weeks_measured >= 1) {
    const r = m.views_per_week / bView;
    const viewTxt = `${num1(m.views_per_week)} katselua viikossa, ${cmpLabel} ${num1(bView)}`;
    if (r < 0.5) {
      lowReach = true;
      const lowAds = b.ad_spend != null ? m.ad_spend < 0.5 * b.ad_spend : m.ad_spend === 0;
      add({ key: "tavoittavuus", level: early ? "huomio" : "ongelma", title: "Kohde ei tavoita ostajia",
        text: `${viewTxt}. ${lowAds ? `Mainontaan on käytetty ${Math.round(m.ad_spend)} €${b.ad_spend ? `, vertailukohteisiin keskimäärin ${Math.round(b.ad_spend)} €` : ""}.` : "Mainontaa on, mutta se ei tuo kävijöitä: tarkista kohdistus, kuva ja otsikko."}`,
        action: { label: lowAds ? "Lisää mainontaa" : "Tarkista mainonta", tab: "markkinointi" } });
    } else if (r < 0.8) {
      add({ key: "tavoittavuus", level: "huomio", title: "Katseluja hieman vähemmän kuin muilla", text: `${viewTxt}.`,
        action: { label: "Markkinointi", tab: "markkinointi" } });
    } else {
      add({ key: "tavoittavuus", level: "hyva", title: "Katseluja kertyy hyvin", text: `${viewTxt}.` });
    }
  }

  // Kiinnostuksesta yhteydenotoksi
  if (conv != null && m.views >= 30 && !lowReach) {
    const lacking = [!m.has_image && "kansikuva", !m.has_sales_text && "myyntisivun esittelyteksti"].filter(Boolean) as string[];
    const convTxt = `${num1(conv)} yhteydenottoa 100 katselua kohden, ${cmpLabel} ${num1(bConv)}`;
    if (conv < 0.5 * bConv) {
      add({ key: "konversio", level: early ? "huomio" : "ongelma", title: "Katsojat eivät ota yhteyttä",
        text: `${convTxt}. Katsojat eivät innostu: yleisin syy on hinta, sitten kuvat ja esittely.${lacking.length ? ` Puuttuu: ${lacking.join(" ja ")}.` : ""}${m.favorites ? ` ${m.favorites} on kuitenkin tallentanut kohteen suosikiksi.` : ""}`,
        action: lacking.length ? { label: "Täydennä myyntisivu", tab: "myyntisivu" } : { label: "Tarkista hinta", tab: "talous" } });
    } else if (conv >= bConv) {
      add({ key: "konversio", level: "hyva", title: "Katsojat ottavat yhteyttä", text: `${convTxt}.` });
    }
  } else if (missing(m).length && !early) {
    add({ key: "sisalto", level: "huomio", title: `Myyntisivulta puuttuu ${missing(m).join(" ja ")}`,
      text: "Kuvaton tai tekstitön kohde jää huomaamatta listauksissa ja mainoksissa.", action: { label: "Täydennä myyntisivu", tab: "myyntisivu" } });
  }

  // Yhteydenotosta näyttöön ja tarjoukseen
  if (m.contacts >= 3 && m.showings_held === 0) {
    add({ key: "naytot", level: "huomio", title: `Yhteydenottoja ${m.contacts}, mutta näyttöä ei ole pidetty`,
      text: "Sovi yleisesittely tai yksityisnäyttöjä yhteyttä ottaneille.", action: { label: "Näytä ostajat", tab: "ostajat" } });
  }
  const priceFeedback = m.price_complaints >= 2 && m.attendees > 0 && m.price_complaints / m.attendees >= 0.3;
  if (priceFeedback) {
    add({ key: "hintapalaute", level: m.offers === 0 ? "ongelma" : "huomio", title: `${m.price_complaints}/${m.attendees} näyttökävijää piti hintaa korkeana`,
      text: `${m.offers === 0 ? "Näytöissä on käyty, mutta tarjouksia ei tule ja palaute koskee hintaa." : "Näyttöjen palaute koskee hintaa."} Jos hintaa lasketaan, CRM tekee soittolistan kiinnostuneista automaattisesti.`,
      action: { label: "Kannattavuus ja hinta", tab: "talous" } });
  }
  if (m.attendees >= 3 && m.offers === 0) {
    if (!priceFeedback) {
      add({ key: "tarjoukset", level: "huomio", title: `Näytöissä ${m.attendees} kävijää, ei tarjouksia`,
        text: `${m.attendees_hot ? `${m.attendees_hot} oli kiinnostunut: soita heille ja kysy, mikä estää tarjouksen.` : "Kysy kävijöiltä, mikä estää tarjouksen."}`,
        action: { label: "Näytä ostajat", tab: "ostajat" } });
    }
  }
  if (m.best_offer != null && m.price) {
    const gap = ((m.price - m.best_offer) / m.price) * 100;
    if (gap > 3) {
      add({ key: "tarjousero", level: gap > 8 ? "ongelma" : "huomio", title: `Paras tarjous ${pct(gap)} alle pyynnön`,
        text: `Paras tarjous ${m.best_offer.toLocaleString("fi-FI")} €, pyyntö ${m.price.toLocaleString("fi-FI")} € (${m.offers} tarjous${m.offers === 1 ? "" : "ta"}). Jos hintaa lasketaan, tarjoajat ovat soittolistan kärjessä.`,
        action: { label: "Kannattavuus ja hinta", tab: "talous" } });
    }
  }
  if (m.open_suggestions > 0) {
    add({ key: "ehdotukset", level: "huomio", title: `${m.open_suggestions} sopivaa ostajaa ilman tarjousta`,
      text: "Aiemmin vastaavia ostaneita tai hakutoiveisiin sopivia, joille kohdetta ei ole vielä tarjottu.",
      action: { label: "Tarjoa ostajille", tab: "ostajat" } });
  }
  if (m.days_on_market != null && m.days_on_market >= m.target_days) {
    add({ key: "aika", level: m.days_on_market >= m.alert_days ? "ongelma" : "huomio", title: `Myynnissä ${m.days_on_market} pv`,
      text: `Tavoite on ${m.target_days} pv${b.days_to_sale ? `, ja vertailukohteet ovat myyneet keskimäärin ${Math.round(b.days_to_sale)} päivässä` : ""}.`,
      action: { label: "Pitokulut ja kate", tab: "talous" } });
  }
  if (early) {
    add({ key: "alku", level: "info", title: `Myynnissä vasta ${m.days_on_market} pv`, text: "Arvio tarkentuu parin viikon kuluttua, kun katseluja ja yhteydenottoja on kertynyt." });
  }

  const order: Record<HealthLevel, number> = { ongelma: 0, huomio: 1, info: 2, hyva: 3 };
  f.sort((a, b2) => order[a.level] - order[b2.level]);
  const problems = f.filter((x) => x.level === "ongelma");
  const notes = f.filter((x) => x.level === "huomio");
  const verdict: HealthReport["verdict"] = problems.length ? (early && !problems.some((p) => p.key === "nakyvyys" || p.key === "vastaamatta") ? "seuraa" : "toimia")
    : notes.length ? "seuraa" : early ? "alku" : "kunnossa";
  const headline = problems[0]?.title ?? notes[0]?.title ?? (early ? "Liian aikaista arvioida" : "Kohde etenee normaalisti");

  const funnel: HealthReport["funnel"] = [
    { label: "Katseluja / vk", value: m.views_per_week != null ? num1(m.views_per_week) : "–", note: `${b.basis === "yleinen" ? "tavoite" : "vertailu"} ${num1(bView)}`,
      level: m.views_per_week == null ? undefined : m.views_per_week < 0.5 * bView ? "ongelma" : m.views_per_week < 0.8 * bView ? "huomio" : "hyva" },
    { label: "Suosikit", value: String(m.favorites) },
    { label: "Yhteydenotot", value: String(m.contacts), note: conv != null && m.views >= 30 ? `${num1(conv)} / 100 katselua` : undefined,
      level: conv == null || m.views < 30 ? undefined : conv < 0.5 * bConv ? "ongelma" : conv >= bConv ? "hyva" : "huomio" },
    { label: "Näyttökävijät", value: String(m.attendees), note: m.showings_held ? `${m.showings_held} näyttö${m.showings_held === 1 ? "" : "ä"}` : "ei näyttöjä" },
    { label: "Tarjoukset", value: String(m.offers), note: m.best_offer != null && m.price ? `paras −${pct(((m.price - m.best_offer) / m.price) * 100)}` : undefined },
  ];
  return { verdict, headline, findings: f, metrics: m, benchmark: b, funnel };
}

function missing(m: HealthMetrics): string[] {
  return [!m.has_image && "kansikuva", !m.has_sales_text && "esittelyteksti"].filter(Boolean) as string[];
}

/** Vertailuluvut: mediaani riveistä, joilla on dataa. */
export function benchmarkFrom(rows: { views_per_week: number | null; contacts_per_100: number | null; ad_spend: number; days_to_sale: number | null }[], basis: HealthBenchmark["basis"]): HealthBenchmark {
  const v = rows.map((r) => r.views_per_week).filter((x): x is number => x != null && x > 0);
  const c = rows.map((r) => r.contacts_per_100).filter((x): x is number => x != null);
  const a = rows.map((r) => r.ad_spend).filter((x) => x > 0);
  const d = rows.map((r) => r.days_to_sale).filter((x): x is number => x != null && x >= 0);
  return { basis, n: rows.length, views_per_week: median(v), contacts_per_100: median(c), ad_spend: median(a), days_to_sale: median(d) };
}

/** Näyttökävijän hintapalaute: "kallis", "hinta korkea", "liian kallis" ym. */
export const isPriceComplaint = (s: string | null | undefined) =>
  !!s && /(kallis|kallii|ylihin|hinta(?:\s+on)?\s+(?:liian\s+)?(?:korkea|iso)|liian\s+korkea|hintava|budjet)/i.test(s);
