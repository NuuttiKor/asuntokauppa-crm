// Taloyhtiösivut (/taloyhtiot/<slug>/).
//
// Sivun piirtää sivuston taloyhtiölisäosa (asuntokauppa-taloyhtiot) täsmälleen kuten ennenkin.
// CRM tallentaa sivun tiedot samassa muodossa kuin lisäosan metakenttä _akt (AKT_Data::oletukset),
// ja lisäosa 4.51.0 vie ne sivustolle sellaisenaan, puhdistettuna lisäosan omalla puhdistuksella
// (AKT_Admin::puhdista). Kuvat ovat mediakirjaston liitteitä (liite-ID).

export type HousingStatus = "luonnos" | "ajastettu" | "julkaistu";
export const HOUSING_STATUS_LABELS: Record<HousingStatus, string> = {
  luonnos: "Luonnos",
  ajastettu: "Ajastettu",
  julkaistu: "Julkaistu",
};

export type AktRow = Record<string, string>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type AktData = Record<string, any>;

export type HousingImage = { url: string; thumb?: string; name?: string };

export type HousingPage = {
  id: number;
  title: string;
  slug: string | null;
  data: AktData;
  images: Record<string, HousingImage>;
  status: HousingStatus;
  publish_at: string | null;
  wp_post_id: number | null;
  wp_status: string | null;
  wp_url: string | null;
  wp_modified: string | null;
  dirty: number;
  pushed_at: string | null;
  created_at: string;
  updated_at: string;
};

// Osiot sivulla (järjestettävät ja piilotettavat), sama kuin AKT_Data::osiot().
export const SECTIONS: { id: string; label: string }[] = [
  { id: "myynti", label: "Myyvä teksti" },
  { id: "asunnot", label: "Asunnot" },
  { id: "tiedot", label: "Taloyhtiön tiedot" },
  { id: "kartta", label: "Kartta" },
  { id: "dokumentit", label: "Dokumentit" },
  { id: "vapaa", label: "Vapaa tekstiosio" },
  { id: "ilmoitus", label: "Yhteydenotto" },
];

export function defaultData(): AktData {
  return {
    perus: { virallinen_nimi: "", osoite: "", kaupunki: "", kaupunginosa: "", nimet: "" },
    hero: { tarra: "", otsikko: "", ingressi: "", kuvat: [], kuvalahde: "omat", luvut: 1, nappi1_teksti: "Katso asunnot", nappi2_teksti: "Pyydä yhteydenottoa" },
    myynti: { asettelu: "nostot", tarra: "", otsikko: "", ingressi: "", teksti: "", nostot: "", kuva: 0, video: "", nappi_teksti: "Katso myytävät asunnot" },
    asunnot: { tarra: "Asunnot", otsikko: "Taloyhtiön asunnot", ingressi: "", nakyma: "molemmat", oletus: "taulukko", suodatin: "kaikki", kohteet: [], lisatiedot: {}, paneelikuvat: {} },
    tiedot: { tarra: "Taloyhtiö", otsikko: "Taloyhtiön tiedot", ingressi: "", rivit: [], remontit: [], tulevat: [] },
    kartta: { tarra: "Sijainti", otsikko: "Sijainti kartalla", lat: "", lon: "" },
    dokumentit: { tarra: "Dokumentit", otsikko: "Taloyhtiön dokumentit", ingressi: "", rivit: [] },
    vapaa: { tarra: "", otsikko: "", teksti: "" },
    ilmoitus: {
      tarra: "Yhteydenotto", otsikko: "Kiinnostuitko taloyhtiön asunnoista?", ingressi: "", nappi_teksti: "Pyydä yhteydenottoa",
      modaali_otsikko: "Pyydä yhteydenottoa", modaali_teksti: "", lahetys_teksti: "Lähetä yhteydenottopyyntö",
      kiitos: "Kiitos! Otamme sinuun yhteyttä pian.",
      suostumus: "Lähettämällä lomakkeen hyväksyt, että AP-kodit Oy / Asuntokauppa.com ottaa sinuun yhteyttä ja voi lähettää sinulle markkinointiviestejä. Voit perua suostumuksen milloin tahansa.",
      henkilo_nimi: "Samu Nieminen", henkilo_rooli: "Myyntipäällikkö, LKV, LVV", henkilo_puhelin: "040 0360620", henkilo_sposti: "samu@ap-kodit.fi", henkilo_kuva: 0,
    },
    seo: { otsikko: "", kuvaus: "" },
    nakyvyys: { tila: "julkinen", diilit: 0, etusivu: 0 },
    osiot: SECTIONS.map((s) => ({ id: s.id, nakyy: s.id === "vapaa" ? 0 : 1 })),
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

/** Tallennettu data oletuksiin yhdistettynä (kuten AKT_Data::hae). */
export function mergeData(saved: unknown): AktData {
  const d = defaultData();
  if (!isObj(saved)) return d;
  for (const [g, vals] of Object.entries(saved)) {
    if (g === "osiot") continue;
    if (isObj(d[g]) && isObj(vals)) d[g] = { ...d[g], ...vals };
  }
  const known = new Set(SECTIONS.map((s) => s.id));
  const order = Array.isArray(saved.osiot)
    ? (saved.osiot as { id?: unknown; nakyy?: unknown }[])
        .filter((o) => isObj(o) && known.has(String(o.id)))
        .map((o) => ({ id: String(o.id), nakyy: o.nakyy ? 1 : 0 }))
    : [];
  if (order.length) {
    // Uudet osiot, joita tallennetussa järjestyksessä ei vielä ole, perään piilotettuina (kuten lisäosa).
    const seen = new Set(order.map((o) => o.id));
    for (const s of SECTIONS) if (!seen.has(s.id)) order.push({ id: s.id, nakyy: 0 });
    d.osiot = order;
  }
  return d;
}

// --- Lomakkeen kuvaus: samat välilehdet ja kentät kuin lisäosan omassa muokkaimessa ---

export type HField =
  | { k: string; t: "text" | "area" | "url"; label: string; hint?: string; ph?: string; rows?: number }
  | { k: string; t: "html"; label: string; hint?: string; ph?: string }
  | { k: string; t: "select"; label: string; hint?: string; options: [string, string, string?][] }
  | { k: string; t: "check"; label: string; hint?: string }
  | { k: string; t: "image"; label: string; hint?: string }
  | { k: string; t: "images"; label: string; hint?: string }
  | { k: string; t: "rows"; label: string; hint?: string; cols: [string, string, string?][]; upload?: boolean; add: string };

export type HTab = { id: string; label: string; intro?: string; fields: HField[] };

const head = (ingressi = true): HField[] => [
  { k: "tarra", t: "text", label: "Pieni yläotsikko" },
  { k: "otsikko", t: "text", label: "Otsikko" },
  ...(ingressi ? [{ k: "ingressi", t: "area", label: "Ingressi", rows: 2 } as HField] : []),
];

export const PLACEHOLDER_HINT = "Paikkamerkit {myynnissa}, {yhteensa}, {myyty}, {alkaen} ja {tuotto} vaihtuvat sivulla ajantasaisiksi luvuiksi.";

export const TABS: HTab[] = [
  {
    id: "perus", label: "Perustiedot",
    intro: "Sivun nimi näkyy heron otsikkona, osoitteessa ja etusivun napissa, esim. Vesangantie 2.",
    fields: [
      { k: "virallinen_nimi", t: "text", label: "Taloyhtiön virallinen nimi", ph: "As Oy …" },
      { k: "osoite", t: "text", label: "Katuosoite", hint: "Ilman porrasta ja asuntoa. Käytetään kartassa ja asuntoehdotuksissa.", ph: "Vesangantie 2" },
      { k: "kaupunginosa", t: "text", label: "Kaupunginosa" },
      { k: "kaupunki", t: "text", label: "Kaupunki" },
      { k: "nimet", t: "area", label: "Taloyhtiön muut nimet", hint: "Yksi nimi per rivi. Kohteet, joiden taloyhtiö on jokin näistä, ehdotetaan Asunnot-välilehdellä.", rows: 3 },
    ],
  },
  {
    id: "hero", label: "Hero",
    fields: [
      { k: "tarra", t: "text", label: "Pieni yläotsikko", hint: "Tyhjänä: virallinen nimi · kaupunki." },
      { k: "otsikko", t: "text", label: "Iso otsikko", hint: "Tyhjänä: sivun nimi." },
      { k: "ingressi", t: "area", label: "Ingressi", hint: PLACEHOLDER_HINT, rows: 2 },
      { k: "kuvat", t: "images", label: "Herokuvat", hint: "1 kuva = staattinen, 2–7 kuvaa = vaihtuva karuselli kuten etusivulla. Järjestä nuolilla." },
      {
        k: "kuvalahde", t: "select", label: "Karusellin kuvat", options: [
          ["omat", "Omat kuvat", "Yllä valitut kuvat."],
          ["asunnot", "Asuntojen kuvat", "Sivun asuntojen kuvat automaattisesti."],
          ["molemmat", "Molemmat", "Omat kuvat ensin, loput asuntojen kuvilla."],
        ],
      },
      { k: "luvut", t: "check", label: "Näytä nostoluvut herossa (myynnissä, hinta alkaen, vuokratuotto jopa)" },
      { k: "nappi1_teksti", t: "text", label: "Ensimmäinen nappi (vie asuntoihin)", hint: "Tyhjänä nappia ei näytetä." },
      { k: "nappi2_teksti", t: "text", label: "Toinen nappi (vie yhteydenottoon)", hint: "Tyhjänä nappia ei näytetä." },
    ],
  },
  {
    id: "myynti", label: "Myyvä teksti",
    fields: [
      {
        k: "asettelu", t: "select", label: "Asettelu", options: [
          ["nostot", "Otsikko ja nostoluvut", "Teksti vasemmalla, isot nostoluvut oikealla."],
          ["pari", "Teksti ja kuva", "Myyntiperusteet listana ja kuva vierekkäin."],
          ["keskitetty", "Keskitetty tarina", "Kapea, keskitetty tekstiosio."],
          ["vihrea", "Vihreä korostus", "Koko leveä vihreä alue valkoisella tekstillä."],
        ],
      },
      ...head(),
      { k: "teksti", t: "html", label: "Teksti", hint: "Tyhjä rivi aloittaa uuden kappaleen. " + PLACEHOLDER_HINT },
      { k: "nostot", t: "area", label: "Nostot / myyntiperusteet", hint: "Yksi per rivi.", rows: 4 },
      { k: "kuva", t: "image", label: "Kuva", hint: "Asettelussa Teksti ja kuva." },
      { k: "video", t: "url", label: "YouTube-video", ph: "https://www.youtube.com/watch?v=…" },
      { k: "nappi_teksti", t: "text", label: "Napin teksti" },
    ],
  },
  {
    id: "asunnot", label: "Asunnot",
    fields: [
      ...head(),
      { k: "kohteet", t: "text", label: "Asunnot" }, // piirretään omalla valitsimella
      { k: "nakyma", t: "select", label: "Näkymä", options: [["molemmat", "Taulukko ja kortit"], ["taulukko", "Vain taulukko"], ["kortit", "Vain kortit"]] },
      { k: "oletus", t: "select", label: "Oletusnäkymä", options: [["taulukko", "Taulukko"], ["kortit", "Kortit"]] },
      { k: "suodatin", t: "select", label: "Näytettävät", options: [["kaikki", "Kaikki (myös varatut ja myydyt)"], ["myynnissa", "Vain myynnissä olevat"]] },
    ],
  },
  {
    id: "tiedot", label: "Taloyhtiön tiedot",
    fields: [
      ...head(),
      { k: "rivit", t: "rows", label: "Tiedot", cols: [["nimi", "Tieto", "Rakennusvuosi"], ["arvo", "Arvo", "2015"]], add: "Lisää tieto" },
      { k: "remontit", t: "rows", label: "Tehdyt remontit", cols: [["vuosi", "Vuosi", "2020"], ["kuvaus", "Remontti", "Julkisivuremontti"]], add: "Lisää remontti" },
      { k: "tulevat", t: "rows", label: "Tulevat remontit (PTS)", cols: [["vuosi", "Vuosi", "2028"], ["kuvaus", "Remontti", "Vesikaton uusiminen"]], add: "Lisää tuleva remontti" },
    ],
  },
  {
    id: "kartta", label: "Kartta",
    intro: "Tyhjänä sijainti haetaan katuosoitteesta.",
    fields: [...head(false), { k: "lat", t: "text", label: "Leveysaste", ph: "62.2426" }, { k: "lon", t: "text", label: "Pituusaste", ph: "25.7473" }],
  },
  {
    id: "dokumentit", label: "Dokumentit",
    fields: [...head(), { k: "rivit", t: "rows", label: "Dokumentit", cols: [["nimi", "Nimi", "Isännöitsijäntodistus"], ["url", "Osoite", "https://…"]], upload: true, add: "Lisää dokumentti" }],
  },
  {
    id: "vapaa", label: "Vapaa tekstiosio",
    fields: [{ k: "tarra", t: "text", label: "Pieni yläotsikko" }, { k: "otsikko", t: "text", label: "Otsikko" }, { k: "teksti", t: "html", label: "Teksti", hint: "Tyhjä rivi aloittaa uuden kappaleen." }],
  },
  {
    id: "ilmoitus", label: "Yhteydenotto",
    fields: [
      ...head(),
      { k: "nappi_teksti", t: "text", label: "Napin teksti" },
      { k: "henkilo_nimi", t: "text", label: "Yhteyshenkilö" },
      { k: "henkilo_rooli", t: "text", label: "Rooli" },
      { k: "henkilo_puhelin", t: "text", label: "Puhelin" },
      { k: "henkilo_sposti", t: "text", label: "Sähköposti" },
      { k: "henkilo_kuva", t: "image", label: "Yhteyshenkilön kuva", hint: "Tyhjänä sivuston oletuskuva." },
      { k: "modaali_otsikko", t: "text", label: "Lomakkeen otsikko" },
      { k: "modaali_teksti", t: "area", label: "Teksti otsikon alla", rows: 2 },
      { k: "lahetys_teksti", t: "text", label: "Lähetysnapin teksti" },
      { k: "kiitos", t: "text", label: "Kiitosviesti lähetyksen jälkeen" },
      { k: "suostumus", t: "area", label: "Markkinointisuostumus", hint: "Tietosuojaselosteen linkki lisätään perään automaattisesti.", rows: 3 },
    ],
  },
  {
    id: "seo", label: "Hakukoneet",
    fields: [
      { k: "otsikko", t: "text", label: "Hakukoneotsikko", hint: "Tyhjänä: sivun nimi ja myynnissä olevien asuntojen määrä. Yoastin otsikko ohittaa tämän." },
      { k: "kuvaus", t: "area", label: "Hakukonekuvaus", hint: "Noin 150 merkkiä. Tyhjänä kuvaus kootaan automaattisesti.", rows: 3 },
    ],
  },
  {
    id: "nakyvyys", label: "Näkyvyys",
    fields: [
      {
        k: "tila", t: "select", label: "Kenelle sivu näkyy", options: [
          ["julkinen", "Julkinen", "Näkyy taloyhtiölistauksessa ja voi olla etusivun napin kohde."],
          ["linkki", "Vain linkillä", "Toimii suoralla linkillä. Sivun asunnot piilotetaan Myytävät asunnot -sivulta, etusivun nostoista ja kartalta."],
        ],
      },
      { k: "diilit", t: "check", label: "Näytä nosto Sijoittajadiilit-sivulla" },
      { k: "etusivu", t: "check", label: "Näytä nosto etusivulla (ei vain linkillä -sivuilla)" },
    ],
  },
];

/** Kaikki sivun käyttämät liite-ID:t, jotta niiden osoitteet voidaan hakea sivustolta. */
export function attachmentIds(d: AktData): number[] {
  const ids = new Set<number>();
  const add = (v: unknown) => { const n = Number(v); if (Number.isInteger(n) && n > 0) ids.add(n); };
  for (const v of (d.hero?.kuvat as unknown[]) ?? []) add(v);
  add(d.myynti?.kuva);
  add(d.ilmoitus?.henkilo_kuva);
  for (const list of Object.values((d.asunnot?.paneelikuvat as Record<string, unknown[]>) ?? {})) for (const v of list ?? []) add(v);
  return [...ids];
}

export const slugify = (s: string) =>
  s.toLowerCase().replace(/ä/g, "a").replace(/ö/g, "o").replace(/å/g, "a").normalize("NFD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 80);
