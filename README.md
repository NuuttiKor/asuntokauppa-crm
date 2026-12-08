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
- **Tiimi**: roolit johto / markkinointi / myynti. Ensimmäinen kirjautuja on ylläpitäjä.
- **Pikanäppäimet**: `⌘K` haku ja komennot, `C` uusi tehtävä, `G` + `H/T/K/A` siirtyminen.
- **Mobiili**: alapalkki, pikalisäyspainike, voi lisätä kotinäytölle sovelluksena.

## Kehitys omalla koneella

```bash
npm install
cp .dev.vars.example .dev.vars        # DEV_USER_EMAIL ohittaa kirjautumisen paikallisesti
npm run dev                            # http://localhost:5173
```

## Käyttöönotto Cloudflaressa (kerran)

Komentoriviä ei tarvita: tietokanta luodaan ensimmäisessä julkaisussa ja taulut päivittyvät automaattisesti.

1. **Julkaisu GitHubista:** *Workers & Pages → Create → Import a repository* → valitse `asuntokauppa-crm`.
   Build command `npm run build`, deploy command `npx wrangler deploy`. Jokainen `main`-haaraan
   yhdistetty muutos julkaistaan automaattisesti.
2. **Oma osoite:** Workerin *Settings → Domains & Routes → Add → Custom domain* → `crm.asuntokauppa.com`.
3. **Kirjautuminen:** *Zero Trust → Settings → Authentication → Login methods → Add → Google*.
   Sitten *Zero Trust → Access → Applications → Add → Self-hosted*, osoite `crm.asuntokauppa.com`,
   sääntö *Allow* + työntekijöiden sähköpostit. Lisää toinen sovellus polulle
   `crm.asuntokauppa.com/api/ingest` säännöllä *Bypass / Everyone*, jotta WordPress pääsee lähettämään tietoja.
4. **Asetukset Workeriin:** *Settings → Variables and Secrets*:
   - `ACCESS_TEAM_DOMAIN` = tiimin osoite, esim. `asuntokauppa.cloudflareaccess.com` (Zero Trust → Settings)
   - `ACCESS_AUD` = Access-sovelluksen *Application Audience (AUD) Tag*
   - `INGEST_TOKEN` (tyyppi *Secret*) = pitkä satunnainen merkkijono, sama arvo myöhemmin WordPressiin
5. **Ensimmäinen kirjautuminen:** avaa `crm.asuntokauppa.com`. Ensimmäinen kirjautuja saa ylläpitäjän oikeudet.
   Kun muut kirjautuvat, aseta heidän roolinsa Tiimi-sivulla.

## Katselukertojen lähettäminen

WordPress-lisäosa ilmoittaa kohdesivun katselut:

```
POST https://crm.asuntokauppa.com/api/ingest/view
Authorization: Bearer <INGEST_TOKEN>
Content-Type: application/json

{ "site_ref": "<kohteen sivustotunniste>", "views": 1 }
```

`site_ref` asetetaan kohteelle CRM:ssä (kenttä *Sivustotunniste*). Vaihtoehtoisesti voi lähettää `site_url`.

## Tietojen tuonti

`POST /api/import/properties` (vain ylläpitäjä) ottaa vastaan `{ "source": "sheets", "rows": [...] }`.
Rivin `source_ref` estää saman rivin tuomisen kahdesti.
