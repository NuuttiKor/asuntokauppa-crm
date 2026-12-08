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
npm run db:migrate:local
npm run dev                            # http://localhost:5173
```

## Käyttöönotto Cloudflaressa (kerran)

1. **Tietokanta:** `npx wrangler d1 create asuntokauppa-crm` ja kopioi saatu `database_id`
   tiedostoon `wrangler.jsonc`. Aja sitten `npm run db:migrate:remote`.
2. **Julkaisu:** Cloudflaren hallinnassa *Workers & Pages → Create → Import a repository*,
   valitse tämä repo. Build command `npm run build`, deploy command `npx wrangler deploy`.
   Jokainen `main`-haaraan tuleva muutos julkaistaan automaattisesti.
3. **Oma osoite:** Workerin asetuksista *Domains & Routes → Add custom domain*, esim. `crm.asuntokauppa.com`.
4. **Kirjautuminen:** *Zero Trust → Access → Applications → Add → Self-hosted*, osoitteeksi
   `crm.asuntokauppa.com`. Lisää kirjautumistavaksi Google ja sääntö, joka sallii työntekijöiden
   sähköpostit. Kopioi sovelluksen **Application Audience (AUD) Tag** ja tiimin osoite
   (`<tiimi>.cloudflareaccess.com`) muuttujiin `ACCESS_AUD` ja `ACCESS_TEAM_DOMAIN`
   (Workerin *Settings → Variables*). Jätä polku `/api/ingest/*` Accessin ulkopuolelle
   (oma Bypass-sovellus), jotta WordPress voi lähettää katselukerrat.
5. **Integraatiotunniste:** `npx wrangler secret put INGEST_TOKEN` (pitkä satunnainen merkkijono).
   Sama arvo asetetaan WordPress-lisäosaan.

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
