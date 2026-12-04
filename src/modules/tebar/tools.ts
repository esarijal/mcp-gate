import { UserError, ok, type Env, type JsonSchema, type Tool } from "../../core/types.ts";
import { listKeys, resolveKey, type Keyring } from "../../core/keyring.ts";
import { futureUtc, toUtcIso } from "../../core/time.ts";
import { TebarError, seg, tebarApi } from "./client.ts";

/**
 * Tebar (https://tebar.app) lewat REST API v1.
 *
 * Dua lapis "multi":
 *  - connection: satu API key Tebar per label (TEBAR_KEY_<LABEL>), jadi bisa beberapa akun Tebar sekaligus.
 *  - workspace: di dalam satu akun Tebar ada beberapa workspace (di API disebut "profile").
 *    Owner key bisa menjangkau semuanya lewat header Tebar-Profile; profile key terkunci di satu workspace.
 */
export const TEBAR: Keyring = { prefix: "TEBAR_KEY_", jsonVar: "TEBAR_KEYS", vendor: "Tebar", param: "connection" };

// ---------------------------------------------------------------------------
// Skema argumen bersama
// ---------------------------------------------------------------------------

const UUID = { type: "string", pattern: "^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$" } as const satisfies JsonSchema;
const URL_ = { type: "string", maxLength: 2048, format: "https-url" } as const satisfies JsonSchema;
const TEXT = { type: "string", maxLength: 5000 } as const satisfies JsonSchema;

const connection: JsonSchema = {
  type: "string",
  pattern: "^[A-Za-z0-9_ -]{1,40}$",
  description: "Label koneksi Tebar (lihat tebar_list_connections). Boleh dikosongkan bila hanya ada satu.",
};

const workspace: JsonSchema = {
  type: "string",
  // Nama workspace bebas; nilai mentah ini tidak pernah dikirim sebagai header (yang dikirim selalu ID hasil pencarian).
  pattern: "^[^\\u0000-\\u001f\\u007f]{1,128}$",
  description:
    "Workspace Tebar: ID, external_id, atau nama persis (lihat tebar_list_workspaces). " +
    "Kosongkan untuk workspace default.",
};

const MEDIA_URLS: JsonSchema = {
  type: "array",
  minItems: 1,
  maxItems: 20,
  items: URL_,
  description: "URL foto/video publik (https). Tebar mengunduhnya; maksimal 20 bersama media_ids.",
};
const MEDIA_IDS: JsonSchema = { type: "array", maxItems: 20, items: UUID, description: "ID media yang sudah diunggah ke Tebar." };

/**
 * Opsi per platform, digabung jadi satu objek. Kunci yang tidak dikenal ditolak di gerbang;
 * Tebar sendiri menolak kunci yang tidak cocok dengan platform target (400 invalid_options).
 */
const OPTIONS: JsonSchema = {
  type: "object",
  additionalProperties: false,
  description:
    "Opsi khusus platform untuk target ini. Threads: thread, thread_interval_minutes, poll, topic_tag, reply_control, " +
    "link_attachment, text_attachment, is_made_with_ai. Instagram: format, share_to_feed, trial, collaborators, " +
    "first_comment, cover_media_id, thumb_offset_ms, is_ai_generated. Facebook: link, video_as, first_comment, " +
    "is_ai_generated. TikTok: post_mode, privacy_level, allow_comment, allow_duet, allow_stitch, commercial, is_aigc, " +
    "photo_title, auto_add_music, music, video_cover_timestamp_ms, cover_media_id, first_comment. YouTube (wajib title " +
    "dan made_for_kids; tanyakan made_for_kids ke pengguna): title, made_for_kids, privacy, tags, category_id, " +
    "contains_synthetic_media, notify_subscribers, cover_media_id. LinkedIn: visibility, link, document. " +
    "X: made_with_ai. Telegram: silent, protect_content, no_link_preview. Discord: silent, no_link_preview. " +
    "Pinterest (wajib board_id): board_id, title, link, cover_media_id.",
  properties: {
    // Threads
    thread: {
      type: "array",
      minItems: 1,
      maxItems: 10,
      items: { type: "string", minLength: 1, maxLength: 500 },
      description: "Threads: lanjutan utas setelah isi utama, tiap item jadi balasan berikutnya.",
    },
    thread_interval_minutes: { type: "integer", minimum: 0, maximum: 60 },
    poll: {
      type: "object",
      required: ["options"],
      additionalProperties: false,
      properties: { options: { type: "array", minItems: 2, maxItems: 4, items: { type: "string", minLength: 1, maxLength: 25 } } },
    },
    topic_tag: { type: "string", minLength: 1, maxLength: 50, pattern: "^[^.&]+$" },
    reply_control: {
      type: "string",
      enum: ["everyone", "accounts_you_follow", "mentioned_only", "parent_post_author_only", "followers_only"],
    },
    link_attachment: URL_,
    text_attachment: {
      type: "object",
      required: ["text"],
      additionalProperties: false,
      properties: { text: { type: "string", minLength: 1, maxLength: 10_000 }, link_url: URL_ },
    },
    is_made_with_ai: { type: "boolean" },
    // Instagram
    format: { type: "string", enum: ["feed", "story"] },
    share_to_feed: { type: "boolean" },
    trial: { type: "string", enum: ["manual", "auto"] },
    collaborators: { type: "array", minItems: 1, maxItems: 3, items: { type: "string", pattern: "^@?[A-Za-z0-9._]{1,30}$" } },
    thumb_offset_ms: { type: "integer", minimum: 0, maximum: 3_600_000 },
    is_ai_generated: { type: "boolean" },
    // Bersama beberapa platform
    first_comment: { type: "string", minLength: 1, maxLength: 8000 },
    cover_media_id: UUID,
    link: URL_,
    // Facebook
    video_as: { type: "string", enum: ["reel", "video"] },
    // TikTok
    post_mode: { type: "string", enum: ["direct", "draft"] },
    privacy_level: { type: "string", enum: ["PUBLIC_TO_EVERYONE", "MUTUAL_FOLLOW_FRIENDS", "FOLLOWER_OF_CREATOR", "SELF_ONLY"] },
    allow_comment: { type: "boolean" },
    allow_duet: { type: "boolean" },
    allow_stitch: { type: "boolean" },
    video_cover_timestamp_ms: { type: "integer", minimum: 0, maximum: 3_600_000 },
    commercial: {
      type: "object",
      required: ["your_brand", "branded_content"],
      additionalProperties: false,
      properties: { your_brand: { type: "boolean" }, branded_content: { type: "boolean" } },
    },
    is_aigc: { type: "boolean" },
    photo_title: { type: "string", minLength: 1, maxLength: 90 },
    auto_add_music: { type: "boolean" },
    music: {
      type: "object",
      required: ["id"],
      additionalProperties: false,
      properties: {
        id: { type: "string", pattern: "^\\d{1,30}$" },
        volume: { type: "integer", minimum: 0, maximum: 100 },
        original_volume: { type: "integer", minimum: 0, maximum: 100 },
        start_ms: { type: "integer", minimum: 0, maximum: 3_600_000 },
      },
    },
    // YouTube & Pinterest
    title: { type: "string", minLength: 1, maxLength: 100, pattern: "^[^<>]+$" },
    made_for_kids: { type: "boolean" },
    privacy: { type: "string", enum: ["public", "unlisted", "private"] },
    tags: { type: "array", maxItems: 100, items: { type: "string", minLength: 1, maxLength: 500 } },
    category_id: { type: "string", pattern: "^\\d{1,3}$" },
    contains_synthetic_media: { type: "boolean" },
    notify_subscribers: { type: "boolean" },
    board_id: { type: "string", minLength: 1, maxLength: 64 },
    // LinkedIn
    visibility: { type: "string", enum: ["PUBLIC", "CONNECTIONS"] },
    document: {
      type: "object",
      required: ["title"],
      additionalProperties: false,
      properties: { title: { type: "string", minLength: 1, maxLength: 200 } },
    },
    // X
    made_with_ai: { type: "boolean" },
    // Telegram & Discord
    silent: { type: "boolean" },
    protect_content: { type: "boolean" },
    no_link_preview: { type: "boolean" },
  },
};

const TARGET: JsonSchema = {
  type: "object",
  required: ["account_id"],
  additionalProperties: false,
  properties: {
    account_id: { ...UUID, description: "ID akun sosmed dari tebar_list_accounts." },
    content: { ...TEXT, description: "Teks khusus akun ini. Kosongkan untuk memakai teks bersama." },
    media_urls: MEDIA_URLS,
    media_ids: MEDIA_IDS,
    options: OPTIONS,
  },
};

const POST_STATUS = ["draft", "scheduled", "publishing", "published", "partial", "failed", "canceled"];

// ---------------------------------------------------------------------------
// Workspace
// ---------------------------------------------------------------------------

interface Profile {
  id: string;
  name: string;
  external_id: string | null;
  is_default: boolean;
}

const UUID_RE = new RegExp(UUID.pattern);

async function listProfiles(apiKey: string): Promise<Profile[]> {
  const res = await tebarApi<{ data: Profile[] }>(apiKey, { path: "/v1/profiles", query: { limit: 100 } });
  return res.data ?? [];
}

/**
 * Ubah pilihan workspace pengguna jadi nilai header Tebar-Profile.
 * ID dipakai langsung; selain itu dicari sebagai external_id lalu sebagai nama (tanpa beda huruf besar/kecil).
 */
export async function resolveWorkspace(apiKey: string, requested: unknown): Promise<string | undefined> {
  if (typeof requested !== "string" || !requested.trim()) return undefined;
  const value = requested.trim();
  if (UUID_RE.test(value)) return value;

  let profiles: Profile[];
  try {
    profiles = await listProfiles(apiKey);
  } catch (err) {
    if (err instanceof TebarError && err.status === 403) {
      throw new UserError(
        "API key ini terkunci di satu workspace, jadi tidak bisa memilih workspace lain. " +
          "Kosongkan parameter workspace, atau pakai owner key / koneksi lain.",
      );
    }
    throw err;
  }
  const byExternal = profiles.find((p) => p.external_id === value);
  if (byExternal) return byExternal.id;
  const lower = value.toLowerCase();
  const byName = profiles.filter((p) => p.name.trim().toLowerCase() === lower);
  if (byName.length === 1) return byName[0]!.id;
  const names = profiles.map((p) => `${p.name} (${p.id})`).join(", ");
  throw new UserError(
    byName.length > 1
      ? `Ada beberapa workspace bernama itu. Pakai ID-nya: ${names}.`
      : `Workspace tidak ditemukan. Workspace yang tersedia: ${names || "(tidak ada)"}.`,
  );
}

async function context(env: Env, args: Record<string, unknown>) {
  const { label, apiKey } = resolveKey(env, TEBAR, args.connection);
  const profile = await resolveWorkspace(apiKey, args.workspace);
  return { label, apiKey, profile };
}

// ---------------------------------------------------------------------------
// Ringkasan balasan (balasan Tebar sangat panjang; kirim yang berguna saja)
// ---------------------------------------------------------------------------

type Rec = Record<string, unknown>;

function compactTarget(t: Rec): Rec {
  const fc = t.first_comment as Rec | null | undefined;
  return {
    account_id: t.account_id,
    platform: t.platform,
    username: t.username,
    status: t.status,
    permalink: t.permalink ?? null,
    ...(t.error_code ? { error_code: t.error_code, error_message: t.error_message } : {}),
    ...(t.retry_after ? { retry_after: t.retry_after } : {}),
    ...(t.published_at ? { published_at: t.published_at } : {}),
    ...(fc ? { first_comment: { status: fc.status, ...(fc.error_code ? { error_code: fc.error_code } : {}) } } : {}),
  };
}

export function compactPost(p: Rec): Rec {
  const media = Array.isArray(p.media) ? (p.media as Rec[]) : [];
  return {
    id: p.id,
    workspace_id: p.profile_id,
    status: p.status,
    type: p.type,
    content: p.content,
    scheduled_at: p.scheduled_at ?? null,
    ...(p.queued_at ? { queued_at: p.queued_at } : {}),
    created_at: p.created_at,
    source: p.source,
    media: media.map((m) => ({ id: m.id, type: m.type, ...(m.missing ? { missing: true } : {}) })),
    targets: Array.isArray(p.targets) ? (p.targets as Rec[]).map(compactTarget) : [],
  };
}

function compactAccount(a: Rec): Rec {
  return {
    id: a.id,
    workspace_id: a.profile_id,
    platform: a.platform,
    username: a.username,
    display_name: a.display_name,
    status: a.status,
    ...(a.plan_suspended ? { plan_suspended: true } : {}),
    ...(a.expired_reason ? { expired_reason: a.expired_reason } : {}),
    followers_count: a.followers_count ?? null,
  };
}

const base = (label: string, profile: string | undefined) => ({ connection: label, workspace: profile ?? "default" });

function scheduleOrNow(args: Rec): { scheduled_at?: string } {
  if (args.scheduled_at !== undefined && args.publish_now) {
    throw new UserError("Pilih salah satu: scheduled_at atau publish_now.");
  }
  if (args.scheduled_at !== undefined) return { scheduled_at: futureUtc(args.scheduled_at, "scheduled_at") };
  return {};
}

// ---------------------------------------------------------------------------
// Tool
// ---------------------------------------------------------------------------

const common = { connection, workspace };

export const tebarTools: Tool[] = [
  {
    name: "tebar_list_connections",
    scope: "mcp:read",
    description:
      "Daftar label koneksi Tebar (satu per API key) di gerbang ini. Panggil ini dulu, lalu tebar_list_workspaces.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { title: "Daftar koneksi Tebar", readOnlyHint: true, openWorldHint: false },
    handler: async (_args, env) => ok({ connections: [...listKeys(env, TEBAR).keys()] }),
  },
  {
    name: "tebar_list_workspaces",
    scope: "mcp:read",
    description:
      "Daftar workspace di satu koneksi Tebar (ID, nama, external_id, default atau bukan). " +
      "Hanya bisa dengan owner key; key yang terkunci di satu workspace akan ditolak.",
    inputSchema: { type: "object", properties: { connection }, additionalProperties: false },
    annotations: { title: "Daftar workspace Tebar", readOnlyHint: true, openWorldHint: true },
    handler: async (args, env) => {
      const { label, apiKey } = resolveKey(env, TEBAR, args.connection);
      try {
        const profiles = await listProfiles(apiKey);
        return ok({
          connection: label,
          workspaces: profiles.map((p) => ({ id: p.id, name: p.name, external_id: p.external_id, is_default: p.is_default })),
        });
      } catch (err) {
        if (err instanceof TebarError && err.status === 403) {
          throw new UserError("API key koneksi ini terkunci di satu workspace, jadi daftar workspace tidak tersedia.");
        }
        throw err;
      }
    },
  },
  {
    name: "tebar_list_accounts",
    scope: "mcp:read",
    description: "Daftar akun sosmed (Instagram, Threads, TikTok, dll.) di satu workspace Tebar, beserta ID-nya.",
    inputSchema: { type: "object", properties: common, additionalProperties: false },
    annotations: { title: "Daftar akun sosmed", readOnlyHint: true, openWorldHint: true },
    handler: async (args, env) => {
      const { label, apiKey, profile } = await context(env, args);
      const res = await tebarApi<{ data: Rec[] }>(apiKey, { path: "/v1/accounts", profile });
      return ok({ ...base(label, profile), accounts: (res.data ?? []).map(compactAccount) });
    },
  },
  {
    name: "tebar_list_posts",
    scope: "mcp:read",
    description: "Daftar postingan yang dibuat lewat Tebar di satu workspace, bisa difilter status, akun, dan rentang waktu.",
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties: {
        ...common,
        status: { type: "string", enum: POST_STATUS },
        account_id: { ...UUID, description: "Filter satu akun sosmed (opsional)." },
        from: { type: "string", maxLength: 40, format: "date-time", description: "Mulai (ISO 8601 dengan zona waktu)." },
        to: { type: "string", maxLength: 40, format: "date-time", description: "Sampai (ISO 8601 dengan zona waktu)." },
        sort: { type: "string", enum: ["newest", "scheduled"] },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Jumlah per halaman (default 20)." },
        cursor: { type: "string", maxLength: 500, description: "next_cursor dari halaman sebelumnya." },
      },
    },
    annotations: { title: "Daftar postingan Tebar", readOnlyHint: true, openWorldHint: true },
    handler: async (args, env) => {
      const from = args.from !== undefined ? toUtcIso(args.from, "from") : undefined;
      const to = args.to !== undefined ? toUtcIso(args.to, "to") : undefined;
      const { label, apiKey, profile } = await context(env, args);
      const res = await tebarApi<{ data: Rec[]; next_cursor: string | null }>(apiKey, {
        path: "/v1/posts",
        profile,
        query: {
          status: args.status as string | undefined,
          account_id: args.account_id as string | undefined,
          from,
          to,
          sort: args.sort as string | undefined,
          limit: typeof args.limit === "number" ? args.limit : 20,
          cursor: args.cursor as string | undefined,
        },
      });
      return ok({ ...base(label, profile), posts: (res.data ?? []).map(compactPost), next_cursor: res.next_cursor ?? null });
    },
  },
  {
    name: "tebar_get_post",
    scope: "mcp:read",
    description: "Detail satu postingan Tebar, termasuk status dan error per akun tujuan.",
    inputSchema: {
      type: "object",
      required: ["post_id"],
      additionalProperties: false,
      properties: { ...common, post_id: UUID },
    },
    annotations: { title: "Detail postingan Tebar", readOnlyHint: true, openWorldHint: true },
    handler: async (args, env) => {
      const { label, apiKey, profile } = await context(env, args);
      const post = await tebarApi<Rec>(apiKey, { path: `/v1/posts/${seg(args.post_id)}`, profile });
      return ok({ ...base(label, profile), post: compactPost(post) });
    },
  },
  {
    name: "tebar_create_post",
    scope: "mcp:write",
    description:
      "Buat postingan Tebar ke satu atau beberapa akun sosmed di satu workspace. Wajib salah satu: scheduled_at " +
      "(dijadwalkan) atau publish_now=true (langsung tayang publik). Postingan ke X dipotong dari saldo Tebar " +
      "(Rp400, Rp4.000 bila ada tautan): sebutkan harganya ke pengguna dulu. " +
      "WAJIB tunjukkan koneksi, workspace, akun tujuan, dan isi lengkap ke pengguna dan dapatkan persetujuan sebelum memanggil.",
    inputSchema: {
      type: "object",
      required: ["targets"],
      additionalProperties: false,
      properties: {
        ...common,
        content: { ...TEXT, description: "Teks bersama untuk semua target." },
        media_urls: MEDIA_URLS,
        media_ids: MEDIA_IDS,
        targets: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: TARGET,
          description: "Akun tujuan. Tiap target boleh punya teks, media, dan opsi platform sendiri.",
        },
        scheduled_at: {
          type: "string",
          maxLength: 40,
          format: "date-time",
          description: "Waktu tayang ISO 8601 dengan zona waktu, mis. 2026-12-10T19:30:00+07:00.",
        },
        publish_now: {
          type: "boolean",
          description: "true = langsung tayang publik. Pakai hanya bila pengguna memintanya secara eksplisit.",
        },
        idempotency_key: {
          type: "string",
          pattern: "^[A-Za-z0-9_-]{8,64}$",
          description: "Opsional. Pakai nilai yang sama saat mengulang permintaan yang sama agar tidak dobel.",
        },
      },
    },
    annotations: { title: "Buat postingan Tebar", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    handler: async (args, env) => {
      if (args.scheduled_at === undefined && args.publish_now !== true) {
        throw new UserError("Isi scheduled_at untuk menjadwalkan, atau publish_now=true untuk langsung tayang.");
      }
      const when = scheduleOrNow(args);
      const { label, apiKey, profile } = await context(env, args);
      const body: Rec = {
        targets: args.targets,
        ...(args.content !== undefined ? { content: args.content } : {}),
        ...(Array.isArray(args.media_urls) ? { media_urls: args.media_urls } : {}),
        ...(Array.isArray(args.media_ids) ? { media_ids: args.media_ids } : {}),
        ...when,
      };
      const post = await tebarApi<Rec>(apiKey, {
        method: "POST",
        path: "/v1/posts",
        profile,
        body,
        idempotencyKey: (args.idempotency_key as string | undefined) ?? crypto.randomUUID(),
      });
      return ok({ ...base(label, profile), post: compactPost(post) });
    },
  },
  {
    name: "tebar_edit_post",
    scope: "mcp:write",
    description:
      "Ubah postingan Tebar yang belum tayang atau yang gagal (gagal: akun yang gagal dikirim ulang setelah disimpan). " +
      "publish_now=true menayangkan postingan terjadwal sekarang juga. Tunjukkan perubahan ke pengguna dan minta persetujuan dulu.",
    inputSchema: {
      type: "object",
      required: ["post_id"],
      additionalProperties: false,
      properties: {
        ...common,
        post_id: UUID,
        content: TEXT,
        media_urls: MEDIA_URLS,
        media_ids: MEDIA_IDS,
        scheduled_at: { type: "string", maxLength: 40, format: "date-time" },
        publish_now: { type: "boolean", description: "true = tayangkan sekarang. Hanya bila diminta eksplisit." },
        targets: {
          type: "array",
          maxItems: 10,
          items: TARGET,
          description: "Ubahan per akun (hanya akun yang sudah ada di postingan). options diganti seluruhnya.",
        },
      },
    },
    annotations: { title: "Ubah postingan Tebar", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    handler: async (args, env) => {
      const body: Rec = { ...scheduleOrNow(args) };
      if (args.publish_now === true) body.scheduled_at = new Date().toISOString();
      for (const k of ["content", "media_urls", "media_ids", "targets"]) if (args[k] !== undefined) body[k] = args[k];
      if (Object.keys(body).length === 0) throw new UserError("Tidak ada perubahan yang diminta.");
      const { label, apiKey, profile } = await context(env, args);
      const post = await tebarApi<Rec>(apiKey, { method: "PATCH", path: `/v1/posts/${seg(args.post_id)}`, profile, body });
      return ok({ ...base(label, profile), post: compactPost(post) });
    },
  },
  {
    name: "tebar_cancel_post",
    scope: "mcp:write",
    description: "Batalkan postingan Tebar yang masih terjadwal. Minta konfirmasi eksplisit pengguna dulu.",
    inputSchema: {
      type: "object",
      required: ["post_id"],
      additionalProperties: false,
      properties: { ...common, post_id: UUID },
    },
    annotations: { title: "Batalkan postingan Tebar", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    handler: async (args, env) => {
      const { label, apiKey, profile } = await context(env, args);
      const post = await tebarApi<Rec>(apiKey, { method: "DELETE", path: `/v1/posts/${seg(args.post_id)}`, profile });
      return ok({ ...base(label, profile), post: compactPost(post) });
    },
  },
  {
    name: "tebar_retry_post",
    scope: "mcp:write",
    description: "Kirim ulang postingan Tebar ke akun yang gagal saja (yang sudah tayang tidak diposting ulang).",
    inputSchema: {
      type: "object",
      required: ["post_id"],
      additionalProperties: false,
      properties: { ...common, post_id: UUID },
    },
    annotations: { title: "Ulangi postingan gagal", readOnlyHint: false, destructiveHint: true, openWorldHint: true },
    handler: async (args, env) => {
      const { label, apiKey, profile } = await context(env, args);
      const post = await tebarApi<Rec>(apiKey, { method: "POST", path: `/v1/posts/${seg(args.post_id)}/retry`, profile });
      return ok({ ...base(label, profile), post: compactPost(post) });
    },
  },
];
