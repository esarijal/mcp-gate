# mcp-gate

Satu gerbang MCP untuk banyak akun. Satu konektor di Claude bisa menjangkau **beberapa akun Buffer** dan
**beberapa akun serta workspace Tebar** sekaligus, tanpa gonta-ganti login. Berjalan gratis di Cloudflare Workers
dan dilindungi OAuth 2.1.

```
Claude ──OAuth──▶ mcp-gate (Cloudflare Worker) ──API key akun A──▶ Buffer
                                             ├──API key akun B──▶ Buffer
                                             └──API key Tebar──▶ Tebar ──▶ workspace 1, 2, 3…
```

> **Penting sebelum memakai**
>
> - **Proyek independen.** mcp-gate tidak dibuat, didukung, atau berafiliasi dengan Buffer maupun Tebar. Nama
>   keduanya dipakai hanya untuk menjelaskan layanan yang disambungkan. Buffer dan Tebar sama-sama punya MCP resmi;
>   pakai itu kalau kamu tidak butuh banyak akun dalam satu konektor.
> - **Deploy sendiri, pakai key sendiri.** Yang dibagikan di sini hanya kodenya. Jangan menyambung ke gerbang milik
>   orang lain, dan jangan membuka gerbangmu untuk orang lain: Buffer dan Tebar sama-sama melarang membagikan API key
>   atau akses akun. Kalau kamu mengelola akun klien, pakai key milik klien itu dengan izin mereka, dan jaga datanya
>   tetap terpisah.
> - **Aksi lewat gerbang ini adalah aksimu.** Postingan, suntingan, dan penghapusan yang dijalankan asisten AI lewat
>   gerbang ini dihitung sebagai tindakan pemilik key. Periksa isi dan akun tujuan sebelum menyetujui.
> - **Ikuti batas pemakaian.** Akses API tergantung paket Buffer/Tebar masing-masing, dan semuanya dibatasi rate limit.
>   Fitur banyak akun ditujukan untuk akun-akun yang sah, bukan untuk menggandakan kuota.
> - Patuhi juga [Ketentuan Buffer](https://buffer.com/terms) dan [Ketentuan Tebar](https://tebar.app/terms). Keduanya
>   bisa berubah, dan endpoint API bisa berubah sehingga gerbang ini perlu disesuaikan.

## Tool yang tersedia

| Tool | Izin | Fungsi |
|---|---|---|
| `buffer_list_accounts` | baca | Daftar label akun yang tersambung |
| `buffer_get_account` | baca | Detail akun dan organisasinya |
| `buffer_list_channels` | baca | Daftar channel (Instagram, Threads, dll.) beserta ID |
| `buffer_list_posts` | baca | Daftar postingan, filter per channel/status |
| `buffer_create_post` | tulis | Buat postingan: antrean, langsung, terjadwal, draf, gambar/video, utas |
| `buffer_edit_post` | tulis | Ubah postingan yang belum tayang |
| `buffer_delete_post` | tulis | Hapus postingan |

Setiap tool Buffer punya parameter `account` berisi label akun, misalnya `kawanceritamu` atau `esa_rijal`.

### Tebar

| Tool | Izin | Fungsi |
|---|---|---|
| `tebar_list_connections` | baca | Daftar label koneksi (satu per API key Tebar) |
| `tebar_list_workspaces` | baca | Daftar workspace di satu koneksi (butuh owner key) |
| `tebar_list_accounts` | baca | Daftar akun sosmed di satu workspace beserta ID |
| `tebar_list_posts` | baca | Daftar postingan, filter status/akun/rentang waktu |
| `tebar_get_post` | baca | Detail postingan dan status/error per akun |
| `tebar_create_post` | tulis | Buat postingan ke 1–10 akun: terjadwal atau langsung, gambar/video, utas, polling, opsi per platform |
| `tebar_edit_post` | tulis | Ubah postingan yang belum tayang atau yang gagal; bisa tayangkan sekarang |
| `tebar_cancel_post` | tulis | Batalkan postingan terjadwal |
| `tebar_retry_post` | tulis | Kirim ulang ke akun yang gagal saja |

Setiap tool Tebar punya dua parameter pemilih:
- `connection`: label API key Tebar, misalnya `esarijal`. Boleh dikosongkan bila hanya ada satu.
- `workspace`: ID, `external_id`, atau **nama** workspace, misalnya `Kawan Ceritamu`. Kosongkan untuk workspace default.

Jadi ada dua cara memakai banyak workspace Tebar:
1. **Satu owner key** (key yang dibuat dari menu akun, tidak terkunci ke satu workspace) bisa menjangkau semua
   workspace di akun Tebar itu. Gerbang mengirim header `Tebar-Profile` sesuai `workspace` yang dipilih.
2. **Beberapa key**: satu per akun Tebar, atau *profile key* yang terkunci di satu workspace. Masing-masing jadi
   satu `connection`.

Catatan Tebar: `tebar_create_post` wajib diberi `scheduled_at` atau `publish_now: true`, supaya tidak ada postingan
yang tayang langsung tanpa sengaja. Postingan ke X memotong saldo Tebar (Rp400, Rp4.000 bila ada tautan).

## Yang kamu butuhkan

- Akun Cloudflare (gratis) dan Node.js 22+ di komputermu.
- Untuk Buffer: satu **API key Buffer per akun**. Login ke tiap akun Buffer → Settings → API → buat key.
  Catatan: paket gratis Buffer memberi 1 API key, dan semua key serta koneksi MCP di satu organisasi berbagi kuota
  (150 request per 15 menit, 600 per hari).
- Untuk Tebar: **API key Tebar** (`tb_live_...`). Di dashboard Tebar buka menu akun → API key → Buat API key.
  Pilih **baca dan tulis** kalau mau memposting. Key dari menu akun adalah *owner key* yang bisa menjangkau semua
  workspace; key dari menu **⋯** sebuah workspace terkunci di workspace itu. Semua key dan koneksi MCP di satu akun
  Tebar berbagi kuota (60 request/menit + 5 per akun sosmed aktif, maksimal 600).

## Deploy (sekali saja)

```bash
git clone https://github.com/esarijal/mcp-gate && cd mcp-gate
npm install
npx wrangler login
```

**1. Buat penyimpanan KV untuk OAuth**, lalu tempel `id` yang muncul ke `wrangler.jsonc` (bagian `kv_namespaces`):
```bash
npx wrangler kv namespace create OAUTH_KV
```

**2. Deploy pertama** untuk mendapatkan URL Worker:
```bash
npx wrangler deploy
```
Catat URL-nya, misalnya `https://mcp-gate.namamu.workers.dev`. Ganti nilai `PUBLIC_URL` di `wrangler.jsonc` dengan URL itu.

**3. Isi rahasia.** Passphrase minimal 32 karakter; simpan di password manager.
```bash
openssl rand -base64 33                      # contoh cara membuat passphrase acak
npx wrangler secret put OWNER_PASSPHRASE

# Satu per akun Buffer. Bagian setelah BUFFER_KEY_ menjadi label akun.
npx wrangler secret put BUFFER_KEY_KAWANCERITAMU
npx wrangler secret put BUFFER_KEY_ESARIJAL

# Satu per API key Tebar. Bagian setelah TEBAR_KEY_ menjadi label koneksi.
npx wrangler secret put TEBAR_KEY_ESARIJAL
```

**4. Deploy ulang** supaya `PUBLIC_URL` terpakai:
```bash
npx wrangler deploy
```

## Menyambungkan ke Claude

**1. Buat kredensial konektor.** Buka `https://mcp-gate.namamu.workers.dev/setup`, masukkan passphrase,
lalu salin **Client ID** dan **Client Secret** yang muncul (secret hanya tampil sekali).

**2. Tambahkan konektor di Claude.** Buka Settings → Connectors → Add custom connector:
- URL: `https://mcp-gate.namamu.workers.dev/mcp`
- Advanced settings: tempel OAuth Client ID dan OAuth Client Secret dari langkah 1.

**3. Klik Connect.** Halaman persetujuan mcp-gate terbuka. Pastikan tujuan akses tertulis `claude.ai`,
pilih izin (baca saja, atau baca + tulis), masukkan passphrase, lalu klik **Izinkan**.

Catatan:
- Menjalankan `/setup` lagi akan **mencabut** kredensial lama beserta semua koneksinya. Pakai ini juga untuk
  memutus semua koneksi kalau curiga ada yang bocor.
- claude.ai dan claude.com memakai kredensial yang sama. Menyambung dari salah satunya akan menggantikan koneksi di yang lain.
- Pendaftaran klien otomatis (DCR) sengaja dimatikan demi keamanan. Kalau aplikasimu tidak punya kolom
  Client ID/Secret, aktifkan dengan var `ENABLE_DCR="true"`. Itu membuka endpoint `/oauth/register` ke publik,
  meski tetap dibatasi rate limit dan allowlist redirect.

## Menambah akun Buffer atau koneksi Tebar baru

```bash
npx wrangler secret put BUFFER_KEY_NAMAAKUNBARU
npx wrangler secret put TEBAR_KEY_NAMAKONEKSIBARU
```
Tidak perlu deploy ulang dan tidak perlu menyambung ulang di Claude. Workspace Tebar baru yang dibuat di dashboard
langsung terjangkau oleh owner key tanpa mengubah apa pun di gerbang.

## Menambah layanan lain (Gmail, dll.)

Buat folder `src/modules/<layanan>/` yang mengekspor daftar `Tool` (lihat `src/modules/buffer/tools.ts` sebagai contoh),
lalu daftarkan di `src/modules/index.ts`. Setiap tool wajib punya `scope` (`mcp:read` atau `mcp:write`) dan
`inputSchema` yang ketat; argumen divalidasi otomatis sebelum handler dipanggil.

## Keamanan

Ringkasan kontrol ada di [SECURITY-DESIGN.md](SECURITY-DESIGN.md). Hal yang perlu kamu jaga:

- **Passphrase = kunci semua akun.** Panjang, acak, dan jangan dipakai di tempat lain.
- Beri izin **baca saja** kalau koneksi itu tidak perlu memposting.
- Curiga key bocor? Buat ulang API key di Buffer atau cabut key di Tebar, lalu `wrangler secret put` lagi.
- Owner key Tebar menjangkau semua workspace. Kalau satu koneksi cukup satu workspace, pakai profile key.
- Mencabut semua koneksi: jalankan `/setup` lagi. Kalau passphrase yang bocor, ganti dulu `OWNER_PASSPHRASE`.

## Pengembangan

```bash
cp .dev.vars.example .dev.vars     # isi nilai uji; tambahkan PUBLIC_URL=http://localhost:8787
npm run typecheck
npm test                            # tes unit
npm run dev                         # jalankan lokal di http://localhost:8787
BASE=http://localhost:8787 PASS=<passphrase-uji> npm run test:e2e   # tes OAuth & serangan end-to-end
```

Lisensi: MIT
