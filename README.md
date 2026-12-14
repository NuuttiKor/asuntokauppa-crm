# Asuntokauppa CRM

Asuntokauppa.comin oma CRM: kohteet, tehtävät (Linear-tyyliin), kommentit ja tapahtumaloki,
johon jokainen muutos kirjautuu tekijän nimellä. Toimii puhelimella ja tietokoneella.

**Tekniikka:** Cloudflare Workers (rajapinta + sivut), Cloudflare D1 (tietokanta),
Cloudflare Access (kirjautuminen Google-tunnuksilla), React + Vite (käyttöliittymä).

## Ominaisuudet (vaihe 1)

- **Tehtävät** Linearin tapaan: tilat (Jono → Tehtävänä → Työn alla → Tarkistettavana → Valmis / Peruttu),
  prioriteetit, vastuuhenkilö, eräpäivä, tunnisteet, kytkentä kohteeseen, kommentit.
- **Kohteet**: tila (tuleva, markkinoinnissa, varattu, myyty, arkisto), perustiedot, vastuuhenkilö,
  linkki Google Drive -kansioon, **katselukerrat** (yhteensä, 7 pv ja 30 päivän kaavio).
- **Tapahtumaloki**: jokainen luonti, muutos ja kommentti tallentuu käyttäjän nimellä.
- **Kauppakirjat** (`/kauppakirjat`): kauppakirja laaditaan kohteen ja osapuolten tiedoista muokattavaan pohjaan,
  esikatsellaan A4-sivuna ja tulostetaan tai tallennetaan PDF:ksi selaimen tulostusikkunasta. Mukana oletuspohjat
  asunto-osakkeen ja kiinteistön kauppaan. **Oletuspohjat ovat esimerkkejä, jotka on tarkistettava juristilla.**
  Ylläpitäjä voi merkitä pohjan juristin tarkistamaksi; tekstin muuttaminen poistaa merkinnän. Henkilötunnukset
  eivät näy tapahtumalokissa.
- **Tiimi**: roolit johto / markkinointi / myynti. Ensimmäinen kirjautuja on ylläpitäjä.
- **Rakenne**: päävalikossa Tänään (työlista), Asiakkaat, Kohteet, Markkinointi ja Raportit; harvemmin tarvittavat Lisää-sivulla. Kirjaa-nappi (`N`) kirjaa puhelun, näytön, tarjouksen, kaupan tai muun yhdestä paikasta. Vanhat osoitteet ohjataan uusiin.
- **Pikanäppäimet**: `⌘K` haku ja komennot, `N` kirjaa, `C` uusi tehtävä, `G` + `H/E/K/M/R/T/A` siirtyminen.
- **Mobiili**: alapalkki, pikalisäyspainike, voi lisätä kotinäytölle sovelluksena.

## Markkinoinnin tilannekuva (vaihe 3)

- **Markkinointi-sivu** (`/markkinointi`, pikanäppäin `G` + `M`):
  - *Tilannekuva*: kohteet sarakkeittain (tuleva, markkinoinnissa, varattu, myyty 90 pv), kanavien tilat,
    tarkistuslistan eteneminen, katselujen suunta ja huomiot (esim. mainos käynnissä myydyllä kohteella, budjetti ylittynyt).
  - *Kanavat*: kohteet × kanavat -taulukko (verkkosivu, Etuovi, Oikotie, Meta, Google Ads, ChatGPT Ads, sähköpostilista, orgaaninen some).
  - *Sähköpostilista*: ehdokkaat, lähetykset (ActiveCampaign-kampanjat) ja lähetetyt avaus- ja klikkausluvuin.
  - *Kalenteri*: esittelyt, kuvaukset, some-julkaisut sekä automaattisesti julkaisupäivät, kanavien alku ja loppu ja lähetykset.
- **Kohteen sivulla** Markkinointi-osio: julkaisupäivä, budjetti, kanavat lukuineen, sähköpostilista, tarkistuslista,
  esittelyt ja markkinointisuunnitelma.
- **Etusivulla** tilannekooste rooleittain (johto, markkinointi, myynti).
- Kaikki muutokset tallentuvat tapahtumalokiin tekijän nimellä.

### Automaattinen markkinointidata

Luvut täytetään nyt käsin. Integraatiot voivat päivittää ne samalla `INGEST_TOKEN`-tunnisteella kuin katselut:

```
POST /api/ingest/marketing/channel
{ "site_ref": "...", "channel": "meta", "status": "kaynnissa", "spend_eur": 120.5,
  "impressions": 5400, "clicks": 80, "leads": 2, "external_ref": "<kampanjan id>" }

POST /api/ingest/marketing/email-send
{ "ac_campaign_id": "123", "status": "lahetetty", "recipients": 1840, "opens": 702, "clicks": 96 }
```

Luvut ovat kampanjan kokonaismääriä, joten saman tiedon voi lähettää uudelleen. Kanava merkitään tällöin
automaattiseksi (*auto*). Kanavat: `website, etuovi, oikotie, meta, google_ads, chatgpt_ads, email, some`.

## Ei myynnissä olevat omat kohteet

**Kohteet › Ei myynnissä** (`/kohteet#ei-myynnissa`): omat kohteet, jotka eivät ole myynnissä eikä myyntiin tuloa tiedetä,
esim. vuokrakohteet, Airbnb-asunnot ja autopaikat. Kohteella on käyttötapa (`properties.holding_use`, lista muokattavissa
painikkeella *Muokkaa käyttötapoja*, tallessa `integration_state`-avaimessa `holding.uses`).

- Kohde siirretään tänne kohteen sivulla valinnalla *Tila › Ei myynnissä* tai luodaan suoraan välilehden *Lisää kohde* -napista.
- Tällaisen kohteen tila on aina `arkisto`, joten myynnin näkymät, raportit, kannattavuus, soittolistat, ostajaehdotukset ja
  markkinointi ohittavat sen. Kohteet-raportti, kannattavuus ja vanhojen kauppojen tuonti suodattavat lisäksi `holding_use IS NULL`.
- Sivusto ei näytä kohdetta, eikä kohdesynkka muuta sen tilaa tai arkistoi sitä (`worker/propertySync.ts`).
- *Siirrä myyntiin* (tai minkä tahansa myyntitilan valinta) tyhjentää käyttötavan; kohde saa tilan Tuleva.
- Siirrot kirjautuvat tapahtumalokiin tekijän nimellä. Koodi: `shared/holdings.ts`, `worker/holdings.ts`, `src/views/holdings/`.

## Raportit

**Raportit-sivu** (`/raportit`, pikanäppäin `G` + `R`, etusivulla tiivistelmä). Kaikki luvut lasketaan olemassa olevasta
datasta (liidit, puhelinklikkaukset, kävijät, katselut, markkinointikanavat ja tapahtumaloki) valitulle ajanjaksolle
ja verrataan edelliseen yhtä pitkään jaksoon. Ajat Suomen aikaa.

- *Yleiskuva*: automaattiset havainnot, tunnusluvut (yhteydenotot, näytöt, tarjoukset, kaupat, kulut, hinta per yhteydenotto,
  vasteaika), kuukausitavoitteet (johto asettaa), kehitys ajan yli, lähteet, putki, kiinnostavimmat kohteet ja datan laatu.
- *Lähteet*: kanavat (Meta, Google Ads, ChatGPT Ads, tekoälyhaut, orgaaninen haku, sähköpostilista, some, Etuovi/Oikotie,
  suositus, suora) kävijöineen, liideineen, näyttöön etenemisineen ja kuluineen, yhteydenottotavat ja kampanjat (utm_campaign).
  Liidit saa CSV:nä (`GET /api/reports/leads.csv?from=&to=`, avautuu Excelissä ja Sheetsissä).
- *Myyntiputki*: jakson liidien läpimeno vaiheittain, keskimääräinen aika vaiheessa, menetyksen syyt ja yhteydenottojen ajankohdat.
- *Kohteet*: jokaisen kohteen tila ja kesto, myyntiaika, katselut 8 viikolta ja suunta, yhteydenotot, näytöt, tarjoukset,
  paras kanava, kulut ja huomiot (esim. paljon katseluja mutta ei yhteydenottoja). Kohteen oma raportti (`/raportit/kohteet/:id`)
  näyttää tilahistorian ja viikoittaisen kehityksen, ja siitä tulostetaan **myyjäraportti** ilman ostajien henkilötietoja.
- *Tiimi*: vastuuhenkilöittäin avoimet, päivittämättömät ja myöhässä olevat liidit, näytöt, kaupat, vasteaika ja kirjaukset.

Kanava päätellään kampanjatunnisteista (`gclid`, `fbclid`, `utm_*`), muuten henkilön ensimmäisen käynnin lähteestä ja viittaavasta
sivusta, ja käsin lisätyssä liidissä valitusta lähteestä (`shared/reports.ts`, `classifyChannel`). Näyttö, tarjous ja kauppa
lasketaan liidin vaiheen muutoksista tapahtumalokissa. Rajapinta: `worker/reports.ts` (`/api/reports/*`), oma taulu vain
`report_targets` (migraatio `0600_raportit.sql`).

## Myynti: näytöt, tarjoukset, kaupat ja hakutoiveet

- **Myynti-sivu** (`/myynti`, pikanäppäin `G` + `S`): *Tulos ja ennuste* (kaupat, palkkiot, myyntiaika, toteutunut hinta
  pyynnöstä, vertailu viime vuoteen, 6 kk palkkioennuste todennäköisyyksin, myyjittäin), *Näytöt*, *Tarjoukset*, *Kaupat* ja *Asiakirjat*.
- **Näytöt** kirjataan kohteelle. Jokainen näyttö näkyy myös markkinoinnin kalenterissa (ja kalenterin esittelyt näytöissä).
  Kävijästä syntyy henkilö ja liidi, liidi siirtyy vaiheeseen *Näyttö*, ja palaute (kiinnostus, kommentti, hinta-arvio) tallentuu.
- **Tarjoukset**: tarjous siirtää liidin vaiheeseen *Tarjous*. Hyväksytystä tarjouksesta syntyy *sovittu* kauppa.
- **Kaupat**: velaton hinta, kauppahinta, kauppapäivä, myyntiaika ja palkkio (oma % tai €, muuten johdon asettama oletus %).
  Tiedot voi hakea kauppakirjasta. Toteutunut kauppa siirtää liidin vaiheeseen *Kauppa* ja tarjoaa kohteen merkitsemistä myydyksi.
  Myynti-sivu huomauttaa myydyistä kohteista ja allekirjoitetuista kauppakirjoista, joille kauppaa ei ole kirjattu.
- **Hakutoiveet** (alue, talotyyppi, huoneet, pinta-ala, budjetti, aikataulu, rahoitus) henkilölle ja liidille. Kohteen sivulla
  näkyvät sopivat ostajat ja heidän markkinointilupansa, henkilön sivulla sopivat kohteet.
- **Kuvat ja asiakirjat** kohteen Drive-kansiosta sekä puuttuvien asiakirjojen tarkistuslista (isännöitsijäntodistus,
  pohjapiirros, energiatodistus jne.). Vaatii Workerin Secretin `GOOGLE_SERVICE_ACCOUNT_JSON` (Google-palvelutilin avain)
  ja kohdekansion jakamisen palvelutilille lukuoikeudella. Ohje: Myynti › Asiakirjat.

- **Ostajat** (Myynti › Ostajat): aikajana toteutuneista kaupoista kuukausittain, eli kuka osti, mitä ja milloin. Rajaukset:
  aikaväli (oletus 6 kk), talotyyppi, huoneet, alue, hinta, pinta-ala, myyjä, vain markkinointiluvalliset ja toistuvat ostajat.
  Rajaukset tallentuvat osoitteeseen, joten näkymän voi jakaa linkkinä. Tuloksen voi ladata taulukkona tai kopioida sähköpostit.
- **Vanhat kaupat** tuodaan taulukosta (Ostajat › Tuo vanhat kaupat): liitä rivit otsikoineen Sheetsistä tai Excelistä,
  tarkista sarakkeet ja tuo. Pakolliset: kauppapäivä ja kohde tai osoite. Kauppaan tallennetaan kohteen tiedot, joten
  historia säilyy, vaikka kohdetta ei olisi CRM:ssä. Yksittäisen kaupan voi lisätä myös käsin ilman CRM-kohdetta.

- **Ostajat ja käyttötarkoitus kaupalla**: kauppaan voi liittää useamman ostajan (haku CRM:stä tai uusi nimellä, puhelimella
  ja sähköpostilla; sama sähköposti tai numero liitetään olemassa olevaan henkilöön) ja tägit *Omaan käyttöön*, *Sijoitusasunnoksi*,
  *Yritykselle* tai omat. Tägit näkyvät ostajan sivulla, ostajien aikajanalla (myös rajauksena) ja menevät ActiveCampaigniin
  tunnisteina `crm-ostanut` ja `crm-osto-<tägi>` (esim. `crm-osto-sijoitusasunnoksi`), kun kauppa on sovittu tai toteutunut.
  Kauppakirjasta haettaessa sen ostajat lisätään kauppaan.

Koodi: `worker/sales.ts`, `worker/drive.ts`, `shared/sales.ts`, `src/views/sales/`, migraatiot `0700_naytot_kaupat.sql`, `0710_kauppahistoria.sql` ja `0720_kaupan_ostajat.sql`.

## Markkinointidata ja liidien alkuperä

- **Markkinointi → Mainonta ja haku** (`/markkinointi/mainonta`): kulut, näytöt, klikit ja liidin hinta alustoittain
  (Meta, Google Ads, ChatGPT Ads) ja kampanjoittain, kampanjan kohde (päätellään laskeutumissivusta tai nimestä, voi valita käsin),
  sivuston käynnit lähteittäin (GA4), Google-haun hakusanat (Search Console) ja uutiskirjeiden avaukset ja klikit.
- **Liidin ja henkilön kortilla** *Alkuperä ja kiinnostus*: ensimmäinen ja viimeisin lähde (kanava, kampanja, mainos), yhteydenoton lähde,
  käynnit, katsotut kohteet katselukertoineen ja uutiskirjeiden avaukset. Avaukset ja klikit nostavat lämpöpisteitä.
- **Kohteen sivulla** *Mainonta, kävijät ja haut*. Kohteeseen kytkettyjen kampanjoiden luvut kootaan myös markkinoinnin kanaviin
  (`data_source = auto`) ja raportit käyttävät mainostilien tarkkoja päiväkuluja.
- Kytkennät ja ohjeet: **Asetukset → Integraatiot → Markkinointidata**.
  - Meta: `META_ACCESS_TOKEN` (Secret, järjestelmäkäyttäjän tunnus, `ads_read`) ja `META_AD_ACCOUNT_ID`. Haetaan taustalla enintään 3 tunnin välein, kun joku käyttää CRM:ää (ei cron-triggeriä, koska se kaatoi automaattisen julkaisun).
  - ChatGPT Ads: `CHATGPT_ADS_API_KEY` (Secret). Haetaan 3 tunnin välein.
  - Google Ads ja GA4 + Search Console: valmiit skriptit Integraatiot-sivulla (Google Ads -skripti ja Google Apps Script),
    jotka lähettävät tiedot polkuihin `/api/ingest/mdata/ads` ja `/api/ingest/mdata/web` skriptiavaimella. Kehittäjätunnuksia ei tarvita.
  - ActiveCampaign: sama webhook kuin peruutuksille, tapahtumat *Opens* ja *Clicks a link*. Lähetysten luvut haetaan API:sta.
- Tietomalli: `migrations/0700_markkinointidata.sql`, koodi `worker/mdata/`, `shared/marketingData.ts`, `shared/marketingScripts.ts`, `src/views/mdata/`.

## Kehitys omalla koneella

```bash
npm install
cp .dev.vars.example .dev.vars        # DEV_USER_EMAIL ohittaa kirjautumisen paikallisesti
npm run dev                            # http://localhost:5173
```

## Käyttöönotto Cloudflaressa (kerran)

Komentoriviä ei tarvita: tietokanta luodaan ensimmäisessä julkaisussa ja taulut päivittyvät automaattisesti.
CRM toimii Cloudflaren omassa osoitteessa `https://asuntokauppa-crm.ap-kodit.workers.dev`
(asuntokauppa.com pysyy Domainhotellissa). Tee kaikki askeleet **samalla Cloudflare-tilillä**, jolla Worker on.

1. **Julkaisu GitHubista:** *Workers & Pages → Create → Import a repository* → `asuntokauppa-crm`.
   Build command `npm run build`, deploy command `npx wrangler deploy`. Jokainen `main`-haaraan
   yhdistetty muutos julkaistaan automaattisesti.
2. **Kirjautumistapa:** *Zero Trust → Settings → Authentication → Login methods → Add → Google*.
3. **Lukitse Worker:** Workerin *Access*-välilehti → *Protect this Worker behind Access*.
   Muokkaa syntyneen Access-sovelluksen sääntö (*Zero Trust → Access → Applications*):
   *Allow* + työntekijöiden sähköpostiosoitteet. Tämä suojaa myös workers.dev-osoitteen ja esikatselut.
4. **Aukko WordPressille:** *Zero Trust → Access → Applications → Add → Self-hosted*,
   osoite `asuntokauppa-crm.ap-kodit.workers.dev`, polku `api/ingest`, sääntö *Bypass → Everyone*.
   Rajapinta tarkistaa silti oman tunnisteensa (`INGEST_TOKEN`).
5. **Asetukset Workeriin:** *Settings → Variables and Secrets* (huom. ei *Build*-asetusten muuttujat):
   - `ACCESS_TEAM_DOMAIN` on valmiiksi `wrangler.jsonc`:ssä (`purple-surf-1e04.cloudflareaccess.com`).
   - `ACCESS_AUD` (suositeltu) = kohdan 3 Access-sovelluksen *Application Audience (AUD) Tag*. Ilman sitä
     CRM hyväksyy minkä tahansa saman Zero Trust -tiimin Access-sovelluksen kirjautumisen.
   - `INGEST_TOKEN` (tyyppi *Secret*) = pitkä satunnainen merkkijono, sama arvo myöhemmin WordPressiin
6. **Ensimmäinen kirjautuminen:** avaa osoite ja kirjaudu Googlella. Ensimmäinen kirjautuja saa ylläpitäjän
   oikeudet. Kun muut kirjautuvat, aseta heidän roolinsa Tiimi-sivulla.

Oman osoitteen (esim. `crm.asuntokauppa.com`) voi lisätä myöhemmin, jos domainin DNS siirretään Cloudflareen.

## Katselukertojen lähettäminen

WordPress-lisäosa ilmoittaa kohdesivun katselut:

```
POST https://asuntokauppa-crm.ap-kodit.workers.dev/api/ingest/view
Authorization: Bearer <INGEST_TOKEN>
Content-Type: application/json

{ "site_ref": "<kohteen sivustotunniste>", "views": 1 }
```

`site_ref` asetetaan kohteelle CRM:ssä (kenttä *Sivustotunniste*). Vaihtoehtoisesti voi lähettää `site_url`.

## Tietojen tuonti

`POST /api/import/properties` (vain ylläpitäjä) ottaa vastaan `{ "source": "sheets", "rows": [...] }`.
Rivin `source_ref` estää saman rivin tuomisen kahdesti.

## Integraatiot

Kaikkien integraatioiden tila ja käyttöönotto-ohjeet näkyvät CRM:ssä kohdassa **Asetukset → Integraatiot**
(`GET /api/integrations/status`). Sivu näyttää vain sen, onko avain asetettu, ei koskaan avainten arvoja.
Kaikki muuttujat asetetaan Cloudflaressa: *Workers & Pages → asuntokauppa-crm → Settings → Variables and Secrets*.
Osio on asetussivun **yläosassa**; *Build*-osion muuttujat eivät näy CRM:lle.

### ActiveCampaign

| Muuttuja | Tyyppi | Arvo |
| --- | --- | --- |
| `AC_API_URL` | Text | ActiveCampaign → Settings → Developer → URL, esim. `https://yritys.api-us1.com` |
| `AC_API_KEY` | Secret | Samalta sivulta *Key* |
| `AC_LIST_ID` | Text (valinnainen) | Markkinointilistan numero (Lists → avaa lista → `listid=` osoiterivillä) |

- Kun henkilö tallennetaan, hänet synkronoidaan (`/api/3/contact/sync`) ja AC:n tunniste tallentuu kenttään
  `contacts.ac_contact_id`. Tunnisteet: `asuntokauppa-crm` ja `crm-ostaja` / `crm-myyja` / `crm-muu`.
  Listalle liitetään vain henkilöt, joilla on markkinointilupa. Henkilöitä ilman sähköpostia ei synkronoida.
- Uusi liidi lisää tunnisteet `crm-lahde-<lähde>` ja kohteen kaupungin mukaan `crm-kaupunki-<kaupunki>`.
  Vaiheen muutos lisää tunnisteen `crm-vaihe-<vaihe>`.
- Synkronointi ei koskaan kaada pyyntöä. Viimeisin onnistuminen ja virhe näkyvät Integraatiot-sivulla
  (`integration_state`: `ac.last_sync`, `ac.last_error`). Ilman muuttujia mitään ei lähetetä.
- **Peruutukset takaisin CRM:ään:** ActiveCampaign → Settings → Developer → Manage Webhooks → Add,
  osoite `https://asuntokauppa-crm.ap-kodit.workers.dev/api/ingest/activecampaign?token=<INGEST_TOKEN>`,
  tapahtuma *Unsubscribes*. Peruutus asettaa henkilön markkinointiluvan pois ja kirjaa sen tapahtumalokiin.

### Kohteet WordPressistä ja WordPressiin (lisäosa 4.43.0)

Sivuston kohteet (Google Sheets ja Linear) tulevat CRM:ään kohdekorteiksi automaattisesti, ja CRM:stä tulee kohteiden
ensisijainen muokkauspaikka. Koodi: `worker/propertySync.ts`, sopimus `shared/propertySync.ts`, lisäosassa
`includes/class-aku-crm-kohteet.php`.

- Lisäosa lähettää kohdelistan 10 minuutin välein (`POST /api/ingest/properties/sync`). Uusi kohde luodaan,
  olemassa olevan kentät päivitetään, paitsi ne, joita on muokattu CRM:ssä (`properties.crm_fields`).
- Lisäosa hakee `GET /api/ingest/properties/feed`: CRM:ssä muokatut kentät, piilotetut kohteet ja CRM:ssä luodut
  julkaistut kohteet Sheets-rivin muodossa. Sivusto käsittelee ne kuten taulukon rivit.
- Kun kohdetta muokataan CRM:ssä, CRM kutsuu `POST <sivusto>/wp-json/aku/v1/crm/paivita` (sama INGEST_TOKEN), ja
  sivusto päivittää kohdelistan ja tyhjentää LiteSpeedin välimuistin noin minuutissa. Sivuston osoite tulee
  lisäosan synkasta, varalla `WP_SITE_URL` (wrangler.jsonc).
- Kohteen sivulla *Verkkosivut*-laatikko: näkyvyys sivuilla, lähde ja *Palauta lähteen arvot*.
  Tilat Tuleva ja Arkisto eivät näy sivuilla.
- Jos CRM ei vastaa, lisäosa käyttää viimeisintä onnistunutta tietoa. Kun CRM-silta on pois päältä, sivusto toimii kuten ennen.

### Tuonti CSV:stä (Google Sheets ja Linear)

**Asetukset → Tuonti** (vain ylläpitäjä). Valitse *Kohteet*, *Tehtävät (Linear)* tai *Henkilöt*, valitse CSV-tiedosto
tai liitä sisältö, tarkista arvatut sarakkeet ja 20 rivin esikatselu ja paina *Tuo*.

- Google Sheets: *Tiedosto → Lataa → Pilkuilla erotetut arvot (.csv)*. Myös Excelin puolipisteillä erotettu CSV käy.
- Linear: *Settings → Import / Export → Export CSV*. Tila, prioriteetti (Urgent/High/Medium/Low → 1–4),
  vastuuhenkilö (sähköpostilla CRM:n käyttäjään), tunnisteet, eräpäivä ja ID (`source_ref`) siirtyvät.
  Tehtävä voidaan kytkeä kohteeseen, jos sen tunniste tai projekti on sama kuin kohteen nimi tai osoite.
- Sama rivi ei tule kahdesti: kohteet ja tehtävät tunnistetaan lähteen ja tunnisteen perusteella
  (kohteilla ilman ID-saraketta osoitteen ja kaupungin perusteella), henkilöt sähköpostin tai puhelinnumeron perusteella.
- Jokainen tuotu rivi kirjautuu tapahtumalokiin (`imported`) tuojan nimellä.
- Rajapinnat: `POST /api/import/properties`, `POST /api/import/issues`, `POST /api/import/contacts`
  (`{ "source": "...", "rows": [...] }`, enintään 200 riviä kerralla; käyttöliittymä lähettää pienemmissä erissä).
- Esimerkkitiedostot: `scripts/samples/`.

### Oma salkku (asiakkaan näkymä sivustolla)

Kutsutut sijoittajat näkevät asuntokauppa.comissa omat ostamansa asunnot, voivat kertoa vuokran, vastikkeen ja
sijoitussuunnitelmansa ja näkevät heille sopivat myynnissä olevat kohteet. Koodi: `worker/portal.ts`, `shared/portal.ts`,
`src/views/portal/`, migraatio `2100_oma_salkku.sql`.

- Pääsy vain kutsulla: henkilön sivu › Yleiskuva › *Oma salkku* › *Kutsu*, tai *Asiakkaat › Oma salkku* (kutsuttavat ostajat).
  *Sulje pääsy* kirjaa asiakkaan heti ulos.
- Sivusto (WP-lisäosa) kutsuu palvelimelta `POST /api/ingest/portal/*` (Bearer `INGEST_TOKEN`): `login-request`
  (palauttaa kertakäyttöisen tunnisteen, jonka lisäosa lähettää sähköpostilla, 30 min), `login` (istunto 30 pv),
  `logout`, `me`, `holding`, `profile`, `ask`. Tunnisteista tallennetaan vain SHA-256-tiiviste.
- Asiakkaalle EI näytetä hankintahintoja, kuluja, muistiinpanoja, pyyntihintoja, lämpöpisteitä eikä muiden tietoja.
- Sijoitussuunnitelma tallentuu hakutoiveisiin (`buyer_profiles`, `updated_by` NULL = asiakas). *Kysy tästä* luo liidin
  (`source` lomake, `form` oma_salkku) ja seuraavan askeleen "Soita" samalle päivälle.
- Sivuston osoite: `integration_state` `portal.url`, oletus `WP_SITE_URL` + `/oma-salkku/`.

### Testit

```bash
node --experimental-strip-types scripts/test-activecampaign.ts   # AC-synkronointi, fetch jäljitelty
node --experimental-strip-types scripts/test-csv.ts              # CSV-jäsennin ja sarakkeiden kohdistus
node --experimental-strip-types scripts/test-portal.ts           # Oma salkku: tuotto, yhteenveto, syötteet
node --experimental-strip-types scripts/test-import-e2e.ts http://127.0.0.1:5173   # kehityspalvelinta vasten
```

### Tulossa

Meta (liidilomakkeet ja mainoskulut), Google Ads, Google Analytics 4, Search Console ja ChatGPT-mainonta.
Integraatiot-sivulla on kunkin kohdalla selitys siitä, mitä pääsyä ne vaativat ja mitä CRM niistä näyttäisi.

## Vuokrailmoitukset ja vuokralaiset

- **Kohteen Myyntisivulla** laatikko *Vuokrailmoitus* → **Tee vuokrailmoitus**. Ilmoitus avautuu kohteen **Vuokraus**-välilehdelle
  (`/kohteet/:id/vuokraus`). Osoite, koko, huoneet, kerros ja kuvat tulevat kohteelta (muokataan Myyntisivulla), ilmoitukselle
  täytetään vain vuokra, vakuus, vapautuminen, sopimustyyppi, maksut, varustelu, otsikko ja teksti. Pohjaksi vuokra kohteen
  sijoituslaskelmasta ja vakuudeksi 2 kk vuokra.
- Tila: luonnos → haussa → vuokrattu (→ takaisin hakuun) / arkisto. Esikatselu ja **Kopioi teksti** portaaleihin liittämistä varten,
  kunnes suora portaalijulkaisu on käytössä (`rental_listings.portals` varattu sitä varten).
- **Vuokralaiset** omassa taulussaan (`rental_applicants`), eivät liidejä: eivät näy myyntiputkessa, myynnin raporteissa,
  ostajaehdotuksissa, mainosyleisöissä eivätkä ActiveCampaignissa. Jos sama sähköposti tai puhelin on jo henkilönä, vuokralainen
  näkyy myös hänen sivullaan. Kaikki vuokralaiset: **Asiakkaat › Vuokralaiset**; kaikki ilmoitukset: **Kohteet › Vuokrailmoitukset**.
- Sivusto / portaalit: `POST /api/ingest/rentals/inquiry` (Bearer `INGEST_TOKEN`)
  `{ site_ref | site_url | property_id, name, email, phone, message, move_in, household, source: "sivusto"|"vuokraovi"|"oikotie"|"vuokranet"|"sahkoposti"|"muu", external_ref }`.
  Sama `external_ref` tai sama sähköposti samaan kohteeseen 7 päivän sisällä ei tee tuplaa.
- Koodi: `worker/rentals.ts`, `shared/rentals.ts`, `src/views/rentals/`, migraatio `1900_vuokrailmoitukset.sql`.
