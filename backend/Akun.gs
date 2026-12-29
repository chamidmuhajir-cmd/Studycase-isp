/**
 * Backend akun ISP Learning Hub: daftar, login, lupa PIN lewat kode email, profil dan nilai peserta, serta ulasan sesi.
 *
 * Pasang sebagai project Apps Script BARU, terpisah dari script yang sudah ada:
 *   1. Buka https://script.new, hapus isinya, tempel seluruh file ini, lalu simpan.
 *   2. Deploy > New deployment > Web app. Execute as: Me. Who has access: Anyone.
 *   3. Salin URL yang berakhiran /exec ke ACCOUNT_URL di index.html.
 *
 * Pakai akun Google yang bisa mengedit sheet backend. Email kode terkirim dari akun itu.
 */
const SPREADSHEET_ID = "1D-MoznKDzbs-V6imarvP-43EBpyFFKEKGxsN_GSE5Xc";
const USERS_SHEET = "Users"; // Timestamp, Nama, Email, WA, PIN, Divisi, Regional, Email_Terverifikasi
const LOGS_SHEET = "Logs"; // Timestamp, Action, Session, Email, Detail
const SESSIONS_SHEET = "Master_Sesi";
const RESULTS_SHEET = "Hasil_Peserta"; // terisi rumus dari Logs
const TASK_SHEET = "Nilai_Tugas"; // Kode_Sesi, Email, Nilai, Catatan
const OLD_RESULTS_SHEET = "Riwayat_Lama"; // nilai pelatihan sebelum web ini dipakai
// Sheet jawaban form data pengurus (regional dan nasional). Hanya email di sini yang bisa membuat akun, dan isian baru langsung terbaca.
// ID aslinya tidak ditulis di repo publik karena sheet itu berisi data pribadi. Isi di Apps Script saat memasang.
const PENGURUS_SPREADSHEETS = ["ID_SHEET_REGIONAL", "ID_SHEET_NASIONAL"];
const REVIEWS_SHEET = "Ulasan_Sesi"; // dibuat otomatis. Tulis "Tidak" di kolom Tampilkan untuk menyembunyikan komentar
const REVIEW_COLUMNS = ["Tanggal", "Kode_Sesi", "Bintang", "Komentar", "Nama", "Regional", "Tampilkan", "Penanda"];
const MAX_COMMENT = 1000;
const EVENT_COLUMN = "ID_Acara_Calendar"; // kolom di Master_Sesi. Kosong berarti sesi itu belum punya undangan otomatis
const HR_EMAIL = "hr.ispnasional@gmail.com"; // tembusan email undangan
const COL_EMAIL = 3;
const COL_PIN = 5;
const COL_VERIFIED = 8;

const CODE_TTL_SECONDS = 10 * 60;
const RESEND_WAIT_SECONDS = 60;
const MAX_CODE_ATTEMPTS = 5;
const MAX_CODES_PER_HOUR = 5;
const MAX_LOGIN_FAILS = 10;
const LOGIN_BLOCK_SECONDS = 15 * 60;
const TOKEN_DAYS = 30;
const COUNTS_CACHE_SECONDS = 30;
const BAD_CODE = { ok: false, message: "Kode salah atau sudah kedaluwarsa. Minta kode baru." };

/** ?action=COUNTS boleh dibuka tanpa login, jadi isinya hanya angka per sesi, tanpa nama atau email. */
function doGet(e) {
  if (e && e.parameter && e.parameter.action === "COUNTS") return json_({ ok: true, counts: registrationCounts_() });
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
      case "INVITE": return json_(invite_(body));
      case "RESULTS": return json_(results_(body));
      case "REQUEST_VERIFY": return json_(requestVerify_(body));
      case "CONFIRM_VERIFY": return json_(confirmVerify_(body));
      case "CHANGE_PIN": return json_(changePin_(body));
      case "REQUEST_EMAIL": return json_(requestEmail_(body));
      case "CONFIRM_EMAIL": return json_(confirmEmail_(body));
      case "REVIEWS": return json_(reviews_(body));
      case "POST_REVIEW": return json_(postReview_(body));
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
  if (!isPengurus_(email)) return { ok: false, notPengurus: true, message: "Email ini belum ada di data pengurus ISP." };

  const sheet = usersSheet_();
  const range = sheet.getRange(sheet.getLastRow() + 1, 1, 1, 7);
  // Format teks (@) dipasang sebelum nilainya, supaya nol di depan PIN dan nomor WA tidak hilang.
  range.setNumberFormats([["dd/MM/yyyy HH:mm:ss", "@", "@", "@", "@", "@", "@"]]);
  range.setValues([[new Date(), safe_(user.nama), safe_(email), safe_(user.wa), safe_(pin), safe_(user.divisi), safe_(user.regional)]]);
  return session_(findUser_(email).values);
}

function login_(body) {
  const pin = String(body.pin || "").trim();
  const email = cleanEmail_(body.email);
  const cache = CacheService.getScriptCache();
  const fails = Number(cache.get(key_("fail", email)) || 0);
  if (fails >= MAX_LOGIN_FAILS) return { ok: false, message: "Terlalu banyak PIN salah. Coba lagi 15 menit lagi, atau pakai Lupa PIN." };

  const found = findUser_(email);
  if (!found || !pinMatches_(found.values[COL_PIN - 1], pin)) {
    cache.put(key_("fail", email), String(fails + 1), LOGIN_BLOCK_SECONDS);
    return { ok: false, message: "Email atau PIN salah." };
  }
  cache.remove(key_("fail", email));
  // Akun lama yang nol di depannya hilang diperbaiki begitu pemiliknya berhasil login.
  if (typeof found.values[COL_PIN - 1] === "number") savePin_(found.row, pin);
  return session_(findUser_(email).values);
}

function requestReset_(body) {
  const email = cleanEmail_(body.email);
  const found = findUser_(email);
  if (!found) return { ok: false, message: "Mohon maaf, email tidak terdaftar atau salah. Cek lagi penulisannya, atau daftar baru." };

  return sendCode_("reset", email, email, found.values[1], "Kode ganti PIN ISP Learning Hub", "mengganti PIN kamu", " PIN kamu tidak berubah.");
}

function confirmReset_(body) {
  const email = cleanEmail_(body.email);
  const pin = String(body.pin || "").trim();
  if (!validPin_(pin)) return { ok: false, message: "PIN harus 4 sampai 8 karakter." };

  const found = findUser_(email);
  const checked = found ? checkCode_("reset", email, body.code) : BAD_CODE;
  if (!checked.ok) return checked;
  savePin_(found.row, pin);
  markVerified_(found.row);
  CacheService.getScriptCache().remove(key_("fail", email));
  return Object.assign({ message: "PIN berhasil diganti." }, session_(findUser_(email).values));
}

/** Memastikan pemilik akun juga pemilik emailnya, sebelum nilai pelatihan lama dibuka. */
function requestVerify_(body) {
  const found = authorized_(body);
  if (!found) return needLogin_();
  return sendCode_("verify", cleanEmail_(body.email), cleanEmail_(body.email), found.values[1], "Kode buka nilai ISP Learning Hub", "membuka nilai pelatihan kamu", "");
}

function confirmVerify_(body) {
  const found = authorized_(body);
  if (!found) return needLogin_();
  const checked = checkCode_("verify", cleanEmail_(body.email), body.code);
  if (!checked.ok) return checked;
  markVerified_(found.row);
  return { ok: true };
}

function changePin_(body) {
  const pin = String(body.newPin || "").trim();
  if (!validPin_(pin)) return { ok: false, message: "PIN harus 4 sampai 8 karakter." };
  const login = login_(body);
  if (!login.ok) return pinError_(login);
  const row = findUser_(cleanEmail_(body.email)).row;
  savePin_(row, pin);
  return session_(findUser_(cleanEmail_(body.email)).values);
}

/** Kode dikirim ke email BARU, supaya akun tidak terkunci karena salah ketik. */
function requestEmail_(body) {
  const newEmail = cleanEmail_(body.newEmail);
  const login = login_(body);
  if (!login.ok) return pinError_(login);
  const problem = newEmailProblem_(newEmail);
  if (problem) return { ok: false, message: problem };
  return sendCode_("email", cleanEmail_(body.email), newEmail, login.user.nama, "Kode ganti email ISP Learning Hub", "memakai email ini di akun kamu", "");
}

function confirmEmail_(body) {
  const oldEmail = cleanEmail_(body.email);
  const newEmail = cleanEmail_(body.newEmail);
  const login = login_(body);
  if (!login.ok) return pinError_(login);
  const problem = newEmailProblem_(newEmail);
  if (problem) return { ok: false, message: problem };
  const checked = checkCode_("email", newEmail, body.code);
  if (!checked.ok) return checked;

  const found = findUser_(oldEmail);
  const verified = Boolean(found.values[COL_VERIFIED - 1]);
  // Riwayat, pendaftaran, dan nilai memakai email sebagai kunci, jadi ikut dipindahkan. Isi asli di kolom Detail tab Logs tidak diubah.
  moveEmail_(LOGS_SHEET, 4, oldEmail, newEmail);
  moveEmail_(TASK_SHEET, 2, oldEmail, newEmail);
  // Nilai lama hanya ikut pindah bila email lama sudah terbukti milik peserta ini.
  const keepsOld = !verified && rows_(OLD_RESULTS_SHEET).some(r => ownsRow_(r, oldEmail));
  if (verified) moveEmail_(OLD_RESULTS_SHEET, 3, oldEmail, newEmail);
  moveReviews_(oldEmail, newEmail);
  usersSheet_().getRange(found.row, COL_EMAIL).setValue(safe_(newEmail));
  markVerified_(found.row);

  try { // email sudah terganti, jadi pemberitahuan yang gagal terkirim tidak boleh membatalkannya
    MailApp.sendEmail({
      to: oldEmail,
      name: "ISP Learning Hub",
      subject: "Email akun ISP Learning Hub sudah diganti",
      body: "Halo " + login.user.nama + ",\n\nEmail akun kamu baru saja diganti, jadi alamat ini tidak lagi dipakai untuk login.\n" +
        "Kalau bukan kamu yang menggantinya, segera hubungi HRD ISP Nasional.\n\nHRD ISP Nasional"
    });
  } catch (err) {
    console.error(err);
  }
  return Object.assign({
    message: "Email berhasil diganti." + (keepsOld ? " Nilai pelatihan lama belum ikut pindah karena email lama belum dikonfirmasi. Hubungi HRD untuk memindahkannya." : "")
  }, session_(findUser_(newEmail).values));
}

function pinError_(login) {
  return { ok: false, message: login.message === "Email atau PIN salah." ? "PIN sekarang salah." : login.message };
}

function newEmailProblem_(email) {
  if (!/^[^\s@,]+@[^\s@,]+\.[^\s@,]+$/.test(email)) return "Tulis email baru dengan benar.";
  return findUser_(email) ? "Email itu sudah dipakai akun lain." : "";
}

/** Mengganti satu alamat email di satu kolom. Sel di Riwayat_Lama bisa berisi beberapa email dipisah koma. */
function moveEmail_(sheetName, column, oldEmail, newEmail) {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(sheetName);
  if (!sheet || sheet.getLastRow() < 2) return;
  sheet.getRange(2, column, sheet.getLastRow() - 1, 1).getValues().forEach((row, i) => {
    const emails = String(row[0]).split(",").map(cleanEmail_);
    if (emails.indexOf(oldEmail) < 0) return;
    sheet.getRange(i + 2, column).setValue(safe_(emails.map(e => e === oldEmail ? newEmail : e).join(", ")));
  });
}

function ownsRow_(row, email) {
  return String(row.Email).split(",").some(e => cleanEmail_(e) === email);
}

/** owner = email akun yang meminta, dipakai untuk membatasi jumlah kode per jam. */
function sendCode_(purpose, owner, email, nama, subject, action, closing) {
  const cache = CacheService.getScriptCache();
  const sent = Number(cache.get(key_("count", owner)) || 0);
  if (cache.get(key_(purpose + "wait", email))) return { ok: true, message: "Kode baru saja dikirim ke email ini. Cek juga folder Spam." };
  if (sent >= MAX_CODES_PER_HOUR) return { ok: false, message: "Kamu sudah terlalu sering meminta kode. Coba lagi sekitar 1 jam lagi." };

  const code = randomCode_();
  MailApp.sendEmail({
    to: email,
    name: "ISP Learning Hub",
    subject: subject,
    body: "Halo " + nama + ",\n\n" +
      "Kode untuk " + action + ": " + code + "\n\n" +
      "Kode berlaku 10 menit. Jangan bagikan kode ini ke siapa pun.\n" +
      "Kalau kamu tidak memintanya, abaikan email ini." + closing + "\n\n" +
      "HRD ISP Nasional"
  });
  cache.put(key_(purpose, email), JSON.stringify({ hash: hash_(email + code), attempts: 0, expires: Date.now() + CODE_TTL_SECONDS * 1000 }), CODE_TTL_SECONDS);
  cache.put(key_(purpose + "wait", email), "1", RESEND_WAIT_SECONDS);
  cache.put(key_("count", owner), String(sent + 1), 60 * 60);
  return { ok: true, message: "Kode sudah dikirim ke email ini. Cek juga folder Spam." };
}

function checkCode_(purpose, email, code) {
  const cache = CacheService.getScriptCache();
  const codeKey = key_(purpose, email);
  const saved = JSON.parse(cache.get(codeKey) || "null");
  if (!saved || saved.expires <= Date.now()) return BAD_CODE;

  if (hash_(email + String(code || "").trim()) !== saved.hash) {
    saved.attempts++;
    if (saved.attempts >= MAX_CODE_ATTEMPTS) {
      cache.remove(codeKey);
    } else {
      cache.put(codeKey, JSON.stringify(saved), Math.max(1, Math.ceil((saved.expires - Date.now()) / 1000)));
    }
    return BAD_CODE;
  }
  cache.remove(codeKey);
  return { ok: true };
}

/** Balasan setelah login. Token dipakai untuk membuka nilai, jadi nilai tidak bisa dibuka hanya dengan tahu email orang. */
function session_(values) {
  return { ok: true, user: publicUser_(values), token: makeToken_(values, Date.now() + TOKEN_DAYS * 86400000) };
}

/** PIN ikut ditandatangani, jadi token lama hangus begitu PIN diganti. */
function makeToken_(values, expires) {
  const text = [cleanEmail_(values[COL_EMAIL - 1]), expires, values[COL_PIN - 1]].join("|");
  const signature = Utilities.computeHmacSha256Signature(text, tokenSecret_());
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

function authorized_(body) {
  const token = String(body.token || "");
  const expires = Number(token.split(".")[0]);
  const found = findUser_(cleanEmail_(body.email));
  if (!found || !(expires > Date.now())) return null;
  return makeToken_(found.values, expires) === token ? found : null;
}

function needLogin_() {
  return { ok: false, needLogin: true, message: "Masukkan PIN dulu untuk melihat nilai." };
}

function markVerified_(row) {
  usersSheet_().getRange(row, COL_VERIFIED).setValue(new Date());
}

/** Riwayat pelatihan dan nilai, hanya milik akun yang sedang login. */
function results_(body) {
  const found = authorized_(body);
  if (!found) return needLogin_();
  const email = cleanEmail_(body.email);
  const old = rows_(OLD_RESULTS_SHEET).filter(r => ownsRow_(r, email));
  const verified = Boolean(found.values[COL_VERIFIED - 1]);
  const notes = rows_(TASK_SHEET).filter(r => cleanEmail_(r.Email) === email);
  const current = rows_(RESULTS_SHEET).filter(r => cleanEmail_(r.Email) === email && !old.some(o => o.Kode_Sesi === r.Kode_Sesi));

  const items = current.map(r => {
    const task = notes.filter(n => n.Kode_Sesi === r.Kode_Sesi)[0];
    return { code: r.Kode_Sesi, attendance: r.Waktu_Hadir ? "Hadir" : "", pre: r.Skor_Pretest, post: r.Skor_Posttest,
      taskSent: Boolean(r.Waktu_Tugas), task: r.Nilai_Tugas, note: task ? task[Object.keys(task)[3]] : "" };
  }).concat(verified ? old.map(r => ({ code: r.Kode_Sesi, attendance: r.Kehadiran, pre: r.Skor_Pretest, post: r.Skor_Posttest,
    taskSent: score_(r.Nilai_Tugas) !== null, task: r.Nilai_Tugas, note: r.Catatan_Tugas })) : []);

  const master = rows_(SESSIONS_SHEET);
  const results = master.filter(m => m.Status_Sesi !== "Coming Soon").map(m => {
    const item = items.filter(i => i.code === m.Kode_Sesi)[0];
    return item ? resultCard_(item, m) : null;
  }).filter(Boolean);
  return { ok: true, results: results, needVerify: old.length > 0 && !verified };
}

function resultCard_(item, m) {
  const pre = score_(item.pre), post = score_(item.post), task = score_(item.task);
  const kkm = score_(m.KKM_Posttest);
  const released = String(m.Tampilkan_Nilai_Akhir).trim().toLowerCase() === "ya";
  const card = {
    code: m.Kode_Sesi, title: m.Judul_Pelatihan, trainer: m.Pemateri, schedule: String(m.Tanggal_Waktu),
    attendance: String(item.attendance || ""), pre: pre, post: post, kkm: kkm,
    passed: post === null || kkm === null ? null : post >= kkm,
    taskSent: item.taskSent, task: task, note: String(item.note || ""), finalReleased: released, final: null
  };
  if (released) {
    card.weightPost = percent_(m.Bobot_Posttest);
    card.weightTask = percent_(m.Bobot_Tugas);
    if (post !== null && task !== null && card.weightPost + card.weightTask === 100) {
      card.final = Math.round(post * card.weightPost + task * card.weightTask) / 100;
    }
  }
  return card;
}

/** Sel kosong berarti belum ada nilai, bukan nol. */
function score_(value) {
  const text = String(value == null ? "" : value).trim().replace(",", ".");
  return text === "" || isNaN(Number(text)) ? null : Number(text);
}

/** Bobot bisa tersimpan sebagai teks "40%" atau angka 0,4. */
function percent_(value) {
  if (typeof value === "number") return Math.round(value <= 1 ? value * 100 : value);
  return score_(String(value).replace("%", "")) || 0;
}

/** Baris sheet sebagai objek dengan nama kolom dari baris 1. Tab yang belum ada dianggap kosong. */
function rows_(name) {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(name);
  if (!sheet) return [];
  const values = sheet.getDataRange().getValues();
  return values.slice(1).filter(row => row[0] !== "").map(row => {
    const item = {};
    values[0].forEach((title, i) => { if (title !== "") item[title] = row[i]; });
    return item;
  });
}

/** Isi Master_Sesi untuk halaman web. Link Zoom/Meet hanya dikirim untuk sesi yang sudah didaftari email ini. */
function sessions_(body) {
  const rows = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(SESSIONS_SHEET).getDataRange().getDisplayValues();
  const registered = registeredSessions_(cleanEmail_(body.email));
  const reviews = readReviews_();
  const header = rows[0];
  const cell = (row, name) => {
    const i = header.indexOf(name);
    return i < 0 ? "" : row[i].trim();
  };
  return {
    ok: true,
    profile: true, // memberi tahu halaman web bahwa halaman profil sudah didukung
    reviews: true, // sama, untuk bintang dan komentar
    sessions: rows.slice(1).filter(row => cell(row, "Kode_Sesi")).map(row => {
      const code = cell(row, "Kode_Sesi");
      return {
        code: code,
        rating: ratingSummary_(reviews.filter(r => r.code === code)),
        schedule: cell(row, "Tanggal_Waktu"),
        deadline: cell(row, "Deadline_Tugas"),
        materi: cell(row, "Ringkasan_Materi"),
        slideUrl: cell(row, "Link_Materi"),
        meetingUrl: registered.indexOf(code) >= 0 ? cell(row, "Link_Zoom") : ""
      };
    })
  };
}

/**
 * Memasukkan acara sesi ke Google Calendar peserta yang baru mendaftar. Dipanggil halaman web setelah pendaftaran tersimpan.
 * Hanya untuk akun yang memang terdaftar di sesi itu, dan satu email hanya diundang sekali.
 */
function invite_(body) {
  const email = cleanEmail_(body.email);
  const code = String(body.session || "");
  const found = findUser_(email);
  if (!found || registeredSessions_(email).indexOf(code) < 0) return { ok: false, message: "Email ini belum terdaftar di sesi itu." };

  const session = rows_(SESSIONS_SHEET).filter(r => r.Kode_Sesi === code)[0];
  const id = session ? String(session[EVENT_COLUMN] || "").trim() : "";
  const event = id ? CalendarApp.getDefaultCalendar().getEventById(id) : null;
  if (!event || event.getEndTime().getTime() < Date.now()) return { ok: true, invited: false };
  const invited = event.getGuestList(true).some(g => cleanEmail_(g.getEmail()) === email);
  if (invited) return { ok: true, invited: true };

  event.addGuest(email);
  try { // addGuest tidak mengirim email, jadi pemberitahuannya dikirim sendiri. Kalau gagal, acaranya tetap sudah masuk
    sendInviteEmail_(email, found.values[1], event, String(session.Link_Zoom || "").trim());
  } catch (err) {
    console.error(err);
  }
  return { ok: true, invited: true };
}

function sendInviteEmail_(email, nama, event, meetingUrl) {
  const utc = date => Utilities.formatDate(date, "UTC", "yyyyMMdd'T'HHmmss'Z'");
  const wib = (date, format) => Utilities.formatDate(date, "Asia/Jakarta", format);
  const start = event.getStartTime(), end = event.getEndTime();
  const addLink = "https://calendar.google.com/calendar/render?action=TEMPLATE&text=" + encodeURIComponent(event.getTitle()) +
    "&dates=" + utc(start) + "/" + utc(end) + "&location=" + encodeURIComponent(meetingUrl);
  MailApp.sendEmail({
    to: email,
    cc: HR_EMAIL,
    name: "HRD ISP Nasional",
    subject: "Kamu terdaftar: " + event.getTitle(),
    body: "Halo " + nama + ",\n\n" +
      "Pendaftaran kamu sudah masuk, dan acaranya sudah ditambahkan ke Google Calendar kamu.\n\n" +
      event.getTitle() + "\n" +
      "Tanggal: " + wib(start, "dd/MM/yyyy") + "\n" +
      "Jam: " + wib(start, "HH.mm") + " - " + wib(end, "HH.mm") + " WIB\n" +
      (meetingUrl ? "Link: " + meetingUrl + "\n" : "") + "\n" +
      "Kalau acaranya belum muncul di Calendar, tambahkan lewat link ini:\n" + addLink + "\n\n" +
      "HRD ISP Nasional"
  });
}

/** Jalankan sekali dari editor sebelum deploy, supaya Google meminta izin Calendar. Tidak mengundang siapa pun. */
function cekCalendar() {
  rows_(SESSIONS_SHEET).filter(r => r[EVENT_COLUMN]).forEach(r => {
    const event = CalendarApp.getDefaultCalendar().getEventById(String(r[EVENT_COLUMN]).trim());
    console.log(r.Kode_Sesi + ": " + (event ? "siap, " + event.getGuestList(true).length + " orang di undangan" : "acaranya tidak ditemukan"));
  });
}

/** Ringkasan bintang satu sesi. Ulasan yang disembunyikan HRD tetap dihitung bintangnya, hanya komentarnya yang tidak tampil. */
function ratingSummary_(reviews) {
  const total = reviews.reduce((sum, r) => sum + r.stars, 0);
  return {
    count: reviews.length,
    average: reviews.length ? Math.round(total / reviews.length * 10) / 10 : null,
    spread: [1, 2, 3, 4, 5].map(n => reviews.filter(r => r.stars === n).length)
  };
}

/** Bintang dan komentar satu sesi. Hanya untuk akun yang login, karena sebagian memakai nama. */
function reviews_(body) {
  const found = authorized_(body);
  if (!found) return { ok: false, needLogin: true, message: "Masukkan PIN dulu untuk melihat ulasan." };
  const code = String(body.session || "");
  const all = readReviews_().filter(r => r.code === code);
  const key = reviewKey_(cleanEmail_(body.email), code);
  const mine = all.filter(r => r.key === key)[0];
  return {
    ok: true,
    problem: reviewProblem_(cleanEmail_(body.email), code),
    summary: ratingSummary_(all),
    mine: mine ? { stars: mine.stars, comment: mine.comment, anonymous: !mine.name, hidden: mine.hidden } : null,
    items: all.filter(r => !r.hidden).reverse()
      .map(r => ({ stars: r.stars, comment: r.comment, name: r.name, regional: r.regional, date: r.date, mine: r.key === key }))
  };
}

/** Satu peserta satu ulasan per sesi. Mengirim lagi berarti mengganti ulasan sebelumnya. */
function postReview_(body) {
  const found = authorized_(body);
  if (!found) return { ok: false, needLogin: true, message: "Masukkan PIN dulu untuk mengirim ulasan." };
  const email = cleanEmail_(body.email);
  const code = String(body.session || "");
  const stars = Number(body.stars);
  if ([1, 2, 3, 4, 5].indexOf(stars) < 0) return { ok: false, message: "Pilih bintang 1 sampai 5 dulu." };
  if (typeof body.anonymous !== "boolean") return { ok: false, message: "Pilih anonim atau pakai nama." };
  if (reviewProblem_(email, code)) return { ok: false, message: "Ulasan belum bisa dikirim untuk sesi ini." };

  const key = reviewKey_(email, code);
  const old = readReviews_().filter(r => r.key === key)[0];
  const sheet = reviewSheet_();
  const range = sheet.getRange(old ? old.row : sheet.getLastRow() + 1, 1, 1, REVIEW_COLUMNS.length);
  range.setNumberFormats([REVIEW_COLUMNS.map(() => "@")]);
  // Ulasan anonim disimpan tanpa nama, regional, email, dan jam kirim, supaya tidak bisa dicocokkan dengan tab Logs.
  range.setValues([[
    Utilities.formatDate(new Date(), "Asia/Jakarta", "yyyy-MM-dd"), code, String(stars), safe_(body.comment, MAX_COMMENT),
    body.anonymous ? "" : safe_(found.values[1]), body.anonymous ? "" : safe_(found.values[6]), old && old.hidden ? "Tidak" : "Ya", key
  ]]);
  return reviews_(body);
}

/** Alasan akun ini belum bisa mengulas: "early" (sesi belum mulai), "notParticipant", atau "" bila boleh. */
function reviewProblem_(email, code) {
  const rows = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(SESSIONS_SHEET).getDataRange().getDisplayValues();
  const row = rows.filter(r => r[rows[0].indexOf("Kode_Sesi")] === code)[0];
  const time = row && String(row[rows[0].indexOf("Tanggal_Waktu")]).match(/(\d{4}-\d{2}-\d{2})\D+(\d{1,2})[.:](\d{2})/);
  if (!time || Date.now() < new Date(time[1] + "T" + time[2].padStart(2, "0") + ":" + time[3] + ":00+07:00").getTime()) return "early";
  const joined = registeredSessions_(email).indexOf(code) >= 0 || rows_(OLD_RESULTS_SHEET).some(r => r.Kode_Sesi === code && ownsRow_(r, email));
  return joined ? "" : "notParticipant";
}

/** Penanda acak per akun per sesi. Dipakai supaya satu orang satu ulasan tanpa menyimpan emailnya. */
function reviewKey_(email, code) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature("review|" + email + "|" + code, tokenSecret_()));
}

function reviewSheet_() {
  const book = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sheet = book.getSheetByName(REVIEWS_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(REVIEWS_SHEET);
    sheet.getRange(1, 1, 1, REVIEW_COLUMNS.length).setValues([REVIEW_COLUMNS]).setFontWeight("bold");
    sheet.setFrozenRows(1);
  }
  return sheet;
}

function readReviews_() {
  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(REVIEWS_SHEET);
  if (!sheet) return [];
  return sheet.getDataRange().getDisplayValues().map((r, i) => ({
    row: i + 1, date: r[0], code: r[1], stars: Number(r[2]), comment: r[3].trim(), name: r[4].trim(), regional: r[5].trim(),
    hidden: r[6].trim().toLowerCase() === "tidak", key: r[7]
  })).slice(1).filter(r => r.stars >= 1 && r.stars <= 5);
}

/** Email ikut membentuk penanda ulasan, jadi penandanya diperbarui saat email diganti. */
function moveReviews_(oldEmail, newEmail) {
  readReviews_().filter(r => r.key === reviewKey_(oldEmail, r.code))
    .forEach(r => reviewSheet_().getRange(r.row, REVIEW_COLUMNS.length).setValue(reviewKey_(newEmail, r.code)));
}

/** Hanya kolom email yang dibaca, karena form pengurus juga berisi data pribadi. */
function isPengurus_(email) {
  return PENGURUS_SPREADSHEETS.some(id => {
    const sheet = SpreadsheetApp.openById(id).getSheets()[0];
    const titles = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const columns = titles.map((title, i) => /^email\b/i.test(String(title).trim()) ? i + 1 : 0).filter(Boolean);
    if (!columns.length) throw new Error("Kolom email tidak ditemukan di data pengurus " + id);
    const count = sheet.getLastRow() - 1;
    return count > 0 && columns.some(c => sheet.getRange(2, c, count, 1).getValues().some(row => cleanEmail_(row[0]) === email));
  });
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

/** Jumlah pendaftar per sesi, misalnya {"SES-04": 20}. Satu email dihitung sekali, dan catatan kehadiran tidak ikut dihitung. */
function registrationCounts_() {
  const cache = CacheService.getScriptCache();
  const saved = cache.get("counts");
  if (saved) return JSON.parse(saved);

  const sheet = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(LOGS_SHEET);
  const seen = {};
  const counts = {};
  (sheet ? sheet.getDataRange().getValues() : []).forEach(r => {
    const code = String(r[2]);
    const id = code + "|" + cleanEmail_(r[3]);
    if (r[1] !== "DAFTAR" || !/"jenis":\s*"PENDAFTARAN"/.test(String(r[4])) || seen[id]) return;
    seen[id] = true;
    counts[code] = (counts[code] || 0) + 1;
  });
  cache.put("counts", JSON.stringify(counts), COUNTS_CACHE_SECONDS);
  return counts;
}

function validPin_(pin) {
  return pin.length >= 4 && pin.length <= 8 && !/^=/.test(pin);
}

function cleanEmail_(email) {
  return String(email || "").trim().toLowerCase();
}

/** Mencegah isian yang diawali "=" dijalankan sebagai rumus di sheet. */
function safe_(value, max) {
  const text = String(value == null ? "" : value).trim().slice(0, max || 200);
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
