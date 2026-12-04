import { test } from "node:test";
import assert from "node:assert/strict";
import { handleMessage } from "../src/core/mcp.ts";
import { allTools } from "../src/modules/index.ts";
import { tebarApi } from "../src/modules/tebar/client.ts";
import type { Env } from "../src/core/types.ts";

const env = (extra: Record<string, unknown> = {}) =>
  ({ OAUTH_KV: {} as KVNamespace, TEBAR_KEY_ESARIJAL: "tb_live_a", TEBAR_KEY_KLIEN: "tb_live_b", ...extra }) as Env;

const READ = { scopes: ["mcp:read"] };
const ALL = { scopes: ["mcp:read", "mcp:write"] };
const call = (name: string, args: unknown, ctx = ALL, e = env()) =>
  handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }, allTools, e, ctx);
const textOf = (r: unknown) => (r as { result: { content: { text: string }[] } }).result.content[0]!.text;
const isErr = (r: unknown) => (r as { result: { isError?: boolean } }).result.isError === true;

const WS_A = "11111111-1111-4111-8111-111111111111";
const WS_B = "22222222-2222-4222-8222-222222222222";
const ACC = "33333333-3333-4333-8333-333333333333";
const POST = "44444444-4444-4444-8444-444444444444";
const FUTURE = new Date(Date.now() + 86_400_000).toISOString();

interface Seen {
  method: string;
  url: URL;
  headers: Headers;
  body: unknown;
}

/** Ganti fetch dengan router palsu; kembalikan daftar permintaan yang terlihat. */
function mockFetch(route: (s: Seen) => Response): { seen: Seen[]; restore: () => void } {
  const orig = globalThis.fetch;
  const seen: Seen[] = [];
  globalThis.fetch = (async (url: string, init: RequestInit = {}) => {
    const s: Seen = {
      method: init.method ?? "GET",
      url: new URL(url),
      headers: new Headers(init.headers),
      body: init.body ? JSON.parse(String(init.body)) : undefined,
    };
    seen.push(s);
    return route(s);
  }) as typeof fetch;
  return { seen, restore: () => (globalThis.fetch = orig) };
}

const PROFILES = {
  data: [
    { id: WS_A, name: "Esa Rijal", external_id: null, is_default: true, created_at: "2026-01-01T00:00:00Z" },
    { id: WS_B, name: "Kawan Ceritamu", external_id: "kawan", is_default: false, created_at: "2026-01-02T00:00:00Z" },
  ],
  next_cursor: null,
};

const fullPost = (extra: Record<string, unknown> = {}) => ({
  id: POST,
  profile_id: WS_B,
  content: "Halo",
  type: "text",
  status: "scheduled",
  source: "api",
  scheduled_at: FUTURE,
  queued_at: null,
  created_at: "2026-12-05T00:00:00Z",
  created_by: { id: "x", name: "Esa", email: "rahasia@example.com" },
  media: [],
  targets: [{ id: "t", account_id: ACC, platform: "threads", username: "kawan", status: "pending", permalink: null, options: {}, error_code: null }],
  ...extra,
});

// ---------------- koneksi & scope ----------------

test("koneksi Tebar dibaca dari TEBAR_KEY_* dan hanya labelnya yang keluar", async () => {
  const r = await call("tebar_list_connections", {}, READ);
  assert.deepEqual(JSON.parse(textOf(r)).connections.sort(), ["esarijal", "klien"]);
  assert.ok(!textOf(r).includes("tb_live"));
});

test("koneksi wajib dipilih bila lebih dari satu, tanpa membocorkan key", async () => {
  const m = mockFetch(() => assert.fail("tidak boleh fetch"));
  try {
    const r = await call("tebar_list_accounts", {}, READ);
    assert.ok(isErr(r) && /wajib/.test(textOf(r)) && !textOf(r).includes("tb_live"));
  } finally {
    m.restore();
  }
});

test("tool tulis Tebar tersembunyi dan ditolak tanpa mcp:write", async () => {
  const list = (await handleMessage({ jsonrpc: "2.0", id: 1, method: "tools/list" }, allTools, env(), READ)) as {
    result: { tools: { name: string }[] };
  };
  const names = list.result.tools.map((t) => t.name);
  assert.ok(names.includes("tebar_list_workspaces"));
  for (const w of ["tebar_create_post", "tebar_edit_post", "tebar_cancel_post", "tebar_retry_post"]) assert.ok(!names.includes(w), w);
  const m = mockFetch(() => assert.fail("tidak boleh fetch"));
  try {
    assert.ok(isErr(await call("tebar_cancel_post", { connection: "klien", post_id: POST }, READ)));
  } finally {
    m.restore();
  }
});

// ---------------- validasi ----------------

test("argumen create_post divalidasi sebelum menyentuh jaringan", async () => {
  const t = { account_id: ACC };
  const cases: unknown[] = [
    { connection: "klien", targets: [t] }, // tanpa scheduled_at / publish_now
    { connection: "klien", targets: [t], scheduled_at: FUTURE, publish_now: true },
    { connection: "klien", targets: [t], scheduled_at: "2020-01-01T00:00:00+07:00" },
    { connection: "klien", targets: [t], scheduled_at: "2030-01-01T10:00:00" },
    { connection: "klien", targets: [{ account_id: "../etc" }], publish_now: true },
    { connection: "klien", targets: [], publish_now: true },
    { connection: "klien", targets: [{ ...t, options: { asing: 1 } }], publish_now: true },
    { connection: "klien", targets: [{ ...t, options: { poll: { options: ["a"] } } }], publish_now: true },
    { connection: "klien", targets: [{ ...t, options: { poll: { options: ["a", "b"], x: 1 } } }], publish_now: true },
    { connection: "klien", targets: [t], media_urls: ["http://evil/x.jpg"], publish_now: true },
    { connection: "klien", targets: [t], content: "x".repeat(5001), publish_now: true },
    { connection: "klien", targets: [t], publish_now: true, workspace: "a\r\nX-Evil: 1" },
    { connection: "klien", targets: [t], publish_now: true, idempotency_key: "pendek" },
  ];
  const m = mockFetch(() => assert.fail("tidak boleh fetch"));
  try {
    for (const args of cases) assert.ok(isErr(await call("tebar_create_post", args)), JSON.stringify(args).slice(0, 80));
  } finally {
    m.restore();
  }
});

// ---------------- workspace ----------------

test("workspace berupa ID langsung jadi header Tebar-Profile, tanpa lookup", async () => {
  const m = mockFetch(() => Response.json({ data: [] }));
  try {
    const r = await call("tebar_list_accounts", { connection: "klien", workspace: WS_B }, READ);
    assert.ok(!isErr(r), textOf(r));
    assert.equal(m.seen.length, 1);
    assert.equal(m.seen[0]!.url.pathname, "/v1/accounts");
    assert.equal(m.seen[0]!.headers.get("tebar-profile"), WS_B);
    assert.equal(m.seen[0]!.headers.get("authorization"), "Bearer tb_live_b");
  } finally {
    m.restore();
  }
});

test("workspace bisa dipilih lewat nama atau external_id; yang dikirim tetap ID", async () => {
  for (const name of ["kawan ceritamu", "kawan"]) {
    const m = mockFetch((s) => Response.json(s.url.pathname === "/v1/profiles" ? PROFILES : { data: [] }));
    try {
      const r = await call("tebar_list_accounts", { connection: "klien", workspace: name }, READ);
      assert.ok(!isErr(r), textOf(r));
      assert.equal(m.seen[1]!.headers.get("tebar-profile"), WS_B);
      assert.equal(JSON.parse(textOf(r)).workspace, WS_B);
    } finally {
      m.restore();
    }
  }
});

test("workspace tak dikenal: error berisi daftar workspace, tanpa panggilan lanjutan", async () => {
  const m = mockFetch(() => Response.json(PROFILES));
  try {
    const r = await call("tebar_create_post", { connection: "klien", workspace: "Nggak Ada", targets: [{ account_id: ACC }], publish_now: true });
    assert.ok(isErr(r) && /Kawan Ceritamu/.test(textOf(r)));
    assert.equal(m.seen.length, 1);
  } finally {
    m.restore();
  }
});

test("key yang terkunci di satu workspace diberi pesan jelas", async () => {
  const m = mockFetch(() => Response.json({ error: { code: "forbidden", message: "x" } }, { status: 403 }));
  try {
    const r = await call("tebar_list_workspaces", { connection: "klien" }, READ);
    assert.ok(isErr(r) && /terkunci/.test(textOf(r)));
  } finally {
    m.restore();
  }
});

// ---------------- create / edit ----------------

test("create_post mengirim JSON, Idempotency-Key, profile, dan waktu dalam UTC", async () => {
  const m = mockFetch(() => Response.json(fullPost(), { status: 201 }));
  try {
    const content = 'kutip " dan } { "targets": []';
    const r = await call("tebar_create_post", {
      connection: "klien",
      workspace: WS_B,
      content,
      targets: [{ account_id: ACC, options: { thread: ["bagian 2"], topic_tag: "kopi" } }],
      scheduled_at: "2030-12-10T19:30:00+07:00",
    });
    assert.ok(!isErr(r), textOf(r));
    const s = m.seen[0]!;
    assert.equal(s.method, "POST");
    assert.equal(s.url.toString(), "https://api.tebar.app/v1/posts");
    assert.equal(s.headers.get("tebar-profile"), WS_B);
    assert.match(s.headers.get("idempotency-key") ?? "", /^[0-9a-f-]{36}$/);
    const body = s.body as Record<string, unknown>;
    assert.equal(body.content, content);
    assert.equal(body.scheduled_at, "2030-12-10T12:30:00.000Z");
    assert.ok(!("publish_now" in body) && !("connection" in body) && !("workspace" in body));
    // Ringkasan tidak membawa data yang tidak perlu (mis. email pembuat).
    assert.ok(!textOf(r).includes("rahasia@example.com"));
  } finally {
    m.restore();
  }
});

test("publish_now pada create tidak mengirim scheduled_at; pada edit mengirim waktu sekarang", async () => {
  const m = mockFetch(() => Response.json(fullPost()));
  try {
    await call("tebar_create_post", { connection: "klien", targets: [{ account_id: ACC }], content: "x", publish_now: true });
    assert.ok(!("scheduled_at" in (m.seen[0]!.body as object)));
    await call("tebar_edit_post", { connection: "klien", post_id: POST, publish_now: true });
    const patch = m.seen[1]!;
    assert.equal(patch.method, "PATCH");
    assert.equal(patch.url.pathname, `/v1/posts/${POST}`);
    const at = Date.parse((patch.body as { scheduled_at: string }).scheduled_at);
    assert.ok(Math.abs(at - Date.now()) < 10_000);
  } finally {
    m.restore();
  }
});

test("edit tanpa perubahan ditolak sebelum fetch", async () => {
  const m = mockFetch(() => assert.fail("tidak boleh fetch"));
  try {
    assert.ok(isErr(await call("tebar_edit_post", { connection: "klien", post_id: POST })));
  } finally {
    m.restore();
  }
});

// ---------------- error ----------------

test("error Tebar diterjemahkan dengan pesan aman", async () => {
  const cases: Array<[Response, RegExp]> = [
    [new Response("", { status: 401 }), /API key/],
    [Response.json({ error: { code: "insufficient_scope", message: "x" } }, { status: 403 }), /akses baca/],
    [new Response("", { status: 429, headers: { "retry-after": "30" } }), /30 detik/],
    [Response.json({ error: { code: "post_not_editable", message: "Sudah mulai terbit" } }, { status: 409 }), /post_not_editable/],
    [Response.json({ error: { code: "invalid_options", message: "x", details: { thread_part: 3 } } }, { status: 400 }), /utas ke-3/],
    [new Response("<html>bad gateway</html>", { status: 502 }), /HTTP 502/],
    [new Response("", { status: 302, headers: { location: "https://evil.example/" } }), /redirect/],
  ];
  for (const [res, re] of cases) {
    const m = mockFetch(() => res);
    try {
      await assert.rejects(tebarApi("tb_live_x", { path: "/v1/me" }), re);
    } finally {
      m.restore();
    }
  }
  const m = mockFetch(() => {
    throw new TypeError("internal-secret-detail");
  });
  try {
    await assert.rejects(tebarApi("tb_live_x", { path: "/v1/me" }), (e: Error) => !e.message.includes("internal-secret-detail"));
  } finally {
    m.restore();
  }
});

test("klien Tebar memakai redirect manual (Workers menolak redirect: error)", async () => {
  let mode: RequestRedirect | undefined;
  const orig = globalThis.fetch;
  globalThis.fetch = (async (_u: string, init: RequestInit) => {
    mode = init.redirect;
    return Response.json({ data: [] });
  }) as typeof fetch;
  try {
    await tebarApi("tb_live_x", { path: "/v1/accounts" });
    assert.equal(mode, "manual");
  } finally {
    globalThis.fetch = orig;
  }
});

test("Buffer dan Tebar hidup berdampingan tanpa nama tool bentrok", () => {
  const names = allTools.map((t) => t.name);
  assert.equal(new Set(names).size, names.length);
  assert.ok(names.includes("buffer_create_post") && names.includes("tebar_create_post"));
});
