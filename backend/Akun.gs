/**
 * Backend akun ISP Learning Hub: daftar, login, dan lupa PIN lewat kode email.
 *
 * Pasang sebagai project Apps Script BARU, terpisah dari script yang sudah ada:
 *   1. Buka https://script.new, hapus isinya, tempel seluruh file ini, lalu simpan.
 *   2. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *   3. Salin URL yang berakhiran /exec ke ACCOUNT_URL di index.html.
 *
 * Pakai akun Google yang bisa mengedit sheet backend. Email kode terkirim dari akun itu.
 */
const SPREADSHEET_ID = "1D-MoznKDzbs-V6imarvP-43EBpyFFKEKGxsN_GSE5Xc";
const USERS_SHEET = "Users"; // Timestamp, Nama, Email, WA, PIN, Divisi, Regional
const LOGS_SHEET = "Logs"; // Timestamp, Action, Session, Email, Detail
const SESSIONS_SHEET = "Master_Sesi";
const COL_EMAIL = 3;
const COL_PIN = 5;

const CODE_TTL_SECONDS = 10 * 60;
const RESEND_WAIT_SECONDS = 60;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODES_PER_HOUR = 5;

function doGet() {
  return json_({ ok: true, message: "Backend akun ISP Learning Hub aktif." });
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
    const body = JSON.parse(e.postData.contents);
    switch (body.action) {
      case "REGISTER": return json_(register_(body.user || {}));
      case "LOGIN": return json_(login_(body));
      case "REQUEST_RESET": return json_(requestReset_(body));
      case "CONFIRM_RESET": return json_(confirmReset_(body));
      case "SESSIONS": return json_(sessions_(body));
      default: return json_({ ok: false, message: "Aksi tidak dikenal." });
    }
  } catch (err) {
    console.error(err);
    return json_({ ok: false, message: "Server sedang bermasalah. Coba lagi sebentar lagi." });
  } finally {
    lock.releaseLock();
  }
}

function register_(user) {
  const email = cleanEmail_(user.email);
  const pin = String(user.pin || "").trim();
  if (!email || !String(user.nama || "").trim()) return { ok: false, message: "Nama dan email wajib diisi." };
  if (!validPin_(pin)) return { ok: false, message: "PIN harus 4 sampai 8 karakter." };
  if (findUser_(email)) return { ok: false, message: "Email sudah terdaftar. Silakan login, atau pakai Lupa PIN." };

  const sheet = usersSheet_();
  const range = sheet.getRange(sheet.getLastRow() + 1, 1, 1, 7);
  // Format teks (@) dipasang sebelum nilainya, supaya nol di depan PIN dan nomor WA tidak hilang.
  range.setNumberFormats([["dd/MM/yyyy HH:mm:ss", "@", "@", "@", "@", "@", "@"]]);
  range.setValues([[new Date(), safe_(user.nama), safe_(email), safe_(user.wa), safe_(pin), safe_(user.divisi), safe_(user.regional)]]);
  return { ok: true, user: publicUser_(findUser_(email).values) };
}

function login_(body) {
  const pin = String(body.pin || "").trim();
  const found = findUser_(cleanEmail_(body.email));
  if (!found || !pinMatches_(found.values[COL_PIN - 1], pin)) {
    return { ok: false, message: "Email atau PIN salah." };
  }
  // Akun lama yang nol di depannya hilang diperbaiki begitu pemiliknya berhasil login.
  if (typeof found.values[COL_PIN - 1] === "number") savePin_(found.row, pin);
  return { ok: true, user: publicUser_(found.values) };
}

function requestReset_(body) {
  const email = cleanEmail_(body.email);
  const found = findUser_(email);
  if (!found) return { ok: false, message: "Mohon maaf, email tidak terdaftar atau salah. Cek lagi penulisannya, atau daftar baru." };

  const cache = CacheService.getScriptCache();
  const sent = Number(cache.get(key_("count", email)) || 0);
  if (cache.get(key_("wait", email))) return { ok: true, message: "Kode baru saja dikirim ke email ini. Cek juga folder Spam." };
  if (sent >= MAX_CODES_PER_HOUR) return { ok: false, message: "Kamu sudah terlalu sering meminta kode. Coba lagi sekitar 1 jam lagi." };

  const code = randomCode_();
  MailApp.sendEmail({
    to: email,
    name: "ISP Learning Hub",
    subject: "Kode ganti PIN ISP Learning Hub",
    body: "Halo " + found.values[1] + ",\n\n" +
      "Kode untuk mengganti PIN kamu: " + code + "\n\n" +
      "Kode berlaku 10 menit. Jangan bagikan kode ini ke siapa pun.\n" +
      "Kalau kamu tidak memintanya, abaikan email ini. PIN kamu tidak berubah.\n\n" +
      "HRD ISP Nasional"
  });
  cache.put(key_("code", email), JSON.stringify({ hash: hash_(email + code), attempts: 0, expires: Date.now() + CODE_TTL_SECONDS * 1000 }), CODE_TTL_SECONDS);
  cache.put(key_("wait", email), "1", RESEND_WAIT_SECONDS);
  cache.put(key_("count", email), String(sent + 1), 60 * 60);
  return { ok: true, message: "Kode sudah dikirim ke email ini. Cek juga folder Spam." };
}

function confirmReset_(body) {
  const email = cleanEmail_(body.email);
  const pin = String(body.pin || "").trim();
  if (!validPin_(pin)) return { ok: false, message: "PIN harus 4 sampai 8 karakter." };

  const cache = CacheService.getScriptCache();
  const codeKey = key_("code", email);
  const saved = JSON.parse(cache.get(codeKey) || "null");
  const expired = { ok: false, message: "Kode salah atau sudah kedaluwarsa. Minta kode baru." };
  if (!saved || saved.expires <= Date.now()) return expired;

  if (hash_(email + String(body.code || "").trim()) !== saved.hash) {
    saved.attempts++;
    if (saved.attempts >= MAX_CODE_ATTEMPTS) {
      cache.remove(codeKey);
    } else {
      cache.put(codeKey, JSON.stringify(saved), Math.max(1, Math.ceil((saved.expires - Date.now()) / 1000)));
    }
    return expired;
  }

  const found = findUser_(email);
  if (!found) return expired;
  savePin_(found.row, pin);
  cache.remove(codeKey);
  return { ok: true, message: "PIN berhasil diganti.", user: publicUser_(found.values) };
}

/** Isi Master_Sesi untuk halaman web. Link Zoom/Meet hanya dikirim untuk sesi yang sudah didaftari email ini. */
function sessions_(body) {
  const rows = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(SESSIONS_SHEET).getDataRange().getDisplayValues();
  const registered = registeredSessions_(cleanEmail_(body.email));
  const header = rows[0];
  const cell = (row, name) => {
    const i = header.indexOf(name);
    return i < 0 ? "" : row[i].trim();
  };
  return {
    ok: true,
    sessions: rows.slice(1).filter(row => cell(row, "Kode_Sesi")).map(row => {
      const code = cell(row, "Kode_Sesi");
      return {
        code: code,
        schedule: cell(row, "Tanggal_Waktu"),
        deadline: cell(row, "Deadline_Tugas"),
        materi: cell(row, "Ringkasan_Materi"),
        slideUrl: cell(row, "Link_Materi"),
        meetingUrl: registered.indexOf(code) >= 0 ? cell(row, "Link_Zoom") : ""
      };
    })
  };
}

function usersSheet_() {
  return SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(USERS_SHEET);
}

function findUser_(email) {
  if (!email) return null;
  const rows = usersSheet_().getDataRange().getValues();
  for (let i = 1; i < rows.length; i++) {
    if (cleanEmail_(rows[i][COL_EMAIL - 1]) === email) return { row: i + 1, values: rows[i] };
  }
  return null;
}

/** PIN lama tersimpan sebagai angka (0405 menjadi 405), jadi dibandingkan sebagai angka. PIN teks harus sama persis. */
function pinMatches_(stored, pin) {
  if (typeof stored === "number") return /^\d{4,8}$/.test(pin) && Number(pin) === stored;
  return pin !== "" && String(stored).trim() === pin;
}

function savePin_(row, pin) {
  usersSheet_().getRange(row, COL_PIN).setNumberFormat("@").setValue(safe_(pin));
}

function publicUser_(v) {
  return { nama: v[1], email: v[2], wa: String(v[3]), divisi: v[5], regional: v[6], sessions: registeredSessions_(cleanEmail_(v[2])) };
}

/** Sesi yang sudah didaftari, supaya peserta tidak perlu mendaftar ulang di HP atau laptop lain. */
function registeredSessions_(email) {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(LOGS_SHEET);
  if (!sheet) return [];
  const codes = sheet.getDataRange().getValues()
    .filter(r => r[1] === "DAFTAR" && cleanEmail_(r[3]) === email).map(r => String(r[2]));
  return codes.filter((code, i) => codes.indexOf(code) === i);
}

function validPin_(pin) {
  return pin.length >= 4 && pin.length <= 8 && !/^=/.test(pin);
}

function cleanEmail_(email) {
  return String(email || "").trim().toLowerCase();
}

/** Mencegah isian yang diawali "=" dijalankan sebagai rumus di sheet. */
function safe_(value) {
  const text = String(value == null ? "" : value).trim().slice(0, 200);
  return text.charAt(0) === "=" ? " " + text : text;
}

function randomCode_() {
  const hex = hash_(Utilities.getUuid() + Utilities.getUuid()).slice(0, 12);
  return String(parseInt(hex, 16) % 1000000).padStart(6, "0");
}

function hash_(text) {
  return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text)
    .map(b => ((b + 256) % 256).toString(16).padStart(2, "0")).join("");
}

function key_(kind, email) {
  return kind + ":" + hash_(email);
}

function json_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}
