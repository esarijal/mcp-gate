import { UserError } from "./types.ts";

/** Ubah waktu ISO 8601 (boleh dengan offset, mis. +07:00) menjadi UTC. Zona waktu wajib ada. */
export function toUtcIso(value: unknown, field = "dueAt"): string {
  const s = String(value);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(s) || !/(Z|[+-]\d{2}:?\d{2})$/.test(s)) {
    throw new UserError(
      `${field} harus format ISO 8601 lengkap dengan zona waktu, contoh 2026-11-05T19:30:00+07:00.`,
    );
  }
  const d = new Date(s);
  if (Number.isNaN(d.getTime())) throw new UserError(`${field} tidak valid: ${s}`);
  return d.toISOString();
}

/** Seperti toUtcIso, tapi waktunya harus minimal 1 menit di masa depan. */
export function futureUtc(value: unknown, field = "dueAt"): string {
  const iso = toUtcIso(value, field);
  if (new Date(iso).getTime() <= Date.now() + 60_000) {
    throw new UserError(`${field} harus minimal 1 menit di masa depan.`);
  }
  return iso;
}
