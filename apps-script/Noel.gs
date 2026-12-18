// Noel Secret Santa for noel.html. A standalone Apps Script, bound to its own Google Sheet (not the
// shirt-order sheet). Setup: new Google Sheet → Extensions → Apps Script → replace Code.gs with this file
// → Save → Deploy → New deployment → Web app, Execute as: Me, Who has access: Anyone → Authorize.
// Put the /exec URL in ENDPOINT in noel.html.
//
// Round 1: people sign in with any Google account and register with a gift wishlist.
// Round 2: the organizer picks 🎄 Noel → Chốt sổ & ghép cặp in the sheet. That closes registration and
// builds one closed gift chain (A→B→C→…→A), so nobody draws themselves, nobody draws a person already
// drawn, and everybody receives exactly one gift. The wheel on the page only reveals that assignment.
//
// Tabs (created on first use):
//   Noel           one row per participant; column G is the số báo danh, shuffled when the book is locked
//   Noel Config    B1 = OPEN | LOCKED, B2 = when it was locked
//   Noel Ghép cặp  the chain: who gives to whom, and when each person drew

const NOEL_CLIENT_ID = '39610449376-tjn77p7i71ff3p185rq90lkeaer9e0lp.apps.googleusercontent.com'; // OAuth Web client ID, the same value as CLIENT_ID in noel.html
const NOEL_DOMAIN = ''; // '' = any Google account; set e.g. 'mservice.com.vn' to allow only that Workspace
const NOEL_SHEET = 'Noel';
const NOEL_CONFIG_SHEET = 'Noel Config';
const NOEL_PAIRS_SHEET = 'Noel Ghép cặp';
const NOEL_MIN_PEOPLE = 3;
const NOEL_WISHLIST_MAX = 300;
const NOEL_HEADERS = ['Email', 'Tên', 'Wishlist', 'Avatar', 'Đăng ký lúc', 'Cập nhật lúc', 'Số báo danh'];
const NOEL_NUMBER_COL = 7; // filled at lock time, shuffled; written on the gift so it reaches the right person
const NOEL_PAIR_HEADERS = ['Người tặng (email)', 'Người tặng', 'Người nhận (email)', 'Người nhận', 'Đã quay lúc'];
// Organizers: at the party they look up số báo danh ↔ name and run the guess-your-Santa game, which
// needs every giver's name. Nobody else ever receives the chain.
const NOEL_ADMINS = ['thai.nguyen6@mservice.com.vn'];

function onOpen() {
  SpreadsheetApp.getUi().createMenu('🎄 Noel')
    .addItem('Chốt sổ & ghép cặp', 'noelLockMenu')
    .addItem('Mở lại đăng ký (xoá ghép cặp)', 'noelReopenMenu')
    .addToUi();
}

function doPost(e) {
  let body;
  try { body = JSON.parse(e.postData.contents); } catch (err) { return json({ ok: false, error: 'bad_request' }); }
  return noelPost(body);
}

function noelPost(body) {
  try {
    if (!NOEL_CLIENT_ID) return json({ ok: false, error: 'not_configured' });
    const user = body.token ? noelVerify(body.token) : null;
    if (body.token && !user) return json({ ok: false, error: 'bad_token' });
    if (body.action === 'noel_status') return json(noelStatus(user));
    if (!user) return json({ ok: false, error: 'signin_required' });
    if (body.action === 'noel_register') return json(noelRegister(user, body.wishlist));
    if (body.action === 'noel_draw') return json(noelDraw(user));
    if (body.action === 'noel_admin') return json(noelAdmin(user));
    return json({ ok: false, error: 'unknown_action' });
  } catch (err) {
    return json({ ok: false, error: String(err && err.message || err) });
  }
}

// ── sign-in ─────────────────────────────────────────────────────────────────────
// The page sends Google's ID token; Google's tokeninfo endpoint checks the signature and expiry.
// A verified token is cached until it expires, so polling does not call Google every minute.
function noelVerify(token) {
  token = String(token);
  if (token.length > 4096) return null;
  const cache = CacheService.getScriptCache();
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, token);
  const key = 'noeltok:' + Utilities.base64EncodeWebSafe(digest);
  const hit = cache.get(key);
  if (hit) return JSON.parse(hit);

  const res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(token), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) return null;
  const p = JSON.parse(res.getContentText());
  const now = Math.floor(Date.now() / 1000);
  const exp = Number(p.exp);
  if (p.aud !== NOEL_CLIENT_ID) return null;
  if (p.iss !== 'accounts.google.com' && p.iss !== 'https://accounts.google.com') return null;
  if (String(p.email_verified) !== 'true' || (NOEL_DOMAIN && p.hd !== NOEL_DOMAIN) || !(exp > now)) return null;

  const user = { email: String(p.email).toLowerCase(), name: noelName(p.name || p.email), picture: String(p.picture || '') };
  cache.put(key, JSON.stringify(user), Math.min(exp - now, 21600));
  return user;
}

// "TRẦN THỊ THÙY MỴ - Payment Services - Senior - Product Executive" → "TRẦN THỊ THÙY MỴ"
function noelName(raw) {
  return String(raw).split(/\s+[-–—]\s+/)[0].trim().slice(0, 80);
}

// ── actions ─────────────────────────────────────────────────────────────────────
// Without a token: phase and head count only. Signed in: the list, your row, and your draw if done.
function noelStatus(user) {
  const phase = noelPhase();
  const rows = phase === 'LOCKED' ? noelEnsureNumbers(noelRows().rows) : noelRows().rows;
  const pairs = phase === 'LOCKED' ? noelPairs() : [];
  const out = { ok: true, phase: phase, count: rows.length };
  if (!user) return out;

  const me = noelFind(rows, user.email);
  out.me = {
    email: user.email,
    name: me ? me.name : user.name,
    picture: user.picture,
    registered: !!me,
    wishlist: me ? me.wishlist : '',
    admin: noelIsAdmin(user)
  };
  out.participants = rows.map(function (r) { return { id: r.email, name: r.name, picture: r.picture }; });
  if (phase === 'LOCKED' && me) {
    const pair = pairs.filter(function (p) { return p.giver === user.email; })[0];
    // The recipient's number stays hidden until this person has drawn; their own is never sent.
    if (pair && pair.drawnAt) out.draw = noelRecipient(rows, pair);
  }
  return out;
}

// Registers, or updates the wishlist of someone already registered. Closed once the book is locked.
function noelRegister(user, wishlist) {
  const text = clean(wishlist, NOEL_WISHLIST_MAX);
  if (!text) return { ok: false, error: 'wishlist_required' };
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (noelPhase() !== 'OPEN') return { ok: false, error: 'locked' };
    const data = noelRows();
    const me = noelFind(data.rows, user.email);
    const now = new Date();
    if (me) {
      data.sheet.getRange(me.row, 3).setValue(text);
      data.sheet.getRange(me.row, 6).setValue(now);
    } else {
      data.sheet.appendRow([user.email, clean(user.name, 80), text, user.picture, now, now]);
    }
    return { ok: true };
  } finally {
    lock.releaseLock();
  }
}

// Reads the sheet fresh under the lock, checks the chain has no repeats, then hands back this
// person's recipient. Drawing again returns the same person.
function noelDraw(user) {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (noelPhase() !== 'LOCKED') return { ok: false, error: 'not_locked' };
    const rows = noelEnsureNumbers(noelRows().rows, true);
    if (!noelFind(rows, user.email)) return { ok: false, error: 'not_registered' };

    let pairs = noelPairs();
    // No chain yet (B1 set to LOCKED by hand), or a broken one that nobody has drawn from yet (for
    // example built from duplicated rows): build it again from the current, de-duplicated list.
    if (!pairs.length || (!noelPairsOk(pairs, rows) && !pairs.some(function (p) { return p.drawnAt; }))) pairs = noelMakePairs(rows);
    noelCheckPairs(pairs);
    const pair = pairs.filter(function (p) { return p.giver === user.email; })[0];
    if (!pair) return { ok: false, error: 'no_pair' };
    if (!pair.drawnAt) noelSheet(NOEL_PAIRS_SHEET, NOEL_PAIR_HEADERS).getRange(pair.row, 5).setValue(new Date());
    return { ok: true, draw: noelRecipient(noelRows().rows, pair) }; // re-read: noelMakePairs may have just numbered everyone
  } finally {
    lock.releaseLock();
  }
}

// ── organizer desk ──────────────────────────────────────────────────────────────
function noelIsAdmin(user) {
  return !!user && NOEL_ADMINS.indexOf(user.email) >= 0;
}

// Everyone with their số báo danh and who gives them a gift, for the gift desk and the guessing game.
function noelAdmin(user) {
  if (!noelIsAdmin(user)) return { ok: false, error: 'forbidden' };
  if (noelPhase() !== 'LOCKED') return { ok: false, error: 'not_locked' };
  const rows = noelEnsureNumbers(noelRows().rows);
  const pairs = noelPairs();
  if (!pairs.length) return { ok: false, error: 'not_locked' };
  const people = rows.map(function (r) {
    const pair = pairs.filter(function (p) { return p.receiver === r.email; })[0];
    const giver = pair ? noelFind(rows, pair.giver) : null;
    return {
      id: r.email, name: r.name, picture: r.picture, number: r.number,
      giver: pair ? { name: giver ? giver.name : pair.giverName, picture: giver ? giver.picture : '' } : null
    };
  });
  people.sort(function (a, b) { return (Number(a.number) || 999) - (Number(b.number) || 999); });
  return { ok: true, people: people };
}

// ── sheet menu ──────────────────────────────────────────────────────────────────
function noelLockMenu() {
  const ui = SpreadsheetApp.getUi();
  const data = noelRows();
  const count = data.rows.length;
  if (data.duplicates.length) {
    const lines = data.duplicates.map(function (r) { return 'dòng ' + r.row + ': ' + r.email; }).join('\n');
    ui.alert('Có ' + data.duplicates.length + ' dòng trùng email', 'Các dòng này sẽ không được tính (mỗi email chỉ tính 1 lần). Nên xoá chúng đi:\n' + lines, ui.ButtonSet.OK);
  }
  if (noelPhase() === 'LOCKED' && noelPairs().length) { ui.alert('Đã chốt sổ và ghép cặp rồi.'); return; }
  if (count < NOEL_MIN_PEOPLE) { ui.alert('Cần ít nhất ' + NOEL_MIN_PEOPLE + ' người, hiện có ' + count + '.'); return; }
  const ok = ui.alert('Chốt sổ với ' + count + ' người?',
    'Trang sẽ ngừng nhận đăng ký và mở vòng quay ngay.', ui.ButtonSet.YES_NO);
  if (ok !== ui.Button.YES) return;

  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  let total;
  try {
    const config = noelConfig();
    config.getRange('B1').setValue('LOCKED');
    config.getRange('B2').setValue(new Date());
    total = noelMakePairs(noelRows().rows).length; // rows re-read under the lock, so late sign-ups are in
  } finally {
    lock.releaseLock();
  }
  ui.alert('Đã chốt sổ: ' + total + ' người. Vòng quay đã mở trên trang.');
}

function noelReopenMenu() {
  const ui = SpreadsheetApp.getUi();
  const drawn = noelPairs().filter(function (p) { return p.drawnAt; }).length;
  const warning = drawn ? drawn + ' người đã quay. Mở lại sẽ xoá kết quả của họ và họ phải quay lại.' : 'Ghép cặp hiện tại sẽ bị xoá.';
  if (ui.alert('Mở lại đăng ký?', warning, ui.ButtonSet.YES_NO) !== ui.Button.YES) return;
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    noelWritePairs([]);
    noelNumber([]);
    const config = noelConfig();
    config.getRange('B1').setValue('OPEN');
    config.getRange('B2').setValue('');
  } finally {
    lock.releaseLock();
  }
  ui.alert('Đã mở lại đăng ký.');
}

// ── test accounts (run from the editor: select the function, press Run) ─────────
// Fake participants so the wheel can be tried before real people sign up. They cannot sign in;
// they only fill the list and the chain. Remove them before the real event.
const NOEL_TEST_PREFIX = 'noel-test-';
const NOEL_TEST_PEOPLE = [
  ['TEST Nguyễn Văn An', 'Sách self-help, cà phê hạt'],
  ['TEST Lê Thị Bích Ngọc', 'Nến thơm, không thích đồ ngọt'],
  ['TEST Phạm Minh Khoa', 'Bàn phím cơ mini, sticker dev'],
  ['TEST Hoàng Thu Trang', 'Cây để bàn, sổ tay đẹp'],
  ['TEST Đỗ Quang Huy', 'Bình giữ nhiệt, đồ thể thao'],
  ['TEST Võ Thảo Vy', 'Son, khăn len màu be']
];

function noelSeedTestUsers() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (noelPhase() !== 'OPEN') throw new Error('Đã chốt sổ. Mở lại đăng ký trước khi thêm account test.');
    const data = noelRows();
    const now = new Date();
    let added = 0;
    NOEL_TEST_PEOPLE.forEach(function (p, i) {
      const email = NOEL_TEST_PREFIX + (i + 1) + '@' + (NOEL_DOMAIN || 'example.com');
      if (noelFind(data.rows, email)) return;
      data.sheet.appendRow([email, p[0], p[1], '', now, now]);
      added++;
    });
    Logger.log('Đã thêm ' + added + ' account test.');
  } finally {
    lock.releaseLock();
  }
}

function noelRemoveTestUsers() {
  const lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    if (noelPhase() === 'LOCKED') throw new Error('Đã chốt sổ. Mở lại đăng ký trước khi xoá account test.');
    const data = noelRows();
    const rows = data.rows.filter(function (r) { return r.email.indexOf(NOEL_TEST_PREFIX) === 0; });
    rows.reverse().forEach(function (r) { data.sheet.deleteRow(r.row); });
    Logger.log('Đã xoá ' + rows.length + ' account test.');
  } finally {
    lock.releaseLock();
  }
}

// ── pairing ─────────────────────────────────────────────────────────────────────
// Shuffle, then each person gives to the next one and the last to the first: one closed loop.
function noelMakePairs(rows) {
  if (rows.length < NOEL_MIN_PEOPLE) throw new Error('need_' + NOEL_MIN_PEOPLE + '_people');
  const people = rows.slice();
  for (let i = people.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = people[i]; people[i] = people[j]; people[j] = t;
  }
  const pairs = people.map(function (giver, i) {
    const receiver = people[(i + 1) % people.length];
    return { giver: giver.email, giverName: giver.name, receiver: receiver.email, receiverName: receiver.name, drawnAt: '' };
  });
  noelCheckPairs(pairs);
  noelNumber(rows);
  noelWritePairs(pairs);
  return noelPairs();
}

// A book locked before numbering existed (or with column G cleared by hand) gets numbered on the
// next request, without touching the pairs. Returns the rows with their numbers.
function noelEnsureNumbers(rows, alreadyLocked) {
  if (!rows.some(function (r) { return r.number === ''; })) return rows;
  const lock = alreadyLocked ? null : LockService.getScriptLock();
  if (lock) lock.waitLock(20000);
  try {
    const fresh = noelRows().rows;
    if (fresh.some(function (r) { return r.number === ''; })) noelNumber(fresh);
    return noelRows().rows;
  } finally {
    if (lock) lock.releaseLock();
  }
}

// Numbers everyone 1…N in a random order in column G, so a number says nothing about where a person
// sits in the sign-up list; an empty list clears the column.
function noelNumber(rows) {
  const sheet = noelSheet(NOEL_SHEET, NOEL_HEADERS);
  sheet.getRange(1, NOEL_NUMBER_COL).setValue(NOEL_HEADERS[NOEL_NUMBER_COL - 1]).setFontWeight('bold');
  const last = sheet.getLastRow();
  if (last < 2) return;
  const numbers = rows.map(function (r, i) { return i + 1; });
  for (let i = numbers.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = numbers[i]; numbers[i] = numbers[j]; numbers[j] = t;
  }
  const byRow = {};
  rows.forEach(function (r, i) { byRow[r.row] = numbers[i]; });
  const column = [];
  for (let row = 2; row <= last; row++) column.push([byRow[row] || '']);
  sheet.getRange(2, NOEL_NUMBER_COL, column.length, 1).setValues(column);
}

// The chain is usable when it has no repeats and covers exactly the people now in the list.
function noelPairsOk(pairs, rows) {
  try { noelCheckPairs(pairs); } catch (err) { return false; }
  if (pairs.length !== rows.length) return false;
  return rows.every(function (r) { return pairs.some(function (p) { return p.giver === r.email; }); });
}

function noelCheckPairs(pairs) {
  const givers = {}, receivers = {};
  pairs.forEach(function (p) {
    if (!p.giver || !p.receiver || p.giver === p.receiver) throw new Error('bad_pair');
    if (givers[p.giver] || receivers[p.receiver]) throw new Error('duplicate_pair');
    givers[p.giver] = receivers[p.receiver] = true;
  });
}

function noelWritePairs(pairs) {
  const sheet = noelSheet(NOEL_PAIRS_SHEET, NOEL_PAIR_HEADERS);
  if (sheet.getLastRow() > 1) sheet.getRange(2, 1, sheet.getLastRow() - 1, NOEL_PAIR_HEADERS.length).clearContent();
  if (pairs.length) {
    sheet.getRange(2, 1, pairs.length, NOEL_PAIR_HEADERS.length).setValues(pairs.map(function (p) {
      return [p.giver, clean(p.giverName, 80), p.receiver, clean(p.receiverName, 80), p.drawnAt];
    }));
  }
}

function noelPairs() {
  const sheet = noelSheet(NOEL_PAIRS_SHEET, NOEL_PAIR_HEADERS);
  const n = sheet.getLastRow() - 1;
  if (n < 1) return [];
  return sheet.getRange(2, 1, n, NOEL_PAIR_HEADERS.length).getValues().map(function (r, i) {
    return { row: i + 2, giver: String(r[0]).trim().toLowerCase(), giverName: String(r[1]), receiver: String(r[2]).trim().toLowerCase(), receiverName: String(r[3]), drawnAt: r[4] };
  }).filter(function (p) { return p.giver; });
}

function noelRecipient(rows, pair) {
  const r = noelFind(rows, pair.receiver);
  return { id: pair.receiver, name: r ? r.name : pair.receiverName, picture: r ? r.picture : '', wishlist: r ? r.wishlist : '', number: r ? r.number : '' };
}

// ── sheets ──────────────────────────────────────────────────────────────────────
function noelRows() {
  const sheet = noelSheet(NOEL_SHEET, NOEL_HEADERS);
  const n = sheet.getLastRow() - 1;
  const values = n > 0 ? sheet.getRange(2, 1, n, NOEL_HEADERS.length).getValues() : [];
  // A row copied or pasted twice in the sheet must not count as a second person: the first row of
  // each email wins, later ones are reported as duplicates and left out of the list and the chain.
  const seen = {}, duplicates = [];
  const rows = values.map(function (r, i) {
    return { row: i + 2, email: String(r[0]).trim().toLowerCase(), name: String(r[1]), wishlist: String(r[2]), picture: String(r[3]), number: r[6] === '' ? '' : Number(r[6]) };
  }).filter(function (r) {
    if (!r.email) return false;
    if (seen[r.email]) { duplicates.push(r); return false; }
    seen[r.email] = true;
    return true;
  });
  return { sheet: sheet, rows: rows, duplicates: duplicates };
}

function noelFind(rows, email) {
  return rows.filter(function (r) { return r.email === email; })[0] || null;
}

function noelPhase() {
  return String(noelConfig().getRange('B1').getValue()).trim().toUpperCase() === 'LOCKED' ? 'LOCKED' : 'OPEN';
}

function noelConfig() {
  const book = SpreadsheetApp.getActive();
  let sheet = book.getSheetByName(NOEL_CONFIG_SHEET);
  if (!sheet) {
    sheet = book.insertSheet(NOEL_CONFIG_SHEET);
    sheet.getRange('A1:B2').setValues([['Trạng thái', 'OPEN'], ['Chốt sổ lúc', '']]);
    sheet.getRange('A1:A2').setFontWeight('bold');
    sheet.getRange('B1').setDataValidation(SpreadsheetApp.newDataValidation().requireValueInList(['OPEN', 'LOCKED']).build());
  }
  return sheet;
}

function noelSheet(name, headers) {
  const book = SpreadsheetApp.getActive();
  let sheet = book.getSheetByName(name);
  if (!sheet) {
    sheet = book.insertSheet(name);
    sheet.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  if (sheet.isSheetHidden()) sheet.showSheet(); // earlier versions hid the pairs tab
  return sheet;
}

// ── helpers ─────────────────────────────────────────────────────────────────────
// Trims, caps length, and stops text starting with = + - @ from being read as a formula.
function clean(value, max) {
  const text = String(value == null ? '' : value).trim().slice(0, max);
  return /^[=+\-@]/.test(text) ? "'" + text : text;
}

function json(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}
