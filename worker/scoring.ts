// Liidin lämpöpisteytys. Puhdas funktio: ei tietokantaa, ei kelloa (nyt annetaan parametrina),
// joten sitä voi testata suoraan (scripts/test-scoring.mts).
//
// Syötteenä henkilön kaikkien kävijätunnisteiden tapahtumat. Vanhemmat kuin 30 päivää ohitetaan,
// ja jokaisen tapahtuman paino puoliintuu viikossa (aikavaimennus).

import { formLabel, type LeadScore, type Warmth } from "../shared/leads";

export interface ScoreEvent {
  type: string;                 // pageview, property_view, phone_click, email_click, form_submit, interest_form
  property_id: number | null;
  form?: string | null;         // interest_form: sivuston lomake (esim. lataus_vuokrasopimuspohja)
  session_id: string | null;
  created_at: string;           // ISO-aika
}

export interface ScoreOptions {
  propertyId?: number | null;   // liidin oma kohde: sen katselut painavat enemmän
  now?: Date;
}

const DAY = 86_400_000;
const WINDOW_DAYS = 30;
const HALF_LIFE_DAYS = 7;

export const WARMTH_THRESHOLDS = { kuuma: 70, lampea: 40, viilea: 15 } as const;

export function warmthFor(score: number): Warmth {
  if (score >= WARMTH_THRESHOLDS.kuuma) return "kuuma";
  if (score >= WARMTH_THRESHOLDS.lampea) return "lampea";
  if (score >= WARMTH_THRESHOLDS.viilea) return "viilea";
  return "kylma";
}

const kertaa = (n: number) => (n === 1 ? "kerran" : `${n} kertaa`);

export function computeLeadScore(events: ScoreEvent[], opts: ScoreOptions = {}): LeadScore {
  const now = (opts.now ?? new Date()).getTime();
  const since = now - WINDOW_DAYS * DAY;

  // Vain 30 päivän ikkunaan osuvat tapahtumat; tulevaisuuden aikaleimat kohdellaan "nyt"-hetkenä.
  const inWindow = events
    .map((e) => ({ ...e, t: Math.min(now, Date.parse(e.created_at)) }))
    .filter((e) => Number.isFinite(e.t) && e.t >= since);
  // Uutiskirjeen avaukset ja klikit (newsletter_open, newsletter_click) pisteytetään erikseen sivustokäynneistä.
  const mail = inWindow.filter((e) => e.type.startsWith("newsletter_"));
  const evs = inWindow.filter((e) => !e.type.startsWith("newsletter_"));

  if (!evs.length && !mail.length) {
    return { score: 0, warmth: "kylma", reasons: ["Ei sivustokäyntejä viimeisen 30 päivän aikana"] };
  }

  const decay = (t: number) => Math.pow(0.5, (now - t) / DAY / HALF_LIFE_DAYS);
  const parts: { pts: number; reason: string }[] = [];
  const add = (pts: number, reason: string) => { if (pts >= 0.5) parts.push({ pts, reason }); };

  // Uutiskirjeet: avaus kertoo vähän, linkin klikkaus enemmän, oman kohteen linkki eniten.
  const opens = mail.filter((e) => e.type === "newsletter_open");
  if (opens.length) add(Math.min(8, 2 * opens.reduce((s, e) => s + decay(e.t), 0)), `Avannut uutiskirjeen ${kertaa(opens.length)}`);
  const mclicks = mail.filter((e) => e.type === "newsletter_click").sort((a, b) => b.t - a.t);
  if (mclicks.length) {
    add(Math.min(15, mclicks.reduce((s, e, i) => s + (i === 0 ? 8 : 3) * decay(e.t), 0)), `Klikannut uutiskirjeen linkkiä ${kertaa(mclicks.length)}`);
    const own = opts.propertyId != null ? mclicks.find((e) => e.property_id === opts.propertyId) : undefined;
    if (own) add(6 * decay(own.t), "Klikannut tämän kohteen linkkiä uutiskirjeessä");
  }
  let recency = 0;
  let ageDays = 0;
  if (evs.length) {
    // 1. Kohdekatselut yleensä
    const views = evs.filter((e) => e.type === "property_view");
    add(Math.min(25, 3 * views.reduce((s, e) => s + decay(e.t), 0)),
      `Katsonut kohteita ${kertaa(views.length)}`);

    // 2. Palaaminen saman kohteen pariin (toistokatselut)
    const byProp = new Map<number, number[]>();
    for (const v of views) {
      if (v.property_id == null) continue;
      const list = byProp.get(v.property_id) ?? [];
      list.push(v.t);
      byProp.set(v.property_id, list);
    }
    let repeat = 0;
    let maxSame = 0;
    for (const ts of byProp.values()) {
      if (ts.length < 2) continue;
      ts.sort((a, b) => a - b);
      maxSame = Math.max(maxSame, ts.length);
      repeat += ts.slice(1).reduce((s, t) => s + decay(t), 0); // ensimmäinen katselu ei ole toisto
    }
    add(Math.min(15, 4 * repeat), `Palannut saman kohteen pariin (${maxSame} katselua samasta kohteesta)`);

    // 3. Liidin oman kohteen katselut
    if (opts.propertyId != null) {
      const own = (byProp.get(opts.propertyId) ?? []).slice().sort((a, b) => a - b);
      if (own.length) {
        const pts = 6 * decay(own[own.length - 1]) + 3 * own.slice(1).reduce((s, t) => s + decay(t), 0);
        add(Math.min(15, pts), `Katsonut tämän liidin kohdetta ${kertaa(own.length)}`);
      }
    }

    // 4. Eri käyntipäivät (palaava kävijä)
    const days = new Set(evs.map((e) => new Date(e.t).toISOString().slice(0, 10))).size;
    if (days >= 2) add(Math.min(12, 3 * (days - 1)), `Käynyt sivustolla ${days} eri päivänä`);

    // 5. Käynnit viimeisen viikon aikana
    const weekAgo = now - 7 * DAY;
    const sessions = new Set(evs.filter((e) => e.t >= weekAgo).map((e) => e.session_id ?? `d${new Date(e.t).toISOString().slice(0, 10)}`)).size;
    if (sessions >= 2) add(Math.min(10, 3 * (sessions - 1)), `${sessions} käyntiä viimeisen viikon aikana`);

    // 6–8. Yhteydenottoaikeet: puhelin, sähköposti, yhteydenottolomake (ensimmäinen painaa eniten)
    const intent = (type: string, first: number, more: number, cap: number, label: (n: number) => string) => {
      const list = evs.filter((e) => e.type === type).sort((a, b) => b.t - a.t);
      if (!list.length) return;
      const pts = list.reduce((s, e, i) => s + (i === 0 ? first : more) * decay(e.t), 0);
      add(Math.min(cap, pts), label(list.length));
    };
    intent("phone_click", 15, 5, 20, (n) => `Klikannut puhelinnumeroa ${kertaa(n)}`);
    intent("email_click", 8, 4, 12, (n) => `Klikannut sähköpostiosoitetta ${kertaa(n)}`);
    intent("form_submit", 20, 5, 25, (n) => (n === 1 ? "Jättänyt yhteydenottopyynnön" : `Jättänyt ${n} yhteydenottopyyntöä`));

    // 8b. Kiinnostuksen merkit (asiakirjan lataus, laskuri, uutiskirjeen tilaus ym.): eivät ole yhteydenottoja,
    // joten ne painavat vähemmän. Perusteluna se, mitä henkilö teki, esim. "Latasi vuokrasopimuspohjan".
    const interest = evs.filter((e) => e.type === "interest_form").sort((a, b) => b.t - a.t);
    if (interest.length) {
      const byForm = new Map<string, typeof interest>();
      for (const e of interest) {
        const k = e.form ?? "";
        byForm.set(k, [...(byForm.get(k) ?? []), e]);
      }
      let left = 12; // kaikki kiinnostuksen merkit yhteensä enintään 12 pistettä
      for (const [form, list] of byForm) {
        const pts = Math.min(left, 6 * decay(list[0].t) + 2 * list.slice(1).reduce((s, e) => s + decay(e.t), 0));
        left -= pts;
        const label = formLabel(form) ?? "Kiinnostuksen merkki sivustolla";
        add(pts, list.length > 1 ? `${label} (${list.length} kertaa)` : label);
      }
    }

    // 9. Viimeisimmän käynnin tuoreus
    const last = Math.max(...evs.map((e) => e.t));
    ageDays = (now - last) / DAY;
    recency = ageDays < 1 ? 15 : ageDays < 3 ? 10 : ageDays < 7 ? 6 : ageDays < 14 ? 3 : 0;
    const ago = ageDays < 1 ? "viimeisen vuorokauden aikana" : `${Math.floor(ageDays)} pv sitten`;
    add(recency, `Viimeksi sivustolla ${ago}`);
  }

  const score = Math.max(0, Math.min(100, Math.round(parts.reduce((s, p) => s + p.pts, 0))));
  const reasons = parts.sort((a, b) => b.pts - a.pts).map((p) => p.reason);
  if (!evs.length) reasons.push("Ei sivustokäyntejä viimeisen 30 päivän aikana");
  else if (recency === 0) reasons.push(`Viimeksi sivustolla ${Math.floor(ageDays)} pv sitten`);
  return { score, warmth: warmthFor(score), reasons };
}
