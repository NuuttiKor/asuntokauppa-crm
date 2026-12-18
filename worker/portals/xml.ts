// Portaalien siirtoaineistot (täysaineisto) CRM:n kohteista. Puhtaita funktioita, joten ne voi testata
// ilman tietokantaa (scripts/test-portal-feeds.ts validoi tulokset portaalien skeemoja vasten).
//
//   Etuovi:    realty2-XML, <transferData><transferGroup type="all" name="…"><item …><property name="…">
//   Oikotie:   <Apartments><Apartment type="KT">…, myynti (OM) ja vuokra (VU) samassa aineistossa
//   Vuokraovi: <canonical><rental>…, elementtien järjestys on XSD:n mukainen (sequence)

import {
  houseKind, parseFloor, plotKind, roomCount,
  type HouseKind, type PortalData, type PortalPropertyBase, type PortalSettings,
} from "../../shared/portals";
import type { RentalListing } from "../../shared/rentals";

export interface FeedImage { url: string; name: string | null; floorPlan: boolean }
export interface FeedItem {
  p: PortalPropertyBase & { title: string };
  data: PortalData;
  images: FeedImage[];
  rental?: RentalListing | null;
}

// --- apurit -------------------------------------------------------------------

export function xmlEscape(s: string): string {
  return s
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}
const htmlEscape = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
/** Teksti Oikotien html-kenttään: vain <br/> rivinvaihtoina (sallitut tagit p, b, strong, br). */
const toOikotieHtml = (s: string) => s.replace(/\r\n?/g, "\n").split("\n").map(htmlEscape).join("<br/>");
/** Rivinvaihdot yhtenäisiksi, ei HTML:ää (Etuovi ja Vuokraovi näyttävät HTML:n sellaisenaan). */
const plain = (s: string) => s.replace(/\r\n?/g, "\n").replace(/<[^>]+>/g, "").trim();
const num = (n: number | null | undefined, decimals = 2) =>
  n == null || !Number.isFinite(n) ? "" : (Math.round(n * 10 ** decimals) / 10 ** decimals).toFixed(decimals).replace(/\.?0+$/, "");
/** YYYY-MM-DD -> dd.mm.yyyy */
const fiDate = (d: string | null | undefined) => {
  const m = String(d ?? "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  return m ? `${m[3]}.${m[2]}.${m[1]}` : "";
};
const isoDay = (d: string | null | undefined) => (String(d ?? "").match(/^\d{4}-\d{2}-\d{2}/)?.[0] ?? "");
const s = (v: unknown) => (v == null ? "" : String(v).trim());
const yes = (v: unknown) => v === "kylla";
const no = (v: unknown) => v === "ei";
export const custCode = (id: number) => `crm-${id}`;

/** Velaton hinta, myyntihinta ja velkaosuus. Puuttuva lasketaan kahdesta muusta. */
export function prices(p: PortalPropertyBase) {
  const debtFree = p.price ?? (p.sale_price != null ? p.sale_price + (p.company_loan ?? 0) : null);
  const sale = p.sale_price ?? (debtFree != null ? debtFree - (p.company_loan ?? 0) : null);
  const debt = debtFree != null && sale != null ? Math.max(0, debtFree - sale) : null;
  return { debtFree, sale, debt };
}

/** Yhtiövastike = hoitovastike + rahoitusvastike. */
const totalCharge = (p: PortalPropertyBase) =>
  p.maintenance_fee == null && p.financing_fee == null ? null : (p.maintenance_fee ?? 0) + (p.financing_fee ?? 0);

/** Portaalin otsikko: oma otsikko tai "Kaksio, Kortepohja". */
export function headline(p: PortalPropertyBase, data: PortalData): string {
  if (s(data.otsikko)) return s(data.otsikko);
  const rooms = roomCount(p.room_count, p.rooms);
  const word = rooms === 1 ? "Yksiö" : rooms === 2 ? "Kaksio" : rooms === 3 ? "Kolmio" : rooms ? `${rooms} huonetta` : "Asunto";
  return [word, p.district || p.city].filter(Boolean).join(", ");
}

/** Talon kerrosten määrä: oma kenttä tai Kerros-kentän "3/4". */
const floorsInBuilding = (p: PortalPropertyBase, data: PortalData) =>
  (typeof data.kerroksia === "number" ? data.kerroksia : null) ?? parseFloor(p.floor).count;

const CONDITION_FI: Record<string, string> = { hyva: "Hyvä", tyydyttava: "Tyydyttävä", valttava: "Välttävä", ei_luokiteltu: "Ei luokiteltu" };
const HEATING_FI: Record<string, string> = {
  kauko: "Kaukolämpö", sahko: "Sähkölämmitys", maalampo: "Maalämpö", oljy: "Öljylämmitys", puu: "Puulämmitys",
  ilmalampopumppu: "Ilmalämpöpumppu", ilmavesilampopumppu: "Ilma-vesilämpöpumppu", poistoilmalampopumppu: "Poistoilmalämpöpumppu",
  maakaasu: "Maakaasu", muu: "Muu",
};
const MATERIAL_FI: Record<string, string> = {
  betoni: "betoni", elementti: "elementti", tiili: "tiili", puu: "puu", hirsi: "hirsi", kivi: "kivi", teras: "teräs", muu: "muu",
};

/** Lisätieto vastikkeista: tontin vuokra ja yhtiölainan maksettavuus, joille portaaleissa ei ole omaa kenttää. */
function chargesInfo(p: PortalPropertyBase): string {
  const parts: string[] = [];
  if (p.plot_rent) parts.push(`Tontin vuokra ${num(p.plot_rent)} €/kk.`);
  return parts.join(" ");
}

// =============================================================================
// Etuovi (realty2)
// =============================================================================

const EO_TYPE: Record<HouseKind, string> = {
  kerrostalo: "Kerrostalo", rivitalo: "Rivitalo", omakotitalo: "Omakotitalo", paritalo: "Paritalo",
  erillistalo: "Erillistalo", luhtitalo: "Luhtitalo", puutalo: "Puutalo-osake",
};

function eoProp(name: string, value: string | number | null | undefined, indent = "\t\t"): string {
  const v = value == null ? "" : String(value);
  return v === "" ? "" : `${indent}<property name="${name}"><value>${xmlEscape(v)}</value></property>\n`;
}

function eoList(name: string, values: string[]): string {
  if (!values.length) return "";
  return `\t\t<property name="${name}">\n${values.map((v) => `\t\t\t<property><value>${xmlEscape(v)}</value></property>\n`).join("")}\t\t</property>\n`;
}

function eoTexts(texts: [string, string][]): string {
  const rows = texts.filter(([, v]) => v);
  if (!rows.length) return "";
  return "\t\t<property name=\"text\">\n" + rows.map(([k, v]) =>
    "\t\t\t<property>\n" +
    `\t\t\t\t<property name="text_key"><value>${xmlEscape(k)}</value></property>\n` +
    `\t\t\t\t<property name="text_value"><value>${xmlEscape(v)}</value></property>\n` +
    "\t\t\t\t<property name=\"text_language\"><value>fi</value></property>\n" +
    "\t\t\t</property>\n").join("") + "\t\t</property>\n";
}

/** Yksi Etuoven kohde. Palauttaa null, jos pakollisia tietoja puuttuu (kohde jätetään pois aineistosta). */
export function etuoviItem(it: FeedItem, cfg: PortalSettings): string | null {
  const { p, data } = it;
  const kind = houseKind(p.property_type);
  const pr = prices(p);
  if (!kind || !p.city || pr.debtFree == null || pr.sale == null) return null;
  const rooms = roomCount(p.room_count, p.rooms);
  const fl = parseFloor(p.floor);
  const plot = plotKind(p.plot);
  const estate = kind === "omakotitalo" && plot !== null && plot !== "vuokra" && !p.housing_company;
  const options: string[] = [];
  if (yes(data.hissi)) options.push("hissi");
  if (data.sauna === "oma") options.push("oma sauna");
  if (data.sauna === "taloyhtio") options.push("Taloyhtiössä sauna");
  if (data.sauna === "ei") options.push("ei saunaa");
  if (yes(data.parveke)) options.push("parveke");
  if (data.energiatodistus === "on") options.push("Energiatodistus_on");
  if (data.energiatodistus === "ei") options.push("Energiatodistus_ei");
  if (data.rakennusmateriaali && MATERIAL_FI[String(data.rakennusmateriaali)]) options.push(`Rakennusmateriaali: ${MATERIAL_FI[String(data.rakennusmateriaali)]}`);
  const heatOpt: Record<string, string> = {
    kauko: "Lämmitysjärjestelmä, kauko", sahko: "Lämmitysjärjestelmä, sähkö", maalampo: "Lämmitysjärjestelmä, maalämpö",
    oljy: "Lämmitysjärjestelmä, öljy", puu: "Lämmitysjärjestelmä, puu ", maakaasu: "Lämmitysjärjestelmä, maakaasu",
    ilmalampopumppu: "Lämmitysjärjestelmä, ilmalämpöpumppu", ilmavesilampopumppu: "Lämmitysjärjestelmä, ilmavesilämpöpumppu",
    poistoilmalampopumppu: "Lämmitysjärjestelmä, poistoilmalämpöpumppu",
  };
  if (data.lammitys && heatOpt[String(data.lammitys)]) options.push(heatOpt[String(data.lammitys)]);
  const fCount = floorsInBuilding(p, data);
  if (fl.floor != null && fCount) {
    if (fl.floor >= fCount) options.push("ylin kerros");
    else if (fl.floor <= 1) options.push("alin kerros");
    else options.push("keskikerros");
  }

  const otherArea = typeof data.muu_pinta_ala === "number" ? data.muu_pinta_ala : null;
  const charge = totalCharge(p);
  const info = [s(data.lisatiedot), p.site_url ? `Lisätietoja ja esite: ${p.site_url}` : ""].filter(Boolean).join("\n\n");
  let x = "\t<item type=\"update\" itemType=\"realty2\" locale=\"FI\" dataGroup=\"DEFAULT\">\n";
  x += eoProp("booking", p.status === "varattu" ? "Varattu" : "Vapaa");
  x += eoProp("buildyear", data.rakennusvuosi);
  x += eoProp("chargesfinancebasemonth", num(p.financing_fee));
  x += eoProp("chargesmaint2_month", num(charge));
  x += eoProp("chargesmaintbasemonth", num(p.maintenance_fee));
  if (typeof data.vesimaksu === "number") {
    x += eoProp("chargeswater2", num(data.vesimaksu));
    x += eoProp("chargeswater2_period", "hlö / kk");
  }
  x += eoProp("condition_name", CONDITION_FI[String(data.kunto)] ?? "");
  x += eoProp("country", "Suomi");
  x += eoProp("currency_code", "EUR");
  x += eoProp("cust_itemcode", custCode(p.id));
  x += eoProp("debt_share_amount", pr.debt ? num(pr.debt) : "");
  x += eoProp("debtfreeprice", num(pr.debtFree));
  x += eoProp("energyclass", data.energialuokka);
  x += eoProp("floors", fCount);
  x += eoProp("holdingtype", "Oma");
  x += eoProp("itemgroup", "Asunnot");
  x += eoProp("livingaream2", num(p.size_m2));
  if (typeof data.tontin_pinta_ala === "number") {
    x += eoProp("lotarea", num(data.tontin_pinta_ala));
    x += eoProp("lotareaunitcode", "m2");
  }
  x += eoProp("lotholding", plot === "oma" ? "Oma" : plot === "vuokra" ? "Vuokrattu" : plot === "valinnainen" ? "Valinnainen vuokratontti" : "");
  if (plot === "valinnainen" && p.plot_rent) {
    x += eoProp("charges_rentalfeelot", num(p.plot_rent));
    x += eoProp("charges_rentalfeelot_period", "kk");
  }
  x += eoProp("otheraream2", num(otherArea));
  x += eoProp("postcode", /^\d{5}$/.test(s(p.postal_code)) ? s(p.postal_code) : "");
  x += eoProp("price", num(pr.sale));
  x += eoProp("quarteroftown", p.district);
  x += eoProp("realtygroup", estate ? "asuinkiinteistö" : "asuinhuoneisto");
  x += eoProp("realtytype", EO_TYPE[kind]);
  if (p.rent && yes(data.vuokrattu)) {
    x += eoProp("rent", num(p.rent));
    x += eoProp("rentperiod", "kk");
  }
  x += eoProp("roomcount", rooms);
  x += eoProp("street", p.address);
  x += eoProp("supplier_source_itemcode", cfg.etuovi.office_code);
  x += eoProp("totalaream2", otherArea != null && p.size_m2 ? num(p.size_m2 + otherArea) : "");
  x += eoProp("town", p.city);
  x += eoProp("tradetype", "myynti");
  x += eoTexts([
    ["presentation", plain(s(p.sales_text)).slice(0, 12000)],
    ["flatstructure", s(p.rooms).slice(0, 255)],
    ["floor", fl.floor != null ? String(fl.floor) : ""],
    ["realtycompany", s(p.housing_company).slice(0, 255)],
    ["condition", ""],
    ["heating", HEATING_FI[String(data.lammitys)] ?? ""],
    ["energycertificate_desc", data.energialuokka ? `Energialuokka: ${data.energialuokka}` : ""],
    ["balconydesc", s(data.parveke_kuvaus)],
    ["kitchendesc", s(data.keittio)],
    ["bathroomdesc", s(data.kylpyhuone)],
    ["storagedesc", s(data.sailytys)],
    ["housemanager", s(data.isannointi)],
    ["maintenance", s(data.huolto)],
    ["rc_renovation_made", plain(s(data.tehdyt_remontit))],
    ["renovationplanned", plain(s(data.tulevat_remontit))],
    ["parkingspace_info", s(data.autopaikka)],
    ["release", s(data.vapautuminen)],
    ["management_charges_info", chargesInfo(p)],
    ["chargesother", s(data.muut_maksut)],
    ["services", plain(s(data.palvelut))],
    ["connections", plain(s(data.liikenneyhteydet))],
    ["info1", plain(info)],
    ["contact_info", [cfg.contact.name, cfg.contact.phone, cfg.contact.email].filter(Boolean).join(", ")],
  ]);
  x += eoList("realtyoption", options);
  if (it.images.length) {
    x += "\t\t<property name=\"image\">\n";
    it.images.forEach((img, i) => {
      x += "\t\t\t<property>\n";
      x += eoProp("image_seq", i + 1, "\t\t\t\t");
      x += eoProp("image_transfer_id", i + 1, "\t\t\t\t");
      x += eoProp("image_realtyimagetype", i === 0 ? "pääkuva" : img.floorPlan ? "pohjakuva" : "yleiskuva", "\t\t\t\t");
      x += eoProp("image_transfer_source", img.url, "\t\t\t\t");
      x += eoProp("image_url", img.url, "\t\t\t\t");
      x += "\t\t\t</property>\n";
    });
    x += "\t\t</property>\n";
  }
  if (cfg.contact.name || cfg.contact.email) {
    x += "\t\t<property name=\"scontact\">\n\t\t\t<property>\n";
    x += eoProp("scontact_name", cfg.contact.name, "\t\t\t\t");
    x += eoProp("scontact_title", cfg.contact.title, "\t\t\t\t");
    x += eoProp("scontact_itempage_email", cfg.contact.email, "\t\t\t\t");
    x += eoProp("scontact_mobilephone", cfg.contact.phone, "\t\t\t\t");
    x += eoProp("scontact_image_url", cfg.contact.image_url, "\t\t\t\t");
    x += "\t\t\t</property>\n\t\t</property>\n";
  }
  if (p.site_url) {
    x += "\t\t<property name=\"extralink\">\n\t\t\t<property>\n";
    x += eoProp("linktype_name", "Lisätietolinkki 1", "\t\t\t\t");
    x += eoProp("link_url", p.site_url, "\t\t\t\t");
    x += eoProp("link_urltitle", "Kohteen esittely asuntokauppa.comissa", "\t\t\t\t");
    x += "\t\t\t</property>\n\t\t</property>\n";
  }
  x += "\t</item>\n";
  return x;
}

export function etuoviFeed(items: FeedItem[], cfg: PortalSettings): { xml: string; count: number } {
  const parts = items.map((it) => etuoviItem(it, cfg)).filter((x): x is string => !!x);
  const xml =
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" +
    "<!DOCTYPE transferData PUBLIC \"-//Alma Media Interactive Oy.//DTD Transfer Data 1.0//EN\" \"http://img.cromet.fi/dtds/transferdata.dtd\">\n" +
    "<transferData version=\"1.0\">\n" +
    `<transferGroup type="all" name="${xmlEscape(cfg.etuovi.transfer_group)}">\n` +
    parts.join("") +
    "</transferGroup>\n</transferData>\n";
  return { xml, count: parts.length };
}

// =============================================================================
// Oikotie (Apartments, täysaineisto). Myynti (ModeOfHabitation OM) ja vuokra (VU) samassa aineistossa.
// =============================================================================

const OT_TYPE: Record<HouseKind, string> = {
  kerrostalo: "KT", rivitalo: "RT", omakotitalo: "OT", paritalo: "PT", erillistalo: "ET", luhtitalo: "LUHT", puutalo: "PUUT",
};
const OT_CONDITION: Record<string, number> = { hyva: 2, tyydyttava: 4, valttava: 5, ei_luokiteltu: 9 };
const KE = (b: boolean) => (b ? "K" : "E");

function el(name: string, value: string | number | null | undefined, attrs: Record<string, string | number | null | undefined> = {}): string {
  const a = Object.entries(attrs).filter(([, v]) => v != null && v !== "").map(([k, v]) => ` ${k}="${xmlEscape(String(v))}"`).join("");
  const v = value == null ? "" : String(value);
  if (v === "" && !a) return "";
  return v === "" ? `    <${name}${a}/>\n` : `    <${name}${a}>${xmlEscape(v)}</${name}>\n`;
}

function oikotieCommon(it: FeedItem, cfg: PortalSettings): string {
  const { p, data } = it;
  const fl = parseFloor(p.floor);
  const fCount = floorsInBuilding(p, data);
  const rooms = roomCount(p.room_count, p.rooms);
  let x = "";
  x += el("Key", custCode(p.id));
  x += el("VendorIdentifier", cfg.oikotie.vendor_id);
  x += el("StreetAddress", p.address);
  x += el("PostalCode", p.postal_code);
  x += el("City", p.city);
  x += el("Region", p.district);
  x += el("RoomTypes", p.rooms);
  x += el("NumberOfRooms", rooms);
  x += el("LivingArea", num(p.size_m2), { unit: "m2" });
  if (typeof data.muu_pinta_ala === "number" && p.size_m2) x += el("TotalArea", num(p.size_m2 + data.muu_pinta_ala), { unit: "m2" });
  if (fl.floor != null || fCount) {
    x += el("FloorLocation", fl.floor != null && fCount ? `${fl.floor}/${fCount}` : "", {
      number: fl.floor, count: fCount,
      high: fl.floor != null && fCount ? KE(fl.floor >= fCount) : null,
      low: fl.floor != null ? KE(fl.floor <= 1) : null,
    });
  }
  x += el("HousingCompanyName", s(p.housing_company).slice(0, 100));
  if (data.rakennusvuosi) x += el("YearOfBuilding", "", { original: data.rakennusvuosi });
  if (data.hissi) x += el("Lift", "", { value: KE(yes(data.hissi)) });
  if (data.sauna) x += el("Sauna", data.sauna === "oma" ? "Oma sauna" : data.sauna === "taloyhtio" ? "Taloyhtiön sauna" : "", { own: KE(data.sauna === "oma"), common: KE(data.sauna === "taloyhtio") });
  if (data.parveke) x += el("Balcony", s(data.parveke_kuvaus), { value: KE(yes(data.parveke)) });
  x += el("Heating", HEATING_FI[String(data.lammitys)] ?? "");
  x += el("BuildingMaterial", data.rakennusmateriaali ? MATERIAL_FI[String(data.rakennusmateriaali)] : "");
  if (data.energiatodistus) x += el("rc-energy-flag", data.energiatodistus === "on" ? "On" : data.energiatodistus === "ei_edellyteta" ? "Ei tarvitse" : "Ei ole");
  x += el("rc-energyclass", data.energialuokka);
  x += el("RealEstateManagement", s(data.huolto));
  x += el("Disponent", s(data.isannointi));
  x += el("BasicRenovations", plain(s(data.tehdyt_remontit)));
  x += el("FutureRenovations", plain(s(data.tulevat_remontit)));
  x += el("KitchenAppliances", s(data.keittio));
  x += el("BathroomAppliances", s(data.kylpyhuone));
  x += el("StorageSpace", s(data.sailytys));
  x += el("CarStorage", s(data.autopaikka));
  if (typeof data.tontin_pinta_ala === "number") x += el("SiteArea", num(data.tontin_pinta_ala), { unit: "m2" });
  x += el("Services", plain(s(data.palvelut)).slice(0, 1999));
  x += el("Connections", plain(s(data.liikenneyhteydet)));
  x += el("MoreInfoUrl", p.site_url);
  x += el("EstateAgentContactPerson", cfg.contact.name);
  x += el("EstateAgentTitle", cfg.contact.title);
  x += el("EstateAgentTelephone", cfg.contact.phone);
  if (/.+@.+\..+/.test(cfg.contact.email)) {
    x += el("EstateAgentEmail", cfg.contact.email);
    x += el("ContactRequestEmail", cfg.contact.email);
  }
  x += el("EstateAgentContactPersonPictureUrl", cfg.contact.image_url);
  it.images.slice(0, 100).forEach((img, i) => {
    x += el(`Picture${i + 1}`, img.url, { isFloorPlan: img.floorPlan && i > 0 ? "K" : null });
  });
  return x;
}

export function oikotieSaleItem(it: FeedItem, cfg: PortalSettings): string | null {
  const { p, data } = it;
  const kind = houseKind(p.property_type);
  const pr = prices(p);
  if (!kind || !p.address || !p.city || pr.debtFree == null) return null;
  const plot = plotKind(p.plot);
  const charge = totalCharge(p);
  const desc = [s(p.sales_text), s(data.lisatiedot)].filter(Boolean).join("\n\n");
  let x = `  <Apartment type="${OT_TYPE[kind]}" newHouses="E">\n`;
  x += el("ModeOfHabitation", "", { type: "OM" });
  x += el("Title", headline(p, data).slice(0, 200));
  x += el("Description", toOikotieHtml(desc).slice(0, 12000));
  x += oikotieCommon(it, cfg);
  x += el("UnencumberedSalesPrice", num(pr.debtFree), { currency: "EUR" });
  x += el("SalesPrice", num(pr.sale), { currency: "EUR" });
  x += el("MaintenanceFee", num(p.maintenance_fee), { unit: "EUR/kk" });
  x += el("FinancingFee", num(p.financing_fee), { unit: "EUR/kk" });
  x += el("HousingCompanyFee", num(charge), { unit: "EUR/kk" });
  if (typeof data.vesimaksu === "number") x += el("WaterFee", num(data.vesimaksu), { unit: "EUR/kk" });
  x += el("WaterFeeExplanation", typeof data.vesimaksu === "number" ? `${num(data.vesimaksu)} €/hlö/kk` : "");
  x += el("OtherFees", [chargesInfo(p), s(data.muut_maksut)].filter(Boolean).join(" "));
  if (plot) x += el("Site", "", { type: plot === "oma" ? "O" : plot === "vuokra" ? "V" : "VV" });
  if (data.kunto) x += el("GeneralCondition", "", { level: OT_CONDITION[String(data.kunto)] ?? 9 });
  if (data.vuokrattu) x += el("Rented", "", { value: KE(yes(data.vuokrattu)) });
  if (p.rent && yes(data.vuokrattu)) x += el("ApartmentRentIncome", num(p.rent));
  x += el("BecomesAvailable", s(data.vapautuminen));
  x += "  </Apartment>\n";
  return x;
}

export function oikotieRentalItem(it: FeedItem, cfg: PortalSettings): string | null {
  const { p, data, rental: r } = it;
  const kind = houseKind(p.property_type);
  if (!r || !kind || !p.address || !p.city || !r.rent) return null;
  const desc = [s(r.description) || s(p.sales_text), s(r.viewing_info)].filter(Boolean).join("\n\n");
  const pets = s(r.pets).toLowerCase();
  let x = `  <Apartment type="${OT_TYPE[kind]}">\n`;
  x += el("ModeOfHabitation", "", { type: "VU", rentType: "MAIN" });
  x += el("Title", (s(r.headline) || headline(p, data)).slice(0, 200));
  x += el("Description", toOikotieHtml(desc).slice(0, 12000));
  x += oikotieCommon(it, cfg);
  x += el("RentPerMonth", num(r.rent), { unit: "EUR/kk" });
  if (r.deposit) {
    x += el("RentSecurityDeposit", `${num(r.deposit)} €`);
    x += el("RentSecurityDepositAmount", Math.round(r.deposit));
  }
  x += el("DateWhenAvailable", fiDate(r.available_from));
  x += el("BecomesAvailable", s(r.available_note));
  if (r.lease_type === "maaraaikainen") {
    x += el("RentFixedTerm", "", { value: "K" });
    x += el("RentFixedTermStart", fiDate(r.available_from));
    x += el("RentFixedTermEnd", fiDate(r.lease_end));
  } else x += el("RentFixedTerm", "", { value: "E" });
  x += el("RentFurnished", "", { value: KE(!!r.furnished) });
  if (pets) x += el("PetsAllowed", "", { value: KE(!/^ei|kielletty/.test(pets)) });
  x += el("WaterFeeExplanation", s(r.water_fee));
  x += el("OtherFees", [s(r.electricity) && `Sähkö: ${s(r.electricity)}`, s(r.internet) && `Internet: ${s(r.internet)}`, s(r.parking) && `Autopaikka: ${s(r.parking)}`, s(r.other_fees)].filter(Boolean).join(". "));
  x += el("RentingTerms", s(r.smoking) ? `Tupakointi: ${s(r.smoking)}` : "");
  x += "  </Apartment>\n";
  return x;
}

export function oikotieFeed(sale: FeedItem[], rentals: FeedItem[], cfg: PortalSettings): { xml: string; count: number } {
  const parts = [
    ...sale.map((it) => oikotieSaleItem(it, cfg)),
    ...rentals.map((it) => oikotieRentalItem(it, cfg)),
  ].filter((x): x is string => !!x);
  // Tyhjä täysaineisto ei poista mitään, joten kun kaikki kohteet on otettu pois, lähetetään poistoilmoitus.
  const body = parts.length
    ? parts.join("")
    : `  <Apartment>\n    <VendorIdentifier>${xmlEscape(cfg.oikotie.vendor_id)}</VendorIdentifier>\n  </Apartment>\n`;
  return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n<Apartments>\n${body}</Apartments>\n`, count: parts.length };
}

// =============================================================================
// Vuokraovi (canonical). Elementit XSD:n sequence-järjestyksessä; tyhjä elementti = ei tietoa.
// =============================================================================

const VO_TYPE: Record<HouseKind, string> = {
  kerrostalo: "block of flats", rivitalo: "row house", omakotitalo: "single-family house", paritalo: "semi-detached house",
  erillistalo: "detached house", luhtitalo: "balcony access block", puutalo: "wooden apartment complex",
};
const VO_CONDITION: Record<string, string> = { hyva: "good", tyydyttava: "satisfying", valttava: "tolerable", ei_luokiteltu: "not classified" };
const VO_MATERIAL: Record<string, string> = { betoni: "concrete", elementti: "prefabricated unit", tiili: "brick", puu: "wood", hirsi: "timber", kivi: "stone", teras: "steel" };

const t = (name: string, value: string | number | null | undefined, ind = "    ") => {
  const v = value == null ? "" : String(value);
  return v === "" ? `${ind}<${name}/>\n` : `${ind}<${name}>${xmlEscape(v)}</${name}>\n`;
};
const vs = (key: string) => `    <value_set key="${xmlEscape(key)}" locale="fi"/>\n`;

function voRoomCount(n: number | null): string {
  if (!n) return "";
  if (n === 1) return "1 room";
  if (n <= 5) return `${n} rooms`;
  return "5 +";
}

/** Vesimaksu-teksti ("20 €/hlö/kk", "sisältyy vuokraan") -> rental_expense. */
function voWater(text: string): string {
  const s0 = text.toLowerCase();
  if (!s0) return "";
  const included = /sis[äa]lty/.test(s0);
  const m = s0.match(/(\d+(?:[.,]\d+)?)/);
  if (!m && !included) return "";
  const perPerson = /hl[öo]/.test(s0);
  const yearly = /vuo(si|des)|\/v\b/.test(s0) && !/kk|kuuk/.test(s0);
  const period = perPerson ? (yearly ? "e/person/year" : "e/person/month") : yearly ? "e/year" : "e/month";
  return "    <rental_expense>\n" +
    t("expensetype_name", "water", "      ") +
    t("period_name", period, "      ") +
    t("amount", m ? num(Number(m[1].replace(",", "."))) : "", "      ") +
    (included ? t("included_in_rent", "true", "      ") : "") +
    "    </rental_expense>\n";
}

export function vuokraoviItem(it: FeedItem, cfg: PortalSettings, today: string): string | null {
  const { p, data, rental: r } = it;
  const kind = houseKind(p.property_type);
  if (!r || !kind || !p.city || !r.rent) return null;
  const fl = parseFloor(p.floor);
  const fCount = floorsInBuilding(p, data);
  const rooms = roomCount(p.room_count, p.rooms);
  const from = isoDay(r.available_from);
  const note = s(r.available_note).toLowerCase();
  const immediately = /heti/.test(note) || (!!from && from <= today);
  const onAgreement = /sopim/.test(note);
  const pets = s(r.pets).toLowerCase();
  const smoking = s(r.smoking).toLowerCase();

  let x = "  <rental>\n";
  x += t("street_address", p.address);
  x += t("postcode", p.postal_code);
  x += t("post_area", "");
  x += t("source_rental", custCode(p.id));
  x += t("source_office", cfg.vuokraovi.office_code);
  x += t("latitude", "");
  x += t("longitude", "");
  x += t("is_private", "false");
  x += t("housingtype_name", VO_TYPE[kind]);
  x += t("deposit", r.deposit ? `${num(r.deposit)} €` : "");
  x += t("end_time", "");
  x += t("payment_day", "");
  x += t("rent", num(r.rent));
  x += t("rent_period", "EMONTH");
  x += t("rentaltype_name", "apartment rental");
  x += t("show_map_location", "true");
  x += t("show_only_office_contact", "false");
  x += t("is_vacant_immediately", immediately ? "true" : "false");
  x += t("is_vacant_on_agreement", onAgreement ? "true" : "false");
  it.images.forEach((img, i) => {
    const ext = (img.url.split("?")[0].match(/\.([a-z0-9]{3,4})$/i)?.[1] ?? "jpg").toLowerCase();
    x += "    <rental_image>\n";
    x += t("file_extension", ext, "      ");
    x += `      <url key="image_url">${xmlEscape(img.url)}</url>\n`;
    x += t("title", "", "      ");
    x += t("seq", i + 1, "      ");
    x += t("imagetype_name", i === 0 ? "main picture" : img.floorPlan ? "floor plan" : "general picture", "      ");
    x += "    </rental_image>\n";
  });
  x += t("country_name", "Suomi");
  x += t("municipality_name", p.city);
  x += t("district", p.district);
  if (yes(data.parveke)) x += vs("basic properties: balcony");
  if (data.sauna === "oma" || /oma/.test(s(r.sauna).toLowerCase())) x += vs("basic properties: own sauna");
  else if (data.sauna === "taloyhtio" || /taloyhti/.test(s(r.sauna).toLowerCase())) x += vs("sauna type: housing company sauna");
  if (r.furnished) x += vs("basic properties: furnished");
  if (yes(data.hissi)) x += vs("rental has: elevator");
  if (pets) x += vs(/^ei|kielletty/.test(pets) ? "allowed: pets not allowed" : "allowed: pets allowed");
  if (smoking) x += vs(/^ei|kielletty/.test(smoking) ? "allowed: smoking not allowed" : "allowed: smoking allowed");
  if (p.site_url) x += `    <url key="info_url">${xmlEscape(p.site_url)}</url>\n`;

  const desc = plain([s(r.description) || s(p.sales_text)].join(""));
  const further = plain([s(r.viewing_info) && `Näytöt: ${s(r.viewing_info)}`, s(data.lisatiedot)].filter(Boolean).join("\n\n"));
  const expenses = plain([
    s(r.water_fee) && `Vesimaksu: ${s(r.water_fee)}`, s(r.electricity) && `Sähkö: ${s(r.electricity)}`,
    s(r.internet) && `Internet: ${s(r.internet)}`, s(r.parking) && `Autopaikka: ${s(r.parking)}`, s(r.other_fees),
  ].filter(Boolean).join("\n"));

  x += "    <dwelling>\n";
  const d = (n: string, v: string | number | null | undefined) => t(n, v, "      ");
  x += d("condition_name", VO_CONDITION[String(data.kunto)] ?? "");
  x += d("constructionmaterial_name", VO_MATERIAL[String(data.rakennusmateriaali)] ?? "");
  x += d("construction_year", data.rakennusvuosi);
  x += d("flatcelltype_name", "");
  x += d("floor", fl.floor);
  x += d("floor_count", fCount);
  x += d("kitchentype_name", "");
  x += d("living_area", num(p.size_m2));
  x += d("livingform_name", "non-subsidized");
  x += d("other_area", typeof data.muu_pinta_ala === "number" ? num(data.muu_pinta_ala) : "");
  x += d("phone_connections", "");
  x += d("plot_area", typeof data.tontin_pinta_ala === "number" ? num(data.tontin_pinta_ala) : "");
  x += d("renovation_year", "");
  x += d("roomcount_name", voRoomCount(rooms));
  x += d("roommate_count", "");
  x += d("shoreline_length", "");
  x += d("specialtype_name", "");
  x += d("toilet_count", "");
  x += d("total_area", typeof data.muu_pinta_ala === "number" && p.size_m2 ? num(p.size_m2 + data.muu_pinta_ala) : "");
  x += d("tv_connections", "");
  x += d("watercourse_name", "");
  if (data.energiatodistus) x += d("has_energy_certificate", data.energiatodistus === "on" ? "true" : "false");
  if (data.energialuokka) x += d("energy_class", data.energialuokka);
  x += "      <dwelling_ml locale=\"fi\">\n";
  const ml = (n: string, v: string) => t(n, v, "        ");
  x += ml("flat_structure", s(p.rooms).slice(0, 30));
  x += ml("heating", HEATING_FI[String(data.lammitys)] ?? "");
  x += ml("ventilation", "");
  x += ml("other_outbuilding", "");
  x += ml("other_stove_description", "");
  x += ml("other_refrigerator_description", "");
  x += ml("other_washroom_equipment", "");
  x += ml("flat_details", "");
  x += ml("rent_information", "");
  x += ml("special_terms", smoking ? `Tupakointi: ${s(r.smoking)}` : "");
  x += ml("expense_details", expenses);
  x += ml("www_description", desc);
  x += ml("shore_description", "");
  x += ml("space_description", s(data.sailytys));
  x += ml("yard_description", "");
  x += ml("further_information", further.slice(0, 1200));
  x += ml("service_information", plain(s(data.palvelut)));
  x += ml("traffic_connections", plain(s(data.liikenneyhteydet)));
  x += ml("driving_instructions", "");
  x += ml("renovation_description", "");
  x += ml("roommate_description", "");
  x += ml("roommate_wish", "");
  x += ml("material_information", "");
  x += ml("kitchen_information", s(data.keittio));
  x += ml("washroom_information", s(data.kylpyhuone));
  x += "      </dwelling_ml>\n";
  x += "      <housingcompany>\n";
  const h = (n: string, v: string) => t(n, v, "        ");
  x += h("name", s(p.housing_company));
  x += h("constructor", "");
  x += h("manager", s(data.isannointi));
  x += h("maintenance", s(data.huolto));
  x += h("responsible_name", "");
  x += h("has_inspection_done", "false");
  x += h("inspection_date", "");
  x += "        <housingcompany_ml locale=\"fi\">\n";
  x += t("past_renovations", plain(s(data.tehdyt_remontit)), "          ");
  x += t("future_renovations", plain(s(data.tulevat_remontit)), "          ");
  x += t("other_information", "", "          ");
  x += "        </housingcompany_ml>\n";
  x += "      </housingcompany>\n";
  x += "    </dwelling>\n";
  x += voWater(s(r.water_fee));
  x += t("vacancy_date", from);
  const fixed = r.lease_type === "maaraaikainen";
  x += t("fixed_lease_start_date", fixed ? from : "");
  x += t("fixed_lease_end_date", fixed ? isoDay(r.lease_end) : "");
  x += t("lease_start_date", fixed ? "" : from);
  x += t("leasetype_name", fixed ? "fixed-term" : "until further notice");
  if (cfg.contact.name || cfg.contact.email) {
    x += "    <scontact>\n";
    if (cfg.contact.name) x += t("name", cfg.contact.name, "      ");
    if (cfg.contact.title) x += t("title", cfg.contact.title, "      ");
    if (cfg.contact.email) x += t("email", cfg.contact.email, "      ");
    if (cfg.contact.phone) x += t("mobilephone", cfg.contact.phone, "      ");
    if (cfg.contact.image_url) x += t("image_url", cfg.contact.image_url, "      ");
    x += "    </scontact>\n";
  }
  x += "  </rental>\n";
  return x;
}

export function vuokraoviFeed(items: FeedItem[], cfg: PortalSettings, today: string): { xml: string; count: number } {
  const parts = items.map((it) => vuokraoviItem(it, cfg, today)).filter((x): x is string => !!x);
  const xml =
    "<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n" +
    "<canonical xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\" xsi:noNamespaceSchemaLocation=\"canonical_model.xsd\">\n" +
    parts.join("") +
    "</canonical>\n";
  return { xml, count: parts.length };
}
