// Pieni RFC 4180 -yhteensopiva CSV-jäsennin selaimeen.
// Tukee lainausmerkeissä olevia rivinvaihtoja ja erottimia, tuplattuja lainausmerkkejä (""),
// CRLF/LF/CR-rivinvaihtoja, BOM-merkkiä sekä erottimen automaattista tunnistusta (; , tai sarkain).

export interface ParsedCsv {
  headers: string[];
  rows: string[][];
  delimiter: string;
}

const CANDIDATES = [",", ";", "\t"];

/** Arvaa erottimen laskemalla ehdokkaat lainausmerkkien ulkopuolelta ensimmäisiltä riveiltä. */
export function detectDelimiter(text: string): string {
  const counts: Record<string, number[]> = { ",": [0], ";": [0], "\t": [0] };
  let inQuotes = false;
  let line = 0;
  for (let i = 0; i < text.length && line < 10; i++) {
    const ch = text[i];
    if (ch === '"') inQuotes = !inQuotes;
    else if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      line++;
      for (const d of CANDIDATES) counts[d][line] = 0;
    } else if (!inQuotes && ch in counts) counts[ch][line]++;
  }
  // Paras erotin esiintyy otsikkorivillä ja mahdollisimman tasaisesti joka rivillä.
  let best = ",";
  let bestScore = -1;
  for (const d of CANDIDATES) {
    const c = counts[d].filter((_, i) => i <= line);
    const first = c[0];
    if (!first) continue;
    const consistent = c.filter((n) => n === first).length;
    const score = consistent * 1000 + first;
    if (score > bestScore) { bestScore = score; best = d; }
  }
  return best;
}

export function parseCsv(input: string, delimiter?: string): ParsedCsv {
  const text = input.replace(/^﻿/, "");
  const d = delimiter ?? detectDelimiter(text);
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') { field += '"'; i += 2; continue; }
        inQuotes = false; i++; continue;
      }
      field += ch; i++; continue;
    }
    if (ch === '"' && field === "") { inQuotes = true; i++; continue; }
    if (ch === d) { row.push(field); field = ""; i++; continue; }
    if (ch === "\r" || ch === "\n") {
      row.push(field); field = "";
      rows.push(row); row = [];
      if (ch === "\r" && text[i + 1] === "\n") i++;
      i++; continue;
    }
    field += ch; i++;
  }
  if (field !== "" || row.length) { row.push(field); rows.push(row); }

  // Tyhjät rivit pois (esim. tiedoston lopun rivinvaihto)
  const nonEmpty = rows.filter((r) => r.some((c) => c.trim() !== ""));
  const headers = (nonEmpty.shift() ?? []).map((h, idx) => h.trim() || `Sarake ${idx + 1}`);
  const width = headers.length;
  const body = nonEmpty.map((r) => {
    const out = r.slice(0, Math.max(width, r.length));
    while (out.length < width) out.push("");
    return out;
  });
  return { headers, rows: body, delimiter: d };
}

/** Lukee tiedoston tekstiksi: UTF-8, ja jos merkit hajoavat (Excelin vanha muoto), Windows-1252. */
export async function readCsvFile(file: File): Promise<string> {
  const buf = await file.arrayBuffer();
  const utf8 = new TextDecoder("utf-8").decode(buf);
  if (!utf8.includes("�")) return utf8;
  return new TextDecoder("windows-1252").decode(buf);
}
