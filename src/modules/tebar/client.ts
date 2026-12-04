import { UserError } from "../../core/types.ts";

/** Klien REST minimal untuk API Tebar (https://docs.tebar.app/api). */
export const TEBAR_API_URL = "https://api.tebar.app";
const TIMEOUT_MS = 20_000;
const MAX_ERROR_LEN = 300;

/** Error dari Tebar beserta kode stabilnya (mis. profile_not_found), agar bisa dicek di kode. */
export class TebarError extends UserError {
  constructor(
    message: string,
    readonly code: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export interface TebarRequest {
  method?: "GET" | "POST" | "PATCH" | "DELETE";
  /** Path tetap di kode, mis. "/v1/posts". ID dari pengguna disisipkan lewat seg(). */
  path: string;
  query?: Record<string, string | number | undefined>;
  body?: unknown;
  /** Nilai header Tebar-Profile: ID atau external_id workspace. */
  profile?: string;
  idempotencyKey?: string;
}

/** Satu segmen path yang aman dari pengguna (ID sudah divalidasi pola, ini lapisan kedua). */
export const seg = (value: unknown) => encodeURIComponent(String(value));

export async function tebarApi<T = Record<string, unknown>>(apiKey: string, req: TebarRequest): Promise<T> {
  const url = new URL(req.path, TEBAR_API_URL);
  for (const [k, v] of Object.entries(req.query ?? {})) {
    if (v !== undefined && v !== "") url.searchParams.set(k, String(v));
  }
  const headers: Record<string, string> = {
    authorization: `Bearer ${apiKey}`,
    accept: "application/json",
  };
  if (req.body !== undefined) headers["content-type"] = "application/json";
  if (req.profile) headers["tebar-profile"] = req.profile;
  if (req.idempotencyKey) headers["idempotency-key"] = req.idempotencyKey;

  let res: Response;
  try {
    res = await fetch(url.toString(), {
      method: req.method ?? "GET",
      headers,
      ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // Workers tidak mendukung redirect "error"; pakai "manual" lalu tolak 3xx di bawah
      // supaya API key tidak pernah ikut terkirim ke host lain.
      redirect: "manual",
    });
  } catch (err) {
    const timedOut = err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError");
    throw new UserError(timedOut ? "Tebar tidak merespons (timeout). Coba lagi." : "Tidak bisa menghubungi Tebar.");
  }

  if (res.status >= 300 && res.status < 400) {
    throw new UserError(`Tebar membalas dengan redirect (HTTP ${res.status}) yang tidak diikuti.`);
  }

  let body: unknown = null;
  const text = await res.text();
  if (text) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }

  if (!res.ok) throw toError(res, body);
  if (body === null && res.status !== 202 && res.status !== 204) {
    throw new UserError(`Balasan Tebar tidak bisa dibaca (HTTP ${res.status}).`);
  }
  return (body ?? {}) as T;
}

function toError(res: Response, body: unknown): TebarError {
  const err = (body as { error?: { code?: unknown; message?: unknown; details?: unknown } } | null)?.error;
  const code = typeof err?.code === "string" ? err.code.slice(0, 64) : "";
  const message = typeof err?.message === "string" ? err.message : "";
  const clip = (s: string) => s.slice(0, MAX_ERROR_LEN);

  if (res.status === 401) {
    return new TebarError("Tebar menolak API key untuk koneksi ini (401). Periksa atau buat ulang API key-nya.", code, 401);
  }
  if (code === "insufficient_scope") {
    return new TebarError("API key Tebar ini hanya punya akses baca. Buat key baca-tulis untuk memposting.", code, 403);
  }
  if (res.status === 429) {
    const retry = res.headers.get("retry-after");
    return new TebarError(
      `Batas request Tebar tercapai (429).${retry ? ` Coba lagi dalam ${clip(retry)} detik.` : ""} ` +
        "Semua key dan koneksi MCP di satu akun Tebar berbagi kuota yang sama.",
      code,
      429,
    );
  }
  const part = (err?.details as { thread_part?: unknown } | undefined)?.thread_part;
  const where = typeof part === "number" ? ` (bagian utas ke-${part})` : "";
  const detail = [code, message].filter(Boolean).join(": ");
  return new TebarError(
    clip(detail ? `Tebar mengembalikan error${where}: ${detail}` : `Permintaan ke Tebar gagal (HTTP ${res.status}).`),
    code,
    res.status,
  );
}
