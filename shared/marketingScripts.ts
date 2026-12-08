// Valmiit skriptit, jotka Integraatiot-sivu täyttää CRM:n osoitteella ja skriptiavaimella.
// Käyttäjä kopioi ne Google Adsiin (Työkalut → Joukkotoiminnot → Skriptit) ja Google Apps Scriptiin.
// Skriptit lähettävät tiedot CRM:ään, joten Googlen kehittäjätunnuksia tai palvelutilejä ei tarvita.

/** Google Ads -skripti: kampanjoiden päiväluvut, laskeutumissivut ja hakusanat 90 päivältä. Ajastetaan päivittäin. */
export function googleAdsScript(crmUrl: string, key: string) {
  return `// Asuntokauppa CRM: Google Ads -kampanjoiden luvut CRM:ään.
// Ajastus: Tiheys "Päivittäin". Älä jaa tätä skriptiä: siinä on CRM:n avain.
var CRM_URL = '${crmUrl}';
var CRM_KEY = '${key}';
var DAYS = 90;

function pvm(daysAgo) {
  var tz = AdsApp.currentAccount().getTimeZone();
  return Utilities.formatDate(new Date(Date.now() - daysAgo * 86400000), tz, 'yyyy-MM-dd');
}

function main() {
  var body = { platform: 'google_ads', campaigns: [], stats: [], terms: [] };
  try {
    var range = "segments.date BETWEEN '" + pvm(DAYS) + "' AND '" + pvm(0) + "'";
    var seen = {};
    var rows = AdsApp.search(
      'SELECT campaign.id, campaign.name, campaign.status, segments.date, metrics.cost_micros, ' +
      'metrics.impressions, metrics.clicks, metrics.conversions FROM campaign WHERE ' + range);
    while (rows.hasNext()) {
      var r = rows.next();
      var id = String(r.campaign.id);
      if (!seen[id]) {
        seen[id] = { id: id, name: r.campaign.name, status: String(r.campaign.status).toLowerCase() };
        body.campaigns.push(seen[id]);
      }
      body.stats.push({
        campaign_id: id, date: r.segments.date,
        spend: Number(r.metrics.costMicros || 0) / 1000000,
        impressions: Number(r.metrics.impressions || 0),
        clicks: Number(r.metrics.clicks || 0),
        conversions: Number(r.metrics.conversions || 0)
      });
    }
    // Laskeutumissivu kertoo CRM:lle, minkä kohteen kampanja on.
    var ads = AdsApp.search(
      "SELECT campaign.id, ad_group_ad.ad.final_urls FROM ad_group_ad " +
      "WHERE campaign.status = 'ENABLED' AND ad_group_ad.status = 'ENABLED'");
    while (ads.hasNext()) {
      var a = ads.next();
      var c = seen[String(a.campaign.id)];
      var urls = a.adGroupAd && a.adGroupAd.ad && a.adGroupAd.ad.finalUrls;
      if (c && !c.landing_url && urls && urls.length) c.landing_url = urls[0];
    }
    var terms = AdsApp.search(
      'SELECT campaign.id, search_term_view.search_term, metrics.clicks, metrics.impressions, metrics.cost_micros ' +
      'FROM search_term_view WHERE segments.date DURING LAST_30_DAYS AND metrics.impressions > 0 ' +
      'ORDER BY metrics.clicks DESC LIMIT 3000');
    while (terms.hasNext()) {
      var t = terms.next();
      body.terms.push({
        campaign_id: String(t.campaign.id), term: t.searchTermView.searchTerm,
        clicks: Number(t.metrics.clicks || 0), impressions: Number(t.metrics.impressions || 0),
        cost: Number(t.metrics.costMicros || 0) / 1000000
      });
    }
  } catch (e) {
    body = { platform: 'google_ads', error: 'Google Ads -skripti: ' + (e && e.message ? e.message : e) };
  }
  var res = UrlFetchApp.fetch(CRM_URL + '/api/ingest/mdata/ads', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + CRM_KEY }, payload: JSON.stringify(body)
  });
  Logger.log('CRM vastasi ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 300));
  if (res.getResponseCode() !== 200) throw new Error('CRM ei ottanut tietoja vastaan (HTTP ' + res.getResponseCode() + ')');
}
`;
}

/** Apps Scriptin manifesti (appsscript.json): Analyticsin palvelut ja tarvittavat oikeudet. */
export const APPS_SCRIPT_MANIFEST = `{
  "timeZone": "Europe/Helsinki",
  "runtimeVersion": "V8",
  "exceptionLogging": "STACKDRIVER",
  "dependencies": {
    "enabledAdvancedServices": [
      { "userSymbol": "AnalyticsData", "serviceId": "analyticsdata", "version": "v1beta" },
      { "userSymbol": "AnalyticsAdmin", "serviceId": "analyticsadmin", "version": "v1beta" }
    ]
  },
  "oauthScopes": [
    "https://www.googleapis.com/auth/analytics.readonly",
    "https://www.googleapis.com/auth/webmasters.readonly",
    "https://www.googleapis.com/auth/script.external_request",
    "https://www.googleapis.com/auth/script.scriptapp"
  ]
}
`;

/** Google Apps Script: GA4:n kävijät ja Search Consolen haut kohdesivuittain. Aja kerran funktio asenna. */
export function googleAppsScript(crmUrl: string, key: string) {
  return `// Asuntokauppa CRM: Google Analytics 4 ja Search Console CRM:ään.
// Aja kerran funktio "asenna" (valitse se yläpalkista ja paina Suorita). Sen jälkeen tiedot päivittyvät joka aamu.
// Älä jaa tätä skriptiä: siinä on CRM:n avain.
var CRM_URL = '${crmUrl}';
var CRM_KEY = '${key}';
// Jätä tyhjäksi, niin skripti etsii ne itse. Täytä vain, jos kortti CRM:ssä pyytää.
var GA4_PROPERTY_ID = '';      // esim. '123456789'
var SEARCH_CONSOLE_SITE = '';  // esim. 'sc-domain:asuntokauppa.com' tai 'https://asuntokauppa.com/'

function asenna() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'paivita') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('paivita').timeBased().everyDays(1).atHour(6).create();
  paivita();
}

function crm(path, body) {
  var opt = { muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + CRM_KEY } };
  if (body) { opt.method = 'post'; opt.contentType = 'application/json'; opt.payload = JSON.stringify(body); }
  var res = UrlFetchApp.fetch(CRM_URL + path, opt);
  if (res.getResponseCode() !== 200) throw new Error('CRM vastasi HTTP ' + res.getResponseCode() + ': ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText());
}

function polku(url) {
  var s = String(url || '').replace(/^[a-z]+:\\/\\/[^\\/?#]*/i, '').split(/[?#]/)[0];
  try { s = decodeURIComponent(s); } catch (e) {}
  s = s.toLowerCase().replace(/\\/+$/, '');
  return s || '/';
}

function pvm(daysAgo) {
  return Utilities.formatDate(new Date(Date.now() - daysAgo * 86400000), 'Europe/Helsinki', 'yyyy-MM-dd');
}

function paivita() {
  var props = PropertiesService.getScriptProperties();
  var days = props.getProperty('ok') ? 10 : 90;
  var conf = crm('/api/ingest/mdata/config');
  var kohde = {};
  conf.paths.forEach(function (p) { kohde[p] = true; });
  var body = { errors: {} };
  try { body.ga = haeGa(days, kohde); } catch (e) { body.errors.ga = 'Google Analytics: ' + (e.message || e); }
  try { body.gsc = haeGsc(days, kohde, conf.site); } catch (e) { body.errors.gsc = 'Search Console: ' + (e.message || e); }
  var r = crm('/api/ingest/mdata/web', body);
  Logger.log('CRM: ' + JSON.stringify(r) + (body.errors.ga ? ' | ' + body.errors.ga : '') + (body.errors.gsc ? ' | ' + body.errors.gsc : ''));
  if (!body.errors.ga && !body.errors.gsc) props.setProperty('ok', '1');
}

// --- Google Analytics 4 -------------------------------------------------------

function gaKiinteisto() {
  if (GA4_PROPERTY_ID) return 'properties/' + GA4_PROPERTY_ID;
  var list = [];
  var token;
  do {
    var page = AnalyticsAdmin.AccountSummaries.list({ pageSize: 200, pageToken: token });
    (page.accountSummaries || []).forEach(function (a) {
      (a.propertySummaries || []).forEach(function (p) { list.push(p); });
    });
    token = page.nextPageToken;
  } while (token);
  if (!list.length) throw new Error('Tällä Google-tunnuksella ei näy yhtään GA4-kiinteistöä');
  var hit = list.filter(function (p) { return /asuntokauppa/i.test(p.displayName); });
  if (hit.length === 1 || (hit.length && list.length > 1)) return hit[0].property;
  if (list.length === 1) return list[0].property;
  throw new Error('Useita GA4-kiinteistöjä. Kirjoita oikea tunnus kohtaan GA4_PROPERTY_ID: ' +
    list.map(function (p) { return p.displayName + ' = ' + p.property.replace('properties/', ''); }).join(', '));
}

function gaRaportti(property, days, dims, max) {
  var out = [], offset = 0, r;
  do {
    r = AnalyticsData.Properties.runReport({
      dateRanges: [{ startDate: days + 'daysAgo', endDate: 'today' }],
      dimensions: dims.map(function (n) { return { name: n }; }),
      metrics: [{ name: 'totalUsers' }, { name: 'sessions' }, { name: 'screenPageViews' }],
      limit: 10000, offset: offset
    }, property);
    (r.rows || []).forEach(function (row) { out.push(row); });
    offset += 10000;
  } while ((r.rowCount || 0) > offset && offset < max);
  return out;
}

function haeGa(days, kohde) {
  var property = gaKiinteisto();
  var luku = function (row, i) { return Number(row.metricValues[i].value || 0); };
  var site = gaRaportti(property, days, ['date', 'sessionDefaultChannelGroup'], 20000).map(function (row) {
    return { date: row.dimensionValues[0].value, source: row.dimensionValues[1].value, users: luku(row, 0), sessions: luku(row, 1), pageviews: luku(row, 2) };
  });
  var pages = [];
  gaRaportti(property, days, ['date', 'pagePath', 'sessionDefaultChannelGroup'], 200000).forEach(function (row) {
    var path = polku(row.dimensionValues[1].value);
    if (!kohde[path]) return;
    pages.push({ date: row.dimensionValues[0].value, path: path, source: row.dimensionValues[2].value, users: luku(row, 0), sessions: luku(row, 1), pageviews: luku(row, 2) });
  });
  return { property: property, site: site, pages: pages };
}

// --- Search Console ----------------------------------------------------------

function gscKysely(site, body) {
  var res = UrlFetchApp.fetch('https://www.googleapis.com/webmasters/v3/sites/' + encodeURIComponent(site) + '/searchAnalytics/query', {
    method: 'post', contentType: 'application/json', muteHttpExceptions: true,
    headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }, payload: JSON.stringify(body)
  });
  var j = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() !== 200) throw new Error((j.error && j.error.message) || ('HTTP ' + res.getResponseCode()));
  return j.rows || [];
}

function gscSivusto(siteUrl) {
  if (SEARCH_CONSOLE_SITE) return SEARCH_CONSOLE_SITE;
  var res = UrlFetchApp.fetch('https://www.googleapis.com/webmasters/v3/sites', {
    muteHttpExceptions: true, headers: { Authorization: 'Bearer ' + ScriptApp.getOAuthToken() }
  });
  var j = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() !== 200) throw new Error((j.error && j.error.message) || ('HTTP ' + res.getResponseCode()));
  var host = String(siteUrl || 'asuntokauppa.com').replace(/^https?:\\/\\//, '').replace(/^www\\./, '').replace(/\\/.*$/, '');
  var sites = (j.siteEntry || []).filter(function (s) { return s.permissionLevel !== 'siteUnverifiedUser' && s.siteUrl.indexOf(host) >= 0; });
  if (!sites.length) throw new Error('Search Consolessa ei näy sivustoa ' + host + ' tällä Google-tunnuksella');
  var dom = sites.filter(function (s) { return s.siteUrl.indexOf('sc-domain:') === 0; });
  return (dom[0] || sites[0]).siteUrl;
}

function haeGsc(days, kohde, siteUrl) {
  var site = gscSivusto(siteUrl);
  var start = pvm(days), end = pvm(1), qStart = pvm(28);
  var only = function (rows, i) { return rows.filter(function (r) { return kohde[polku(r.keys[i])]; }); };
  var daily = gscKysely(site, { startDate: start, endDate: end, dimensions: ['date'], rowLimit: 1000 });
  var pagesDaily = only(gscKysely(site, { startDate: start, endDate: end, dimensions: ['date', 'page'], rowLimit: 25000 }), 1);
  var queries = gscKysely(site, { startDate: qStart, endDate: end, dimensions: ['query'], rowLimit: 200 });
  var pageQueries = only(gscKysely(site, { startDate: qStart, endDate: end, dimensions: ['page', 'query'], rowLimit: 25000 }), 0);
  var row = function (r, extra) {
    var o = { clicks: r.clicks, impressions: r.impressions, position: r.position };
    for (var k in extra) o[k] = extra[k];
    return o;
  };
  return {
    site: site, from: qStart, to: end,
    site_daily: daily.map(function (r) { return row(r, { date: r.keys[0] }); }),
    pages_daily: pagesDaily.map(function (r) { return row(r, { date: r.keys[0], page: r.keys[1] }); }),
    site_queries: queries.map(function (r) { return row(r, { query: r.keys[0] }); }),
    page_queries: pageQueries.map(function (r) { return row(r, { page: r.keys[0], query: r.keys[1] }); })
  };
}
`;
}
