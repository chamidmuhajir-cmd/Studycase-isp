/**
 * Backend ISP Regional Grant: grant yang dibuka pusat, proposal regional, keputusan, pencairan, dan laporan.
 *
 * Pasang sebagai project Apps Script BARU, terpisah dari Akun.gs:
 *   1. Buka https://script.new, hapus isinya, tempel seluruh file ini, lalu simpan.
 *   2. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *   3. Salin URL yang berakhiran /exec ke API_URL di pendanaan/index.html.
 *
 * Saat pertama dibuka, script membuat sendiri satu sheet dan satu folder Drive di akun pemasang.
 * Keduanya privat dan harus tetap privat, karena berisi nomor rekening dan bukti transaksi.
 */
const SITE_URL = "https://chamidmuhajir-cmd.github.io/Studycase-isp/pendanaan/";
// Sheet jawaban form data pengurus. ID aslinya tidak ditulis di repo publik. Isi di Apps Script saat memasang.
const REGIONAL_SPREADSHEET = "ID_SHEET_REGIONAL";
const NASIONAL_SPREADSHEET = "ID_SHEET_NASIONAL";
const CC_EMAIL = "EMAIL_TEMBUSAN";
const TZ = "Asia/Jakarta";

const CODE_TTL_SECONDS = 10 * 60;
const RESEND_WAIT_SECONDS = 60;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODES_PER_HOUR = 5;
const TOKEN_DAYS = 14;
const USER_CACHE_SECONDS = 5 * 60;
const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_UPLOADS_PER_HOUR = 60;
const MAX_ITEMS = 60;
const MAX_AMOUNT = 1e10;
const FILE_TYPES = ["application/pdf", "image/jpeg", "image/png"];
const GRANT_TYPES = ["Seed Grant", "Education Grant", "Collaboration Grant", "Event Grant"];
const PUSAT_ROLES = ["Admin", "Penyetuju", "Bendahara"];

const TABS = {
  Grant: ["ID", "Nama", "Jenis", "Deskripsi", "Sponsor", "Plafon", "Total_Dana", "Tutup", "Persen_Kas", "Syarat_Khusus", "Status", "Dibuat_Oleh"],
  Pengaturan: ["Kunci", "Nilai", "Keterangan"],
  Akses: ["Email", "Nama", "Peran", "Regional"],
  Pengajuan: ["Kode", "Status", "Dibuat", "Regional", "Pengaju", "Email", "WA", "Ketua_Menyetujui", "Grant_ID", "Grant", "Judul", "Tujuan", "Tanggal_Acara",
    "Tempat", "Target_Peserta", "Total_RAB", "Dana_Lain", "Dana_Diminta", "Bank", "No_Rekening", "Atas_Nama", "Dana_Disetujui", "Dana_Acara", "Dana_Kas", "Rencana_Kekurangan", "Catatan_Pusat",
    "Diputus_Oleh", "Tanggal_Cair", "Tanggal_Kas", "Batas_Laporan", "Lap_Peserta", "Lap_Ringkasan", "Lap_Dana_Lain", "Lap_Realisasi", "Sisa_Dana", "Lap_Dikirim"],
  RAB: ["Kode", "Uraian", "Jumlah", "Harga", "Total"],
  Realisasi: ["Kode", "Uraian", "Jumlah", "Harga", "Total"],
  Berkas: ["ID", "Kode", "Jenis", "Nama", "Tipe", "Email", "Waktu"],
  Riwayat: ["Waktu", "Kode", "Oleh", "Kejadian", "Catatan"]
};

// Isi awal. Semuanya masih usulan dan bisa diubah langsung di sheet, tanpa mengubah kode.
const SEED = {
  Grant: [
    ["G1", "Acara inisiatif regional", "Seed Grant", "Pendanaan untuk acara yang dirancang sendiri oleh regional, seperti kelas saham, oprec, atau kolaborasi kampus. Proposal bisa dikirim kapan saja.", "", "", "", "", "", "Lampirkan susunan acara", "Buka", ""]
  ],
  Pengaturan: [
    ["Status_Ketentuan", "Usulan", "Tulis Resmi jika syarat dan ketentuan sudah disetujui. Selama masih Usulan, web menampilkan tanda bahwa ketentuannya belum final."],
    ["Min_Hari_Pengajuan", 14, "Pengajuan paling lambat berapa hari sebelum acara."],
    ["Batas_Hari_Laporan", 14, "Laporan paling lambat berapa hari setelah acara."],
    ["Persen_Kas", 20, "Berapa persen dari grant yang menjadi dana kas regional. Ditransfer setelah report disetujui. Sisanya adalah dana acara yang ditransfer di awal. Bisa dibedakan per grant lewat kolom Persen_Kas di tab Grant."],
    ["Syarat_Umum", "Terdaftar di data pengurus ISP\nKetua regional sudah setuju\nProposal acara, sebaiknya PDF\nBudget per barang atau jasa\nTidak punya report yang lewat deadline", "Satu syarat per baris."],
    ["Syarat_Laporan", "Rincian pengeluaran sebenarnya\nFoto nota atau bukti transfer\nFoto kegiatan\nJumlah peserta yang hadir\nBukti pengembalian jika ada sisa dana acara", "Satu syarat per baris."],
    ["Rekening_Pengembalian", "", "Rekening untuk mengembalikan sisa dana. Hanya tampil ke pengaju yang sudah login."],
    ["Email_CC", CC_EMAIL, "Tembusan semua email pemberitahuan. Boleh dikosongkan."]
  ]
};

/** Boleh dibuka tanpa login, jadi isinya hanya grant dan syarat. */
function doGet() {
  try {
    return json_(Object.assign({ ok: true }, publicInfo_()));
  } catch (err) {
    console.error(err);
    return json_({ ok: false, message: "Server sedang bermasalah. Coba lagi sebentar lagi." });
  }
}

function doPost(e) {
  try {
    const body = JSON.parse(e.postData.contents);
    // Ketiganya tidak mengubah pengajuan, jadi tidak perlu mengantre di belakang orang lain.
    if (body.action === "DATA") return json_(withUser_(body, data_));
    if (body.action === "UPLOAD") return json_(withUser_(body, upload_));
    if (body.action === "FILE") return json_(withUser_(body, file_));
    return json_(locked_(() => {
      switch (body.action) {
        case "REQUEST_CODE": return requestCode_(body);
        case "CONFIRM_CODE": return confirmCode_(body);
        case "SUBMIT": return withUser_(body, submit_);
        case "CANCEL": return withUser_(body, cancel_);
        case "SAVE_GRANT": return withUser_(body, saveGrant_);
        case "ACCEPT_OFFER": return withUser_(body, acceptOffer_);
        case "DECIDE": return withUser_(body, decide_);
        case "DISBURSE": return withUser_(body, disburse_);
        case "REPORT": return withUser_(body, report_);
        case "REVIEW_REPORT": return withUser_(body, reviewReport_);
        default: return fail_("Aksi tidak dikenal.");
      }
    }));
  } catch (err) {
    if (err && err.userMessage) return json_({ ok: false, message: err.userMessage });
    console.error(err);
    return json_({ ok: false, message: "Server sedang bermasalah. Coba lagi sebentar lagi." });
  }
}

// ---------- Login lewat kode email ----------

function requestCode_(body) {
  const email = cleanEmail_(body.email);
  const user = findUser_(email);
  if (!user) return { ok: false, notPengurus: true, message: "Email ini belum ada di data pengurus ISP." };

  const cache = CacheService.getScriptCache();
  if (cache.get(key_("wait", email))) return { ok: true, message: "Kode baru saja dikirim. Cek juga folder Spam." };
  const sent = Number(cache.get(key_("count", email)) || 0);
  if (sent >= MAX_CODES_PER_HOUR) return { ok: false, message: "Terlalu sering meminta kode. Coba lagi sekitar 1 jam lagi." };

  const code = String(parseInt(hash_(Utilities.getUuid() + Utilities.getUuid()).slice(0, 12), 16) % 1000000).padStart(6, "0");
  MailApp.sendEmail({
    to: email,
    name: "ISP Regional Grant",
    subject: "Kode masuk ISP Regional Grant",
    body: "Halo " + user.nama + ",\n\nKode masuk Anda: " + code +
      "\n\nKode berlaku 10 menit. Jangan bagikan kode ini ke siapa pun.\nJika Anda tidak memintanya, abaikan email ini.\n\nISP Nasional"
  });
  cache.put(key_("code", email), JSON.stringify({ hash: hash_(email + code), attempts: 0, expires: Date.now() + CODE_TTL_SECONDS * 1000 }), CODE_TTL_SECONDS);
  cache.put(key_("wait", email), "1", RESEND_WAIT_SECONDS);
  cache.put(key_("count", email), String(sent + 1), 60 * 60);
  return { ok: true, message: "Kode sudah dikirim ke email Anda. Cek juga folder Spam." };
}

function confirmCode_(body) {
  const email = cleanEmail_(body.email);
  const cache = CacheService.getScriptCache();
  const saved = JSON.parse(cache.get(key_("code", email)) || "null");
  const bad = { ok: false, message: "Kode salah atau sudah kedaluwarsa. Minta kode baru jika perlu." };
  if (!saved || saved.expires <= Date.now()) return bad;
  if (hash_(email + String(body.code || "").trim()) !== saved.hash) {
    saved.attempts++;
    if (saved.attempts >= MAX_CODE_ATTEMPTS) cache.remove(key_("code", email));
    else cache.put(key_("code", email), JSON.stringify(saved), Math.max(1, Math.ceil((saved.expires - Date.now()) / 1000)));
    return bad;
  }
  cache.remove(key_("code", email));
  return { ok: true, email: email, token: makeToken_(email, Date.now() + TOKEN_DAYS * 86400000) };
}

function makeToken_(email, expires) {
  const signature = Utilities.computeHmacSha256Signature(email + "|" + expires, tokenSecret_());
  return expires + "." + Utilities.base64EncodeWebSafe(signature);
}

function tokenSecret_() {
  const props = PropertiesService.getScriptProperties();
  let secret = props.getProperty("TOKEN_SECRET");
  if (!secret) {
    secret = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty("TOKEN_SECRET", secret);
  }
  return secret;
}

/** Peran dibaca ulang di setiap permintaan, jadi akses yang dicabut di sheet berlaku paling lama 5 menit kemudian. */
function withUser_(body, action) {
  const email = cleanEmail_(body.email);
  const expires = Number(String(body.token || "").split(".")[0]);
  const valid = email && expires > Date.now() && makeToken_(email, expires) === body.token;
  const user = valid ? findUser_(email) : null;
  if (!user) return { ok: false, needLogin: true, message: "Silakan masuk lagi." };
  return action(body, user);
}

/** Tab Akses menentukan peran pusat, dan bisa membetulkan regional yang salah di form pengurus. */
function findUser_(email) {
  if (!email) return null;
  const cache = CacheService.getScriptCache();
  const saved = cache.get(key_("user", email));
  if (saved) return JSON.parse(saved);

  const access = rows_("Akses").filter(r => cleanEmail_(r.Email) === email)[0];
  const regional = pengurus_(REGIONAL_SPREADSHEET, email);
  const nasional = access || regional ? null : pengurus_(NASIONAL_SPREADSHEET, email);
  if (!access && !regional && !nasional) return null;

  const role = access && PUSAT_ROLES.indexOf(String(access.Peran).trim()) >= 0 ? String(access.Peran).trim() : "";
  const user = {
    email: email,
    nama: String((access && access.Nama) || (regional || nasional || {}).nama || email),
    regional: cleanRegional_((access && access.Regional) || (regional || {}).regional),
    jabatan: (regional || {}).jabatan || "",
    peran: role
  };
  cache.put(key_("user", email), JSON.stringify(user), USER_CACHE_SECONDS);
  return user;
}

/** Hanya kolom yang diperlukan yang dibaca, karena form pengurus juga berisi data pribadi. Isian terakhir yang dipakai. */
function pengurus_(id, email) {
  const sheet = SpreadsheetApp.openById(id).getSheets()[0];
  const count = sheet.getLastRow() - 1;
  if (count < 1) return null;
  const titles = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0].map(t => String(t).trim());
  const column = i => i < 0 ? [] : sheet.getRange(2, i + 1, count, 1).getValues().map(r => String(r[0]).trim());
  const emails = titles.map((t, i) => /^email\b/i.test(t) ? i : -1).filter(i => i >= 0).map(column);
  if (!emails.length) throw new Error("Kolom email tidak ditemukan di data pengurus " + id);
  let row = -1;
  for (let i = 0; i < count; i++) if (emails.some(c => cleanEmail_(c[i]) === email)) row = i;
  if (row < 0) return null;
  const pick = pattern => column(titles.findIndex(t => pattern.test(t)))[row] || "";
  return { nama: pick(/^nama lengkap/i), regional: pick(/^asal regional/i), jabatan: pick(/^kedudukan/i) };
}

/** "ISP SEMARANG " dan "semarang" harus terbaca sebagai regional yang sama. */
function cleanRegional_(value) {
  const name = String(value || "").trim().toLowerCase().replace(/\s+/g, " ").replace(/^(isp|regional|kabupaten|kota)\s+/, "").replace(/^(isp|regional)\s+/, "");
  if (name === "solo") return "Surakarta";
  return name.replace(/(^|\s)\S/g, c => c.toUpperCase());
}

// ---------- Membaca data ----------

function publicInfo_() {
  const set = settings_();
  const used = usedFunds_();
  return {
    jenisGrant: GRANT_TYPES,
    grants: rows_("Grant").map(g => ({
      id: String(g.ID), nama: String(g.Nama), jenis: String(g.Jenis), deskripsi: String(g.Deskripsi), sponsor: String(g.Sponsor), syarat: lines_(g.Syarat_Khusus),
      plafon: Number(g.Plafon) || 0, total: Number(g.Total_Dana) || 0, sisa: Number(g.Total_Dana) ? Math.max(0, Number(g.Total_Dana) - (used[g.ID] || 0)) : null,
      persenKas: kasPercent_(g, set), tutup: day_(g.Tutup), buka: isOpen_(g)
    })),
    aturan: {
      resmi: String(set.Status_Ketentuan).trim().toLowerCase() === "resmi",
      minHari: Number(set.Min_Hari_Pengajuan) || 0,
      batasLaporan: Number(set.Batas_Hari_Laporan) || 0,
      persenKas: kasPercent_({ Persen_Kas: "" }, set),
      syaratUmum: lines_(set.Syarat_Umum),
      syaratLaporan: lines_(set.Syarat_Laporan)
    }
  };
}

function isOpen_(g) {
  return String(g.Status).trim().toLowerCase() === "buka" && (!day_(g.Tutup) || day_(g.Tutup) >= today_());
}

/** Dana yang sudah dijanjikan per grant. Tawaran sebagian ikut dihitung supaya dananya tidak ditawarkan dua kali. */
function usedFunds_() {
  const used = {};
  rows_("Pengajuan").filter(p => ["Ditolak", "Dibatalkan"].indexOf(p.Status) < 0).forEach(p => {
    used[p.Grant_ID] = (used[p.Grant_ID] || 0) + (Number(p.Dana_Disetujui) || 0);
  });
  return used;
}

/** Dibatasi 90 supaya salah ketik di sheet tidak menghabiskan dana acara. */
function kasPercent_(grant, set) {
  const own = String(grant.Persen_Kas).trim();
  return Math.min(90, Math.max(0, Number(own === "" ? set.Persen_Kas : own) || 0));
}

function settings_() {
  const out = {};
  rows_("Pengaturan").forEach(r => { out[r.Kunci] = r.Nilai; });
  return out;
}

function data_(body, user) {
  const pusat = Boolean(user.peran);
  const mine = rows_("Pengajuan").filter(p => pusat || p.Email === user.email || (user.regional && p.Regional === user.regional));
  const tabs = { RAB: rows_("RAB"), Realisasi: rows_("Realisasi"), Berkas: rows_("Berkas"), Riwayat: rows_("Riwayat") };
  const today = today_();
  const items = mine.map(p => {
    // Rekening, WA, dan berkas hanya untuk pengaju dan pusat, bukan untuk pengurus lain di regional yang sama.
    const full = pusat || p.Email === user.email;
    const of = name => tabs[name].filter(r => r.Kode === p.Kode);
    const budget = name => of(name).map(r => ({ uraian: String(r.Uraian), jumlah: Number(r.Jumlah), harga: Number(r.Harga), total: Number(r.Total) }));
    return {
      kode: p.Kode, status: p.Status, dibuat: p.Dibuat, regional: p.Regional, pengaju: p.Pengaju, milikku: p.Email === user.email, lengkap: full,
      ketua: p.Ketua_Menyetujui, grantId: String(p.Grant_ID), grant: p.Grant, judul: p.Judul, tujuan: p.Tujuan, tanggal: day_(p.Tanggal_Acara), tempat: p.Tempat,
      target: Number(p.Target_Peserta), totalRab: Number(p.Total_RAB), danaLain: Number(p.Dana_Lain), diminta: Number(p.Dana_Diminta),
      disetujui: p.Dana_Disetujui === "" ? null : Number(p.Dana_Disetujui), acaraDiminta: eventNeed_(p), danaAcara: Number(p.Dana_Acara) || 0, danaKas: Number(p.Dana_Kas) || 0, rencana: p.Rencana_Kekurangan, catatan: p.Catatan_Pusat, tanggalCair: day_(p.Tanggal_Cair), tanggalKas: day_(p.Tanggal_Kas),
      batasLaporan: day_(p.Batas_Laporan), telat: isLate_(p, today),
      email: full ? p.Email : "", wa: full ? String(p.WA) : "", bank: full ? p.Bank : "", rekening: full ? String(p.No_Rekening) : "", atasNama: full ? p.Atas_Nama : "",
      rab: budget("RAB"), realisasi: budget("Realisasi"),
      laporan: p.Lap_Dikirim ? { peserta: Number(p.Lap_Peserta), ringkasan: p.Lap_Ringkasan, danaLain: Number(p.Lap_Dana_Lain), total: Number(p.Lap_Realisasi), sisa: Number(p.Sisa_Dana), dikirim: p.Lap_Dikirim } : null,
      berkas: full ? of("Berkas").map(f => ({ id: f.ID, jenis: f.Jenis, nama: f.Nama, tipe: f.Tipe })) : [],
      riwayat: of("Riwayat").map(r => ({ waktu: r.Waktu, oleh: r.Oleh, kejadian: r.Kejadian, catatan: r.Catatan }))
    };
  }).reverse();
  return Object.assign({
    ok: true,
    user: user,
    today: today,
    rekeningPengembalian: String(settings_().Rekening_Pengembalian || ""),
    items: items
  }, publicInfo_());
}

function isLate_(p, today) {
  return ["Dana cair", "Laporan direvisi"].indexOf(p.Status) >= 0 && day_(p.Batas_Laporan) !== "" && day_(p.Batas_Laporan) < today;
}

// ---------- Grant ----------

function saveGrant_(body, user) {
  if (!can_(user, "Penyetuju")) return fail_("Anda tidak punya akses untuk membuka grant.");
  const f = body.form || {};
  const old = f.id ? rows_("Grant").filter(g => String(g.ID) === String(f.id))[0] : null;
  if (f.id && !old) return fail_("Grant tidak ditemukan.");
  if (GRANT_TYPES.indexOf(f.jenis) < 0) return fail_("Pilih jenis grant terlebih dahulu.");
  const plafon = amount_(f.plafon, "Maksimal per proposal");
  const total = amount_(f.total, "Total dana");
  if (total && plafon > total) return fail_("Maksimal per proposal tidak boleh melebihi total dana.");
  const tutup = f.tutup ? validDay_(f.tutup, "Deadline") : "";
  if (tutup && f.buka && tutup < today_()) return fail_("Deadline sudah lewat. Pilih tanggal lain atau tutup grant ini.");
  const kas = count_(f.persenKas, "Persen dana kas");
  if (kas > 90) return fail_("Dana kas maksimal 90%.");
  const values = {
    Nama: need_(f.nama, "Nama grant", 100), Jenis: f.jenis, Deskripsi: need_(f.deskripsi, "Deskripsi", 1000), Sponsor: text_(f.sponsor, 100),
    Plafon: plafon || "", Total_Dana: total || "", Tutup: tutup, Persen_Kas: kas, Syarat_Khusus: text_(f.syarat, 1000), Status: f.buka ? "Buka" : "Tutup"
  };
  if (old) {
    update_("Grant", old._row, values);
    return { ok: true, id: String(old.ID) };
  }
  const last = rows_("Grant").map(g => Number(String(g.ID).replace(/\D/g, "")) || 0);
  const id = "G" + (Math.max.apply(null, [0].concat(last)) + 1);
  append_("Grant", [Object.assign({ ID: id, Dibuat_Oleh: user.nama }, values)]);
  return { ok: true, id: id };
}

// ---------- Alur proposal ----------

function submit_(body, user) {
  const f = body.form || {};
  const set = settings_();
  const old = f.kode ? find_(f.kode) : null;
  if (old && old.Email !== user.email) return fail_("Hanya pengaju yang bisa mengubah pengajuan ini.");
  if (old && old.Status !== "Perlu revisi") return fail_("Pengajuan ini sedang tidak bisa diubah.");
  if (!user.regional) return fail_("Regional Anda belum tercatat di data pengurus. Hubungi ISP Nasional.");

  const grant = rows_("Grant").filter(g => String(g.ID) === String(f.grantId))[0];
  // Revisi tetap diterima walaupun grant-nya sudah tutup, asal tidak pindah grant.
  if (!grant || (!isOpen_(grant) && !(old && String(old.Grant_ID) === String(grant.ID)))) return fail_("Grant ini sudah tutup. Pilih grant lain.");
  if (!old && rows_("Pengajuan").some(p => p.Regional === user.regional && isLate_(p, today_()))) {
    return fail_("Regional " + user.regional + " masih punya laporan yang lewat batas waktu. Kirim laporan tersebut sebelum mengajukan lagi.");
  }

  const tanggal = validDay_(f.tanggal, "Tanggal acara");
  const min = addDays_(today_(), Number(set.Min_Hari_Pengajuan) || 0);
  // Saat merevisi, tanggal yang sama tetap diterima supaya waktu tinjauan pusat tidak merugikan regional.
  if (tanggal < min && !(old && day_(old.Tanggal_Acara) === tanggal)) return fail_("Tanggal acara paling cepat " + min + ".");

  const rab = budget_(f.rab, "anggaran");
  if (!rab.length) return fail_("Isi rincian anggaran, minimal satu baris.");
  const total = sum_(rab);
  const danaLain = amount_(f.danaLain, "Dana dari sumber lain");
  const acara = total - danaLain;
  // Regional hanya mengisi budget acara. Dana kas ditambahkan di atasnya, sehingga kebutuhan acara tetap tertutup penuh oleh transfer pertama.
  const diminta = Math.round(acara * 100 / (100 - kasPercent_(grant, set)));
  if (acara <= 0) return fail_("Dana yang diajukan harus lebih dari Rp0.");
  const plafon = Number(grant.Plafon) || 0;
  if (plafon && diminta > plafon) return fail_("Dana yang diajukan melebihi batas grant ini, yaitu " + rupiah_(plafon) + " termasuk dana kas.");

  const rekening = String(f.rekening || "").replace(/[\s.-]/g, "");
  if (!/^\d{5,20}$/.test(rekening)) return fail_("Nomor rekening harus berupa angka.");
  if (f.setuju !== true) return fail_("Centang pernyataan persetujuan terlebih dahulu.");
  const files = ownedFiles_(f.berkas, old ? old.Kode : "", user);
  if (!files.some(x => x.Jenis === "Proposal")) return fail_("Unggah proposal kegiatan terlebih dahulu.");

  const values = {
    Status: "Diajukan", Regional: user.regional, Pengaju: user.nama, Email: user.email, WA: need_(f.wa, "Nomor WhatsApp", 30),
    Ketua_Menyetujui: need_(f.ketua, "Nama ketua regional", 100), Grant_ID: String(grant.ID), Grant: String(grant.Nama), Judul: need_(f.judul, "Nama kegiatan", 150),
    Tujuan: need_(f.tujuan, "Tujuan kegiatan", 2000), Tanggal_Acara: tanggal, Tempat: need_(f.tempat, "Tempat", 200),
    Target_Peserta: count_(f.target, "Target peserta"), Total_RAB: total, Dana_Lain: danaLain, Dana_Diminta: diminta,
    Bank: need_(f.bank, "Nama bank", 60), No_Rekening: rekening, Atas_Nama: need_(f.atasNama, "Nama pemilik rekening", 100), Catatan_Pusat: ""
  };
  let kode = old && old.Kode;
  if (old) {
    update_("Pengajuan", old._row, values);
  } else {
    kode = nextCode_();
    append_("Pengajuan", [Object.assign({ Kode: kode, Dibuat: now_() }, values)]);
  }
  replaceBudget_("RAB", kode, rab);
  attachFiles_(files, kode, ["Proposal", "Lampiran"]);
  log_(kode, user, old ? "Proposal direvisi" : "Proposal dikirim", "");
  notifyPusat_(["Admin", "Penyetuju"], (old ? "Revisi proposal " : "Proposal baru ") + kode + " dari ISP " + user.regional,
    values.Judul + "\nDana diminta: " + rupiah_(diminta) + "\nTanggal acara: " + tanggal);
  return { ok: true, kode: kode };
}

/** Kebutuhan acara yang diajukan, di luar dana kas. */
function eventNeed_(p) {
  return Number(p.Total_RAB) - Number(p.Dana_Lain);
}

function cancel_(body, user) {
  const p = find_(body.kode);
  if (!p || p.Email !== user.email) return fail_("Pengajuan tidak ditemukan.");
  if (["Diajukan", "Perlu revisi", "Tawaran sebagian"].indexOf(p.Status) < 0) return fail_("Pengajuan yang sudah diputus tidak bisa dibatalkan di sini. Hubungi ISP Nasional.");
  update_("Pengajuan", p._row, { Status: "Dibatalkan" });
  log_(p.Kode, user, "Proposal dibatalkan", "");
  return { ok: true };
}

function decide_(body, user) {
  if (!can_(user, "Penyetuju")) return fail_("Anda tidak punya akses untuk memutuskan pengajuan.");
  const p = find_(body.kode);
  if (!p || p.Status !== "Diajukan") return fail_("Pengajuan ini sudah diproses. Muat ulang halaman.");
  const status = { penuh: "Disetujui", sebagian: "Tawaran sebagian", revisi: "Perlu revisi", tolak: "Ditolak" }[body.keputusan];
  if (!status) return fail_("Pilih keputusan terlebih dahulu.");
  const diminta = Number(p.Dana_Diminta);
  const catatan = body.keputusan === "penuh" ? text_(body.catatan, 1000) : need_(body.catatan, "Catatan untuk regional", 1000);
  const values = { Status: status, Catatan_Pusat: catatan, Diputus_Oleh: user.nama };
  const danai = body.keputusan === "penuh" || body.keputusan === "sebagian";
  if (danai) {
    const jumlah = body.keputusan === "penuh" ? diminta : amount_(body.jumlah, "Dana yang ditawarkan");
    if (body.keputusan === "sebagian" && (jumlah <= 0 || jumlah >= diminta)) return fail_("Dana sebagian harus lebih dari Rp0 dan kurang dari " + rupiah_(diminta) + ".");
    const grant = rows_("Grant").filter(g => String(g.ID) === String(p.Grant_ID))[0];
    const sisa = grant && Number(grant.Total_Dana) ? Number(grant.Total_Dana) - (usedFunds_()[p.Grant_ID] || 0) : Infinity;
    if (jumlah > sisa) return fail_("Sisa dana grant ini tinggal " + rupiah_(Math.max(0, sisa)) + ".");
    // Perbandingan saat diajukan yang dipakai, supaya perubahan Persen_Kas di sheet tidak mengubah proposal yang sudah masuk.
    values.Dana_Disetujui = jumlah;
    values.Dana_Acara = Math.round(jumlah * eventNeed_(p) / diminta);
    values.Dana_Kas = jumlah - values.Dana_Acara;
  }
  update_("Pengajuan", p._row, values);
  const extra = danai ? rupiah_(values.Dana_Disetujui) + " dari " + rupiah_(diminta) + " (dana acara " + rupiah_(values.Dana_Acara) + ", dana kas " + rupiah_(values.Dana_Kas) + ")" : "";
  log_(p.Kode, user, status, [extra, catatan].filter(Boolean).join(". "));
  notifyPengaju_(p, "Proposal " + p.Kode + ": " + status, [extra && "Dana: " + extra, catatan && "Catatan: " + catatan,
    status === "Tawaran sebagian" && "Buka web untuk menerima atau menolak tawaran ini."].filter(Boolean).join("\n"));
  if (status === "Disetujui") notifyReady_(p, "dana acara", values.Dana_Acara);
  return { ok: true };
}

/** Dana sebagian baru dicairkan setelah regional memastikan acaranya tetap bisa jalan. */
function acceptOffer_(body, user) {
  const p = find_(body.kode);
  if (!p || p.Email !== user.email) return fail_("Hanya pengaju yang bisa menjawab tawaran ini.");
  if (p.Status !== "Tawaran sebagian") return fail_("Tawaran ini sudah dijawab. Muat ulang halaman.");
  const rencana = need_(body.rencana, "Rencana menutup kekurangan", 1000);
  update_("Pengajuan", p._row, { Status: "Disetujui", Rencana_Kekurangan: rencana });
  log_(p.Kode, user, "Tawaran diterima", rencana);
  notifyReady_(p, "dana acara", p.Dana_Acara);
  return { ok: true };
}

function notifyReady_(p, jenis, jumlah) {
  notifyPusat_(["Admin", "Bendahara"], "Siap ditransfer: " + jenis + " " + p.Kode + " ISP " + p.Regional, p.Judul + "\nJumlah: " + rupiah_(jumlah));
}

/** Dua tahap: dana acara setelah proposal disetujui, lalu dana kas setelah report disetujui. */
function disburse_(body, user) {
  if (!can_(user, "Bendahara")) return fail_("Anda tidak punya akses untuk mencatat pencairan.");
  const p = find_(body.kode);
  const kas = Boolean(p) && p.Status === "Laporan disetujui";
  if (!p || (p.Status !== "Disetujui" && !kas)) return fail_("Pengajuan ini tidak sedang menunggu pencairan. Muat ulang halaman.");
  const tanggal = validDay_(body.tanggal, "Tanggal transfer");
  if (tanggal > today_()) return fail_("Tanggal transfer tidak boleh di masa depan.");
  const jenis = kas ? "Bukti transfer kas" : "Bukti transfer";
  const files = ownedFiles_(body.berkas, "", user).filter(f => f.Jenis === jenis);
  if (!files.length) return fail_("Unggah bukti transfer terlebih dahulu.");
  const jumlah = kas ? p.Dana_Kas : p.Dana_Acara;
  let pesan = "Jumlah: " + rupiah_(jumlah);
  if (kas) {
    update_("Pengajuan", p._row, { Status: "Selesai", Tanggal_Kas: tanggal });
  } else {
    const event = day_(p.Tanggal_Acara);
    const batas = addDays_(tanggal > event ? tanggal : event, Number(settings_().Batas_Hari_Laporan) || 0);
    update_("Pengajuan", p._row, { Status: "Dana cair", Tanggal_Cair: tanggal, Batas_Laporan: batas });
    pesan += "\nBatas kirim laporan: " + batas;
    if (Number(p.Dana_Kas)) pesan += "\nDana kas " + rupiah_(p.Dana_Kas) + " ditransfer setelah report disetujui.";
  }
  attachFiles_(files, p.Kode, []);
  log_(p.Kode, user, kas ? "Dana kas cair" : "Dana acara cair", rupiah_(jumlah) + " ditransfer " + tanggal);
  notifyPengaju_(p, (kas ? "Dana kas " : "Dana acara ") + p.Kode + " sudah ditransfer", pesan);
  return { ok: true };
}

function report_(body, user) {
  const f = body.form || {};
  const p = find_(f.kode);
  if (!p || p.Email !== user.email) return fail_("Hanya pengaju yang bisa mengirim laporan ini.");
  if (["Dana cair", "Laporan direvisi"].indexOf(p.Status) < 0) return fail_("Laporan untuk pengajuan ini sedang tidak bisa dikirim.");

  // Baris boleh kosong jika acaranya batal. Seluruh dana acara lalu dihitung sebagai sisa.
  const items = budget_(f.realisasi, "pengeluaran");
  const total = sum_(items);
  const danaLain = amount_(f.danaLain, "Dana dari sumber lain");
  const cair = Number(p.Dana_Acara);
  const sisa = Math.max(0, Math.min(cair, cair + danaLain - total));
  const files = ownedFiles_(f.berkas, p.Kode, user);
  const has = jenis => files.some(x => x.Jenis === jenis);
  if (total > 0 && !has("Nota")) return fail_("Unggah nota atau bukti pengeluaran terlebih dahulu.");
  if (total > 0 && !has("Foto kegiatan")) return fail_("Unggah minimal satu foto kegiatan.");
  if (sisa > 0 && !has("Bukti pengembalian")) return fail_("Ada sisa dana acara " + rupiah_(sisa) + ". Unggah bukti pengembaliannya terlebih dahulu.");

  update_("Pengajuan", p._row, {
    Status: "Laporan masuk", Lap_Peserta: count_(f.peserta, "Jumlah peserta"), Lap_Ringkasan: need_(f.ringkasan, "Ringkasan kegiatan", 3000),
    Lap_Dana_Lain: danaLain, Lap_Realisasi: total, Sisa_Dana: sisa, Lap_Dikirim: now_(), Catatan_Pusat: ""
  });
  replaceBudget_("Realisasi", p.Kode, items);
  attachFiles_(files, p.Kode, ["Nota", "Foto kegiatan", "Bukti pengembalian"]);
  log_(p.Kode, user, "Report dikirim", "Pengeluaran " + rupiah_(total) + ", sisa " + rupiah_(sisa));
  notifyPusat_(["Admin", "Bendahara"], "Report masuk: " + p.Kode + " ISP " + p.Regional, p.Judul + "\nPengeluaran: " + rupiah_(total) + "\nSisa dana: " + rupiah_(sisa));
  return { ok: true };
}

function reviewReport_(body, user) {
  if (!can_(user, "Bendahara")) return fail_("Anda tidak punya akses untuk memeriksa laporan.");
  const p = find_(body.kode);
  if (!p || p.Status !== "Laporan masuk") return fail_("Laporan ini sudah diproses. Muat ulang halaman.");
  const terima = body.keputusan === "terima";
  const catatan = terima ? text_(body.catatan, 1000) : need_(body.catatan, "Catatan untuk regional", 1000);
  // Acara yang batal tidak punya pengeluaran, jadi dana kasnya tidak ikut cair.
  const batal = terima && !Number(p.Lap_Realisasi);
  const kas = terima && !batal ? Number(p.Dana_Kas) : 0;
  const values = { Status: !terima ? "Laporan direvisi" : kas ? "Laporan disetujui" : "Selesai", Catatan_Pusat: catatan };
  if (batal) values.Dana_Kas = 0;
  update_("Pengajuan", p._row, values);
  log_(p.Kode, user, terima ? "Report disetujui" : "Report perlu revisi", catatan);
  notifyPengaju_(p, "Report " + p.Kode + (terima ? " disetujui" : " perlu direvisi"),
    [kas && "Dana kas " + rupiah_(kas) + " akan ditransfer oleh ISP Nasional.", catatan && "Catatan: " + catatan].filter(Boolean).join("\n"));
  if (kas) notifyReady_(p, "dana kas", kas);
  return { ok: true };
}

function can_(user, role) {
  return user.peran === "Admin" || user.peran === role;
}

// ---------- Berkas ----------

const FILE_KINDS = ["Proposal", "Lampiran", "Bukti transfer", "Bukti transfer kas", "Nota", "Foto kegiatan", "Bukti pengembalian"];

function upload_(body, user) {
  if (FILE_KINDS.indexOf(body.jenis) < 0) return fail_("Jenis berkas tidak dikenal.");
  if (FILE_TYPES.indexOf(body.tipe) < 0) return fail_("Berkas harus PDF, JPG, atau PNG.");
  const cache = CacheService.getScriptCache();
  const uploads = Number(cache.get(key_("upload", user.email)) || 0);
  if (uploads >= MAX_UPLOADS_PER_HOUR) return fail_("Terlalu banyak unggahan. Coba lagi sekitar 1 jam lagi.");
  const bytes = Utilities.base64Decode(String(body.isi || ""));
  if (!bytes.length || bytes.length > MAX_FILE_BYTES) return fail_("Ukuran berkas maksimal 5 MB.");
  if (!matchesType_(bytes, body.tipe)) return fail_("Isi berkas tidak cocok dengan jenisnya. Simpan ulang sebagai PDF, JPG, atau PNG.");
  cache.put(key_("upload", user.email), String(uploads + 1), 60 * 60);

  const nama = text_(body.nama, 120).replace(/[\\/:*?"<>|]/g, "_") || "berkas";
  const file = folder_().createFile(Utilities.newBlob(bytes, body.tipe, (user.regional || "Pusat") + " - " + body.jenis + " - " + nama));
  locked_(() => append_("Berkas", [{ ID: file.getId(), Kode: "", Jenis: body.jenis, Nama: nama, Tipe: body.tipe, Email: user.email, Waktu: now_() }]));
  return { ok: true, berkas: { id: file.getId(), jenis: body.jenis, nama: nama, tipe: body.tipe } };
}

/** Jenis berkas dari browser bisa dipalsukan, jadi byte pertamanya ikut diperiksa. */
function matchesType_(bytes, type) {
  const start = { "application/pdf": [0x25, 0x50, 0x44, 0x46], "image/jpeg": [0xff, 0xd8, 0xff], "image/png": [0x89, 0x50, 0x4e, 0x47] }[type];
  return start.every((b, i) => ((bytes[i] + 256) % 256) === b);
}

function file_(body, user) {
  const row = rows_("Berkas").filter(f => f.ID === body.id)[0];
  const item = row && row.Kode ? find_(row.Kode) : null;
  const allowed = row && (row.Email === user.email || (item && (user.peran || item.Email === user.email)));
  if (!allowed) return fail_("Berkas tidak ditemukan.");
  return { ok: true, nama: row.Nama, tipe: row.Tipe, isi: Utilities.base64Encode(DriveApp.getFileById(row.ID).getBlob().getBytes()) };
}

/** Berkas yang disebut di formulir harus milik pengirim, dan belum dipakai di pengajuan lain. */
function ownedFiles_(ids, kode, user) {
  const wanted = (Array.isArray(ids) ? ids : []).map(String);
  const files = rows_("Berkas").filter(f => wanted.indexOf(String(f.ID)) >= 0);
  if (files.length !== wanted.length || files.some(f => f.Email !== user.email || (f.Kode && f.Kode !== kode))) fail_("Ada berkas yang tidak dikenali. Unggah ulang berkasnya.");
  return files;
}

/** Berkas lama dengan jenis di replaceKinds yang tidak ikut dikirim lagi dilepas dari pengajuan. Filenya tetap ada di Drive. */
function attachFiles_(files, kode, replaceKinds) {
  const keep = files.map(f => f.ID);
  rows_("Berkas").forEach(f => {
    if (keep.indexOf(f.ID) >= 0) update_("Berkas", f._row, { Kode: kode });
    else if (f.Kode === kode && replaceKinds.indexOf(f.Jenis) >= 0) update_("Berkas", f._row, { Kode: "", Email: "dilepas dari " + kode });
  });
}

function folder_() {
  spreadsheet_();
  return DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty("FOLDER_ID"));
}

// ---------- Email pemberitahuan ----------

function notifyPengaju_(p, subject, detail) {
  notify_([p.Email], subject, "Halo " + p.Pengaju + ",\n\n" + p.Judul + "\n" + (detail ? detail + "\n" : ""));
}

function notifyPusat_(roles, subject, detail) {
  const to = rows_("Akses").filter(r => roles.indexOf(String(r.Peran).trim()) >= 0).map(r => cleanEmail_(r.Email)).filter(Boolean);
  if (to.length) notify_(to, subject, detail + "\n");
}

/** Data sudah tersimpan saat email dikirim, jadi email yang gagal tidak boleh membatalkannya. Nomor rekening tidak pernah ditulis di email. */
function notify_(to, subject, text) {
  try {
    const message = { to: to.join(","), name: "ISP Regional Grant", subject: subject, body: text + "\nBuka: " + SITE_URL + "\n\nISP Nasional" };
    const cc = cleanEmail_(settings_().Email_CC);
    if (/^[^\s@]+@[^\s@]+$/.test(cc)) message.cc = cc;
    MailApp.sendEmail(message);
  } catch (err) {
    console.error(err);
  }
}

// ---------- Sheet ----------

let book_ = null;

function spreadsheet_() {
  if (book_) return book_;
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty("SPREADSHEET_ID")) locked_(() => { if (!props.getProperty("SPREADSHEET_ID")) setup_(props); });
  book_ = SpreadsheetApp.openById(props.getProperty("SPREADSHEET_ID"));
  return book_;
}

function setup_(props) {
  const book = SpreadsheetApp.create("Backend ISP Regional Grant (privat)");
  const first = book.getSheets()[0];
  Object.keys(TABS).forEach(name => {
    const sheet = book.insertSheet(name);
    sheet.getRange(1, 1, 1, TABS[name].length).setValues([TABS[name]]).setFontWeight("bold");
    sheet.setFrozenRows(1);
    if (SEED[name]) sheet.getRange(2, 1, SEED[name].length, TABS[name].length).setValues(SEED[name]);
  });
  book.deleteSheet(first);
  const owner = Session.getEffectiveUser().getEmail();
  book.getSheetByName("Akses").getRange(2, 1, 1, 4).setValues([[owner, "", "Admin", ""]]);
  props.setProperty("FOLDER_ID", DriveApp.createFolder("Berkas ISP Regional Grant (privat)").getId());
  // Ditulis terakhir, supaya pemasangan yang terputus di tengah diulang dari awal.
  props.setProperty("SPREADSHEET_ID", book.getId());
}

function sheet_(name) {
  return spreadsheet_().getSheetByName(name);
}

/** Baris sheet sebagai objek dengan nama kolom dari baris 1, ditambah nomor barisnya. */
function rows_(name) {
  const values = sheet_(name).getDataRange().getValues();
  return values.slice(1).map((row, r) => {
    const item = { _row: r + 2 };
    values[0].forEach((title, i) => { if (title !== "") item[title] = row[i]; });
    return item;
  }).filter(item => item[values[0][0]] !== "");
}

function append_(name, items) {
  if (!items.length) return;
  const sheet = sheet_(name);
  const rows = items.map(item => TABS[name].map(title => cell_(item[title])));
  write_(sheet.getRange(sheet.getLastRow() + 1, 1, rows.length, TABS[name].length), rows);
}

function update_(name, row, changes) {
  Object.keys(changes).forEach(title => write_(sheet_(name).getRange(row, TABS[name].indexOf(title) + 1, 1, 1), [[cell_(changes[title])]]));
}

/** Format teks dipasang sebelum nilainya, supaya nol di depan nomor rekening dan WA tidak hilang. */
function write_(range, rows) {
  range.setNumberFormats(rows.map(row => row.map(v => typeof v === "number" ? "#,##0" : "@")));
  range.setValues(rows);
}

/** Mencegah isian yang diawali "=" dijalankan sebagai rumus. */
function cell_(value) {
  if (typeof value === "number") return value;
  const text = String(value == null ? "" : value);
  return text.charAt(0) === "=" ? " " + text : text;
}

function find_(kode) {
  return rows_("Pengajuan").filter(p => p.Kode === String(kode || ""))[0] || null;
}

function replaceBudget_(name, kode, items) {
  const sheet = sheet_(name);
  rows_(name).filter(r => r.Kode === kode).reverse().forEach(r => sheet.deleteRow(r._row));
  append_(name, items.map(i => Object.assign({ Kode: kode }, i)));
}

function nextCode_() {
  const prefix = "GRANT-" + today_().slice(0, 4) + "-";
  const last = rows_("Pengajuan").map(p => String(p.Kode)).filter(k => k.indexOf(prefix) === 0).map(k => Number(k.slice(prefix.length)));
  return prefix + String(Math.max.apply(null, [0].concat(last)) + 1).padStart(3, "0");
}

function log_(kode, user, kejadian, catatan) {
  append_("Riwayat", [{ Waktu: now_(), Kode: kode, Oleh: user.nama, Kejadian: kejadian, Catatan: catatan }]);
}

// ---------- Pemeriksaan isian ----------

/** Pesan untuk pengguna. Dilempar supaya proses berhenti sebelum ada data yang ditulis. */
function fail_(message) {
  const err = new Error(message);
  err.userMessage = message;
  throw err;
}

function text_(value, max) {
  return String(value == null ? "" : value).trim().slice(0, max);
}

function need_(value, label, max) {
  return text_(value, max) || fail_(label + " wajib diisi.");
}

function amount_(value, label) {
  const n = Number(value || 0);
  if (!Number.isInteger(n) || n < 0 || n > MAX_AMOUNT) fail_(label + " tidak valid.");
  return n;
}

function count_(value, label) {
  if (value === "" || value == null) fail_(label + " wajib diisi.");
  return amount_(value, label);
}

function budget_(items, label) {
  const list = Array.isArray(items) ? items : [];
  if (list.length > MAX_ITEMS) fail_("Rincian " + label + " maksimal " + MAX_ITEMS + " baris.");
  return list.map((item, i) => {
    const where = " di baris " + (i + 1) + " rincian " + label;
    const jumlah = amount_(item.jumlah, "Jumlah" + where);
    const harga = amount_(item.harga, "Harga" + where);
    if (!jumlah || !harga) fail_("Jumlah dan harga" + where + " harus lebih dari 0.");
    return { Uraian: need_(item.uraian, "Uraian" + where, 150), Jumlah: jumlah, Harga: harga, Total: amount_(jumlah * harga, "Total" + where) };
  });
}

function sum_(items) {
  return items.reduce((total, i) => total + i.Total, 0);
}

function validDay_(value, label) {
  const text = String(value || "");
  const date = new Date(text + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(text) || isNaN(date) || date.toISOString().slice(0, 10) !== text) fail_(label + " tidak valid.");
  return text;
}

function addDays_(day, days) {
  return new Date(Date.parse(day + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
}

/** Tanggal yang diedit langsung di sheet bisa berubah dari teks menjadi tanggal. */
function day_(value) {
  return value instanceof Date ? Utilities.formatDate(value, TZ, "yyyy-MM-dd") : String(value || "");
}

function today_() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd");
}

function now_() {
  return Utilities.formatDate(new Date(), TZ, "yyyy-MM-dd HH:mm");
}

function rupiah_(n) {
  return "Rp" + String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, ".");
}

function lines_(value) {
  return String(value || "").split("\n").map(s => s.trim()).filter(Boolean);
}

function cleanEmail_(email) {
  return String(email || "").trim().toLowerCase();
}

let lockDepth_ = 0;

/** Boleh dipanggil bertingkat. Kunci dilepas setelah lapisan terluar selesai. */
function locked_(action) {
  const lock = LockService.getScriptLock();
  if (!lockDepth_) lock.waitLock(20000);
  lockDepth_++;
  try {
    return action();
  } finally {
    lockDepth_--;
    if (!lockDepth_) {
      SpreadsheetApp.flush();
      lock.releaseLock();
    }
  }
}

function hash_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text).map(b => ((b + 256) % 256).toString(16).padStart(2, "0")).join("");
}

function key_(kind, email) {
  return kind + ":" + hash_(email);
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
