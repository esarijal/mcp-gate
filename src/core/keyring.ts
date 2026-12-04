import { UserError, type Env } from "./types.ts";

/**
 * Kunci API per label, dibaca dari secret berawalan <PREFIX>, atau satu secret JSON.
 *   BUFFER_KEY_KAWANCERITAMU=xxx  ->  label "kawanceritamu"
 *   TEBAR_KEY_ESA_RIJAL=yyy       ->  label "esa_rijal"
 *   TEBAR_KEYS={"klien_a":"tb_live_..."}
 * Kunci tidak pernah dikembalikan ke klien; hanya labelnya.
 */
export interface Keyring {
  /** Awalan nama secret, mis. "BUFFER_KEY_". */
  prefix: string;
  /** Nama secret JSON alternatif, mis. "BUFFER_ACCOUNTS". */
  jsonVar: string;
  /** Nama layanan untuk pesan error, mis. "Buffer". */
  vendor: string;
  /** Nama parameter tool yang memilih label, untuk pesan error. */
  param: string;
}

const LABEL_RE = /^[a-z0-9_]{1,40}$/;

export function normalizeLabel(label: string): string {
  return label.trim().toLowerCase().replace(/[\s-]+/g, "_");
}

export function listKeys(env: Env, ring: Keyring): Map<string, string> {
  const keys = new Map<string, string>();

  const json = env[ring.jsonVar];
  if (typeof json === "string" && json) {
    let parsed: unknown;
    try {
      parsed = JSON.parse(json);
    } catch {
      throw new UserError("Konfigurasi akun di server tidak valid. Hubungi pemilik gerbang.");
    }
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      for (const [label, key] of Object.entries(parsed as Record<string, unknown>)) {
        const norm = normalizeLabel(label);
        if (typeof key === "string" && key && LABEL_RE.test(norm)) keys.set(norm, key);
      }
    }
  }

  for (const [name, value] of Object.entries(env)) {
    if (!name.startsWith(ring.prefix) || typeof value !== "string" || !value) continue;
    const norm = normalizeLabel(name.slice(ring.prefix.length));
    if (LABEL_RE.test(norm)) keys.set(norm, value);
  }
  return keys;
}

export function resolveKey(env: Env, ring: Keyring, requested: unknown): { label: string; apiKey: string } {
  const keys = listKeys(env, ring);
  if (keys.size === 0) {
    throw new UserError(`Belum ada akun ${ring.vendor} yang dikonfigurasi di gerbang.`);
  }
  const available = [...keys.keys()].join(", ");

  if (requested === undefined || requested === null || requested === "") {
    if (keys.size === 1) {
      const [label, apiKey] = [...keys.entries()][0]!;
      return { label, apiKey };
    }
    throw new UserError(`Parameter "${ring.param}" wajib diisi. Pilihan yang tersedia: ${available}.`);
  }

  const label = normalizeLabel(String(requested));
  const apiKey = keys.get(label);
  if (!apiKey) {
    throw new UserError(`${ring.vendor}: "${ring.param}" tidak ditemukan. Pilihan yang tersedia: ${available}.`);
  }
  return { label, apiKey };
}
