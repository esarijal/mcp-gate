import type { Env } from "../../core/types.ts";
import { listKeys, resolveKey, type Keyring } from "../../core/keyring.ts";

export { normalizeLabel } from "../../core/keyring.ts";

/**
 * Akun Buffer dibaca dari secret berawalan BUFFER_KEY_.
 *   BUFFER_KEY_KAWANCERITAMU=xxx  ->  akun "kawanceritamu"
 *   BUFFER_KEY_ESA_RIJAL=yyy      ->  akun "esa_rijal"
 *
 * Alternatif: satu secret BUFFER_ACCOUNTS berisi JSON {"label": "api-key", ...}.
 */
const BUFFER: Keyring = { prefix: "BUFFER_KEY_", jsonVar: "BUFFER_ACCOUNTS", vendor: "Buffer", param: "account" };

export const listAccounts = (env: Env) => listKeys(env, BUFFER);
export const resolveApiKey = (env: Env, account: unknown) => resolveKey(env, BUFFER, account);
