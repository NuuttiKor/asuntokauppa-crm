// Integraatioiden pienet apufunktiot.

/** Normalisoi suomalaisen puhelinnumeron muotoon +358… Palauttaa null, jos numero ei näytä numerolta. */
export function normalizePhone(raw: unknown): string | null {
  if (raw == null) return null;
  let s = String(raw).trim().replace(/[\s\-().\/]/g, "");
  if (!s) return null;
  if (s.startsWith("00")) s = "+" + s.slice(2);
  else if (s.startsWith("358") && s.length >= 11) s = "+" + s;
  else if (s.startsWith("0")) s = "+358" + s.slice(1);
  else if (!s.startsWith("+")) s = "+358" + s;
  if (!/^\+\d{7,15}$/.test(s)) return null;
  return s;
}

export function normalizeEmail(raw: unknown): string | null {
  if (raw == null) return null;
  const s = String(raw).trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

/** Vakioaikainen merkkijonovertailu salaisuuksille. */
export function safeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}
