// Google Drive: kohteen Drive-kansion kuvat ja asiakirjat kohdekortille.
// Pääsy palvelutilillä (service account): ylläpitäjä tallentaa avaimen Workerin Secretiksi
// GOOGLE_SERVICE_ACCOUNT_JSON ja jakaa kohteiden Drive-kansion palvelutilin sähköpostille (Lukija).
// Vain lukuoikeus (drive.readonly). Tiedostolista tallennetaan välimuistiin drive_files-tauluun.
import { DOCS_FOLDER, pickPropertyFolder, type DriveFile, type DriveFolderNode } from "../shared/sales";

export type DriveEnv = { DB: D1Database; GOOGLE_SERVICE_ACCOUNT_JSON?: string };

type ServiceAccount = { client_email: string; private_key: string; token_uri?: string };

export function serviceAccount(env: DriveEnv): ServiceAccount | null {
  const raw = env.GOOGLE_SERVICE_ACCOUNT_JSON?.trim();
  if (!raw) return null;
  try {
    const sa = JSON.parse(raw) as ServiceAccount;
    if (!sa.client_email || !sa.private_key) return null;
    return sa;
  } catch {
    return null;
  }
}

const b64url = (data: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

let cached: { email: string; token: string; exp: number } | null = null;

async function accessToken(sa: ServiceAccount): Promise<string> {
  if (cached && cached.email === sa.client_email && cached.exp > Date.now() + 60_000) return cached.token;
  const pem = sa.private_key.replace(/-----[^-]+-----/g, "").replace(/\\n/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(pem), (ch) => ch.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const iat = Math.floor(Date.now() / 1000);
  const tokenUri = sa.token_uri || "https://oauth2.googleapis.com/token";
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({
    iss: sa.client_email, scope: "https://www.googleapis.com/auth/drive.readonly", aud: tokenUri, iat, exp: iat + 3600,
  }))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(unsigned));
  const res = await fetch(tokenUri, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64url(sig)}` }),
  });
  const data = await res.json<{ access_token?: string; expires_in?: number; error_description?: string; error?: string }>().catch(() => ({} as { access_token?: string; expires_in?: number; error_description?: string; error?: string }));
  if (!res.ok || !data.access_token) throw new Error(`Google ei hyväksynyt avainta (${data.error_description ?? data.error ?? res.status}). Tarkista GOOGLE_SERVICE_ACCOUNT_JSON.`);
  cached = { email: sa.client_email, token: data.access_token, exp: Date.now() + (data.expires_in ?? 3600) * 1000 };
  return data.access_token;
}

type GFile = { id: string; name: string; mimeType: string; size?: string; modifiedTime?: string; webViewLink?: string; hasThumbnail?: boolean; thumbnailLink?: string };

async function gget<T>(token: string, path: string, params: Record<string, string>): Promise<T> {
  const url = `https://www.googleapis.com/drive/v3/${path}?${new URLSearchParams({ supportsAllDrives: "true", ...params })}`;
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}` } });
  if (res.status === 404) throw new Error("Kansiota ei löytynyt tai sitä ei ole jaettu CRM:lle. Jaa kansio palvelutilin osoitteelle.");
  if (res.status === 403) {
    const t = await res.text();
    if (/has not been used|is disabled/i.test(t)) throw new Error("Google Drive API ei ole päällä Google Cloud -projektissa. Ota se käyttöön (ohje Asetukset-osiossa).");
    throw new Error("Ei oikeutta kansioon. Jaa kansio palvelutilin osoitteelle.");
  }
  if (!res.ok) throw new Error(`Drive vastasi virheellä ${res.status}`);
  return res.json<T>();
}

const FOLDER = "application/vnd.google-apps.folder";
const isDocsFolder = (name: string) => name.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim() === DOCS_FOLDER;

/** Listaa kansion tiedostot kahden alikansiotason syvyyteen, "asiakirjat"-kansion alla neljään
 *  tasoon asti (esim. Hannikaisenkatu 24 / asiakirjat / PTS / 2024). Enintään 600 tiedostoa. */
export async function listFolder(env: DriveEnv, folderId: string): Promise<DriveFile[]> {
  const sa = serviceAccount(env);
  if (!sa) throw new Error("Google-pääsyä ei ole asetettu");
  const token = await accessToken(sa);
  const out: DriveFile[] = [];
  const queue: { id: string; path: string; depth: number; docs: boolean }[] = [{ id: folderId, path: "", depth: 0, docs: false }];
  while (queue.length && out.length < 600) {
    const dir = queue.shift()!;
    let pageToken: string | undefined;
    do {
      const data = await gget<{ files: GFile[]; nextPageToken?: string }>(token, "files", {
        q: `'${dir.id}' in parents and trashed = false`,
        fields: "nextPageToken, files(id, name, mimeType, size, modifiedTime, webViewLink, hasThumbnail)",
        pageSize: "200",
        includeItemsFromAllDrives: "true",
        orderBy: "folder,name",
        ...(pageToken ? { pageToken } : {}),
      });
      for (const f of data.files ?? []) {
        if (f.mimeType === FOLDER) {
          const docs = dir.docs || isDocsFolder(f.name);
          if (dir.depth < (docs ? 4 : 2)) queue.push({ id: f.id, path: dir.path ? `${dir.path} / ${f.name}` : f.name, depth: dir.depth + 1, docs });
          continue;
        }
        if (f.mimeType === "application/vnd.google-apps.shortcut") continue;
        out.push({
          file_id: f.id, name: f.name, mime_type: f.mimeType, size: f.size ? Number(f.size) : null,
          modified_at: f.modifiedTime ?? null, folder: dir.path || null, web_url: f.webViewLink ?? null,
          has_thumbnail: f.hasThumbnail ? 1 : 0,
        });
      }
      pageToken = data.nextPageToken;
    } while (pageToken && out.length < 600);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Pääkansio: kohteiden kansiot haetaan osoitteella, kuten sivuston WP-lisäosa tekee
// ---------------------------------------------------------------------------

const ROOT_KEY = "drive.root_folder";
const TREE_KEY = "drive.root_tree";
const TREE_TTL = 30 * 60_000;

export async function getRootFolder(db: D1Database): Promise<string | null> {
  const r = await db.prepare("SELECT value FROM integration_state WHERE key = ?").bind(ROOT_KEY).first<{ value: string }>();
  return r?.value || null;
}

export async function setRootFolder(db: D1Database, folderId: string | null) {
  const now = new Date().toISOString();
  await db.prepare("DELETE FROM integration_state WHERE key = ?").bind(TREE_KEY).run();
  if (!folderId) { await db.prepare("DELETE FROM integration_state WHERE key = ?").bind(ROOT_KEY).run(); return; }
  await db.prepare("INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(ROOT_KEY, folderId, now).run();
}

/** Alikansiot useammalle kansiolle kerralla (yksi Drive-kysely 30 kansiota kohden). */
async function childFolders(token: string, parents: string[]): Promise<{ id: string; name: string; parent: string }[]> {
  const out: { id: string; name: string; parent: string }[] = [];
  for (let i = 0; i < parents.length; i += 30) {
    const chunk = parents.slice(i, i + 30);
    let pageToken: string | undefined;
    do {
      const data = await gget<{ files: (GFile & { parents?: string[] })[]; nextPageToken?: string }>(token, "files", {
        q: `mimeType = '${FOLDER}' and trashed = false and (${chunk.map((p) => `'${p}' in parents`).join(" or ")})`,
        fields: "nextPageToken, files(id, name, parents)",
        pageSize: "1000",
        includeItemsFromAllDrives: "true",
        ...(pageToken ? { pageToken } : {}),
      });
      for (const f of data.files ?? []) {
        const parent = (f.parents ?? []).find((p) => chunk.includes(p)) ?? chunk[0];
        out.push({ id: f.id, name: f.name, parent });
      }
      pageToken = data.nextPageToken;
    } while (pageToken);
  }
  return out;
}

/** Pääkansion kaksi ylintä kansiotasoa (taloyhtiöt ja asunnot) välimuistissa 30 min (fresh: 2 min). */
export async function rootTree(env: DriveEnv, rootId: string, fresh = false): Promise<DriveFolderNode[]> {
  const db = env.DB;
  {
    const c = await db.prepare("SELECT value, updated_at FROM integration_state WHERE key = ?").bind(TREE_KEY).first<{ value: string; updated_at: string }>();
    if (c && Date.now() - Date.parse(c.updated_at) < (fresh ? 2 * 60_000 : TREE_TTL)) {
      try {
        const v = JSON.parse(c.value) as { root: string; folders: DriveFolderNode[] };
        if (v.root === rootId) return v.folders;
      } catch { /* haetaan uudelleen */ }
    }
  }
  const sa = serviceAccount(env);
  if (!sa) throw new Error("Google-pääsyä ei ole asetettu");
  const token = await accessToken(sa);
  await gget<GFile>(token, `files/${encodeURIComponent(rootId)}`, { fields: "id, name" }); // selkeä virhe, jos pääkansiota ei ole jaettu
  const l1 = await childFolders(token, [rootId]);
  const l2 = await childFolders(token, l1.map((f) => f.id));
  const folders: DriveFolderNode[] = [
    ...l1.map((f) => ({ ...f, level: 1 as const })),
    ...l2.map((f) => ({ ...f, level: 2 as const })),
  ];
  await db.prepare("INSERT INTO integration_state (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at")
    .bind(TREE_KEY, JSON.stringify({ root: rootId, folders }), new Date().toISOString()).run();
  return folders;
}

/** Etsi kohteen kansio pääkansiosta osoitteella. Palauttaa kansion tai null. */
export async function findPropertyFolder(env: DriveEnv, address: string): Promise<DriveFolderNode | null> {
  const root = await getRootFolder(env.DB);
  if (!root || !address.trim()) return null;
  let found = pickPropertyFolder(await rootTree(env, root), address);
  if (!found) found = pickPropertyFolder(await rootTree(env, root, true), address); // uusi kansio, välimuisti vanha
  return found;
}

/** Päivitä kohteen tiedostolista välimuistiin. Palauttaa virheen tekstinä, ei heitä. */
export async function syncProperty(env: DriveEnv, propertyId: number, folderId: string | null): Promise<string | null> {
  const db = env.DB;
  const now = new Date().toISOString();
  if (!folderId) {
    await db.prepare("INSERT INTO drive_sync (property_id, folder_id, synced_at, error) VALUES (?, NULL, ?, NULL) ON CONFLICT(property_id) DO UPDATE SET folder_id = NULL, synced_at = excluded.synced_at, error = NULL")
      .bind(propertyId, now).run();
    await db.prepare("DELETE FROM drive_files WHERE property_id = ?").bind(propertyId).run();
    return null;
  }
  try {
    const files = await listFolder(env, folderId);
    const stmts = [db.prepare("DELETE FROM drive_files WHERE property_id = ?").bind(propertyId)];
    for (const f of files) {
      stmts.push(db.prepare(
        "INSERT OR REPLACE INTO drive_files (property_id, file_id, name, mime_type, size, modified_at, folder, web_url, has_thumbnail) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).bind(propertyId, f.file_id, f.name, f.mime_type, f.size, f.modified_at, f.folder, f.web_url, f.has_thumbnail));
    }
    stmts.push(db.prepare(
      "INSERT INTO drive_sync (property_id, folder_id, synced_at, error) VALUES (?, ?, ?, NULL) ON CONFLICT(property_id) DO UPDATE SET folder_id = excluded.folder_id, synced_at = excluded.synced_at, error = NULL",
    ).bind(propertyId, folderId, now));
    for (let i = 0; i < stmts.length; i += 90) await db.batch(stmts.slice(i, i + 90));
    return null;
  } catch (e) {
    const msg = (e as Error).message;
    await db.prepare(
      "INSERT INTO drive_sync (property_id, folder_id, synced_at, error) VALUES (?, ?, ?, ?) ON CONFLICT(property_id) DO UPDATE SET folder_id = excluded.folder_id, synced_at = excluded.synced_at, error = excluded.error",
    ).bind(propertyId, folderId, now, msg).run();
    return msg;
  }
}

/** Esikatselukuva tai koko kuva Drivesta välitettynä (selain ei pääse suoraan yksityiseen tiedostoon). */
export async function fileResponse(env: DriveEnv, fileId: string, mode: "thumb" | "content"): Promise<Response> {
  const sa = serviceAccount(env);
  if (!sa) return new Response("Google-pääsyä ei ole asetettu", { status: 503 });
  const token = await accessToken(sa);
  let upstream: Response;
  if (mode === "thumb") {
    const meta = await gget<GFile>(token, `files/${encodeURIComponent(fileId)}`, { fields: "thumbnailLink, mimeType" }).catch(() => null);
    if (!meta?.thumbnailLink) return new Response("Ei esikatselukuvaa", { status: 404 });
    upstream = await fetch(meta.thumbnailLink.replace(/=s\d+$/, "=s640"), { headers: { authorization: `Bearer ${token}` } });
  } else {
    upstream = await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`, {
      headers: { authorization: `Bearer ${token}` },
    });
  }
  if (!upstream.ok || !upstream.body) return new Response("Tiedostoa ei saatu", { status: upstream.status === 404 ? 404 : 502 });
  const type = upstream.headers.get("content-type") ?? "application/octet-stream";
  // Vain kuvat ja PDF:t näytetään CRM:n osoitteessa; muut avataan Drivessä.
  if (!/^image\/(jpeg|png|webp|gif|heic|heif)|^application\/pdf/i.test(type)) return new Response("Avaa tiedosto Drivessä", { status: 415 });
  const headers = new Headers();
  headers.set("content-type", type);
  headers.set("content-security-policy", "sandbox; default-src 'none'; img-src 'self' data:");
  const len = upstream.headers.get("content-length");
  if (len) headers.set("content-length", len);
  headers.set("cache-control", "private, max-age=3600");
  headers.set("x-content-type-options", "nosniff");
  return new Response(upstream.body, { headers });
}
