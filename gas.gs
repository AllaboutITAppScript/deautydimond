/************************************************************
 * แผงตั้งค่าระบบทายหวย — เก็บการตั้งค่าไว้ใน Google Sheet
 *
 * การตั้งค่าทั้งหมด (เปิด/ปิด, เวลาเปิด-ปิด, งวดพิเศษ, รหัสผ่าน)
 * จะถูกบันทึกลง Google Sheet ชื่อ "LotteryConfig" แทน Script Properties
 *
 * วิธีติดตั้ง (ทำครั้งเดียวเท่านั้น):
 * 1. เปิด https://script.google.com แล้วกด "โปรเจกต์ใหม่" (New project)
 *    - ถ้าต้องการให้ใช้สเปรดชีตที่เลือกเอง: สร้างจาก Google Sheets
 *      > Extensions > Apps Script (สคริปต์จะผูกกับชีตนั้น)
 * 2. ลบโค้ดเดิมทิ้ง แล้ววางโค้ดไฟล์นี้ทั้งหมดทับ
 * 3. กดปุ่ม "ปรับใช้" (Deploy) > New deployment > เลือก Web app
 *    - Execute as: Me (ฉัน)
 *    - Who has access: Anyone (ทุกคน)
 * 4. กด Deploy แล้วคัดลอก URL ที่ได้ (ลงท้ายด้วย /exec)
 * 5. เปิดไฟล์ config.json ใน GitHub แล้วใส่ URL ลงในช่อง "gasUrl" (แทน "")
 *    แล้วกด Commit — ทำแค่ครั้งนี้ครั้งเดียว
 * 6. เสร็จ! จากนี้เปิด settings.html ตั้งค่า แล้วกด "บันทึกการตั้งค่า" ได้เลย
 *    ระบบจะสร้าง Google Sheet "LotteryConfig" ให้อัตโนมัติครั้งแรก (หรือใช้ชีต
 *    ที่สคริปต์ผูกอยู่) ไม่ต้องแตะ GitHub อีก
 *
 * ⚠️ ถ้าเป็นสคริปต์ที่ปรับใช้อยู่แล้ว: แก้โค้ดเสร็จให้กด
 *    Deploy > Manage deployments > แก้ไข (ดินสอ) > Version: New version > Deploy
 *    เพื่ออัปเดตโดยใช้ URL เดิม (ลงท้าย /exec) — และกดอนุญาต (Authorize)
 *    เมื่อระบบขอสิทธิ์เข้าถึง Google Sheets/Drive
 ************************************************************/

var CONFIG_SHEET = 'LotteryConfig';
var PROP_SHEET_ID = 'LOTTERY_SHEET_ID';
var DEFAULT_PIN = '1234';
var LINE_TOKEN_PROP = 'LINE_BROADCAST_CHANNEL_ACCESS_TOKEN';
var FLEX_TRIGGER_HANDLER = 'processScheduledFlexBroadcast';

function doGet(e) {
  try {
    var action = (e && e.parameter && e.parameter.action) || 'getConfig';
    if (action === 'getConfig') {
      return json_(getConfigPayload());
    }
    return json_({ success: false, message: 'ไม่รู้จัก action: ' + action });
  } catch (err) {
    // ไม่ให้ค้าง/error เงียบ — คืน JSON พร้อมข้อความเสมอ
    return json_({ success: false, message: 'เกิดข้อผิดพลาด: ' + err });
  }
}

function doPost(e) {
  try {
    var body = JSON.parse(e.postData.contents);
    var action = body.action || 'saveConfig';
    if (action === 'sendFlexNow') {
      if (String(body.pin || '') !== getPin()) return json_({ success: false, message: 'รหัสผ่านไม่ถูกต้อง' });
      return json_(broadcastFlex_(String(body.lineAccessToken || '').trim() || getLineToken_(), body.altText, body.contents));
    }
    if (action === 'saveConfig') {
      var enteredPin = String(body.pin || '');
      if (enteredPin !== getPin()) {
        return json_({ success: false, message: 'รหัสผ่านไม่ถูกต้อง' });
      }
      var cfg = {
        manualOverride: body.manualOverride || null,
        defaultOpen: String(body.defaultOpen || '06:00'),
        defaultClose: String(body.defaultClose || '14:00'),
        updatedAt: new Date().toISOString()
      };
      // เก็บค่าเดิมไว้ ถ้า client ไม่ส่งฟิลด์นั้นมา (กันบันทึกทับลบข้อมูลทิ้ง)
      if (body.overrides !== undefined) cfg.overrides = Array.isArray(body.overrides) ? body.overrides : [];
      if (body.banners !== undefined) cfg.banners = Array.isArray(body.banners) ? body.banners : [];
      if (body.flexScheduler !== undefined) {
        var fs = body.flexScheduler || {};
        validateFlexScheduler_(fs);
        cfg.flexScheduler = { enabled: fs.enabled === true, timeMode: 'systemOpen', altText: String(fs.altText || ''), contents: fs.contents || null };
      }
      var newLineToken = String(body.lineAccessToken || '').trim();
      if (newLineToken) PropertiesService.getScriptProperties().setProperty(LINE_TOKEN_PROP, newLineToken);
      if (cfg.flexScheduler && cfg.flexScheduler.enabled && !getLineToken_()) throw new Error('กรุณากรอก LINE Channel Access Token ก่อนเปิด Scheduler');
      // เปลี่ยน PIN ถ้ากรอก PIN ใหม่ (อย่างน้อย 4 ตัว)
      var newPin = String(body.newPin || '').trim();
      if (newPin.length >= 4) {
        setPin_(newPin);
      }
      setConfig_(cfg);
      if (cfg.flexScheduler) { if (cfg.flexScheduler.enabled) installFlexTrigger_(); else removeFlexTriggers_(); }
      var out = getConfigPayload();
      out.success = true;
      out.message = 'บันทึกสำเร็จ (ลง Google Sheet)';
      return json_(out);
    }
    return json_({ success: false, message: 'ไม่รู้จัก action: ' + action });
  } catch (err) {
    return json_({ success: false, message: 'เกิดข้อผิดพลาด: ' + err });
  }
}

// =====================================================================
// การอ่าน/เขียน Google Sheet (ชีต "LotteryConfig" รูปแบบ key | value)
// =====================================================================

// หาสเปรดชีตที่ใช้เก็บการตั้งค่า:
//   1. ชีตที่สคริปต์ผูกอยู่ (สร้างจาก Google Sheets > Extensions > Apps Script)
//   2. ID ที่เคยบันทึกไว้ใน Script Properties
//   3. ยังไม่มี → สร้างสเปรดชีต "LotteryConfig" ใหม่ให้อัตโนมัติ (ครั้งแรก)
function getStore_() {
  var ss = null;
  try { ss = SpreadsheetApp.getActiveSpreadsheet(); } catch (e) {}
  if (!ss) {
    var id = PropertiesService.getScriptProperties().getProperty(PROP_SHEET_ID);
    if (id) {
      try { ss = SpreadsheetApp.openById(id); } catch (e) {}
    }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('LotteryConfig');
    PropertiesService.getScriptProperties().setProperty(PROP_SHEET_ID, ss.getId());
  }
  var sheet = ss.getSheetByName(CONFIG_SHEET);
  if (!sheet) {
    sheet = ss.insertSheet(CONFIG_SHEET);
    sheet.getRange('A1:B1').setValues([['key', 'value']]);
  }
  migrateFromProperties_(sheet);
  return sheet;
}

// ย้ายข้อมูลเก่าที่เคยเก็บใน Script Properties (เวอร์ชันก่อนหน้า) เข้าชีต — ทำครั้งเดียว
function migrateFromProperties_(sheet) {
  var props = PropertiesService.getScriptProperties();
  var raw = props.getProperty('LOTTERY_CONFIG');
  var pin = props.getProperty('LOTTERY_ADMIN_PIN');
  if (!raw && !pin) return;
  var map = readAll_(sheet);
  if (!map.config && raw) {
    setCell_(sheet, 'config', raw);
    props.deleteProperty('LOTTERY_CONFIG');
  }
  if (!map.pin && pin) {
    setCell_(sheet, 'pin', pin);
    props.deleteProperty('LOTTERY_ADMIN_PIN');
  }
}

// ค้นหาแถวของ key ในชีต (คืน { row, value } หรือ null)
function getCell_(sheet, key) {
  var last = sheet.getLastRow();
  if (last < 2) return null;
  var vals = sheet.getRange(1, 1, last, 2).getValues();
  for (var i = 1; i < vals.length; i++) {
    if (String(vals[i][0]) === key) return { row: i + 1, value: vals[i][1] };
  }
  return null;
}

function setCell_(sheet, key, value) {
  var found = getCell_(sheet, key);
  if (found) {
    sheet.getRange(found.row, 2).setValue(value);
  } else {
    sheet.appendRow([key, value]);
  }
}

// อ่านทุกแถวในชีตเป็น { key: value }
function readAll_(sheet) {
  var map = {};
  var last = sheet.getLastRow();
  if (last >= 2) {
    var vals = sheet.getRange(1, 1, last, 2).getValues();
    for (var i = 1; i < vals.length; i++) {
      var k = String(vals[i][0] || '');
      if (k) map[k] = vals[i][1];
    }
  }
  return map;
}

// =====================================================================
// ข้อมูลการตั้งค่า
// =====================================================================

function getPin() {
  var map = readAll_(getStore_());
  return map.pin ? String(map.pin) : DEFAULT_PIN;
}

function setPin_(pin) {
  setCell_(getStore_(), 'pin', pin);
}

function setConfig_(cfg) {
  setCell_(getStore_(), 'config', JSON.stringify(cfg));
}

function getConfigPayload() {
  var map = readAll_(getStore_());
  var cfg = null;
  if (map.config) {
    try { cfg = JSON.parse(String(map.config)); } catch (e) {}
  }
  if (!cfg) {
    cfg = { manualOverride: null, defaultOpen: '06:00', defaultClose: '14:00', overrides: [], banners: [], updatedAt: null };
  }
  // ส่ง SHA-256 ของ PIN ให้หน้าเว็บใช้ตรวจก่อนเปิดหน้าตั้งค่า
  cfg.adminPinHash = sha256Hex(getPin());
  cfg.lineTokenConfigured = !!getLineToken_();
  return cfg;
}

function sha256Hex(str) {
  var raw = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, str, Utilities.Charset.UTF_8);
  var hex = '';
  for (var i = 0; i < raw.length; i++) {
    var b = (raw[i] + 256) % 256;
    hex += ('0' + b.toString(16)).slice(-2);
  }
  return hex;
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}


// LINE Flex Broadcast Scheduler: ส่งในวันงวดปกติและวันพิเศษที่เปิดเท่านั้น
function validateFlexScheduler_(fs) {
  if (fs.enabled === true) {
    // เวลา Broadcast อ้างอิงเวลาเปิดระบบ (defaultOpen หรือ overrides[].open) เท่านั้น
    if (!String(fs.altText || '').trim()) throw new Error('กรุณาระบุ AltText');
    if (!fs.contents || (fs.contents.type !== 'bubble' && fs.contents.type !== 'carousel')) throw new Error('Flex JSON ต้องเป็น bubble หรือ carousel');
  }
}
function getLineToken_() {
  return PropertiesService.getScriptProperties().getProperty(LINE_TOKEN_PROP) || '';
}
function installFlexTrigger_() {
  removeFlexTriggers_();
  ScriptApp.newTrigger(FLEX_TRIGGER_HANDLER).timeBased().everyMinutes(1).create();
}
function removeFlexTriggers_() {
  ScriptApp.getProjectTriggers().forEach(function(t) {
    if (t.getHandlerFunction() === FLEX_TRIGGER_HANDLER) ScriptApp.deleteTrigger(t);
  });
}
function isConfiguredDrawDate_(dateStr) {
  var cfg = getConfigPayload();
  var overrides = Array.isArray(cfg.overrides) ? cfg.overrides : [];
  for (var i = 0; i < overrides.length; i++) {
    if (overrides[i] && overrides[i].date === dateStr) return overrides[i].enabled !== false;
  }
  var day = Number(dateStr.slice(8, 10));
  return day === 1 || day === 16;
}
function getConfiguredDrawInfo_(cfg, dateStr) {
  var overrides = Array.isArray(cfg.overrides) ? cfg.overrides : [];
  for (var i = 0; i < overrides.length; i++) {
    if (overrides[i] && overrides[i].date === dateStr) {
      return { enabled: overrides[i].enabled !== false, openTime: overrides[i].open || cfg.defaultOpen || '06:00' };
    }
  }
  var day = Number(dateStr.slice(8, 10));
  return { enabled: day === 1 || day === 16, openTime: cfg.defaultOpen || '06:00' };
}
function processScheduledFlexBroadcast() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { success: false, message: 'Scheduler กำลังทำงานอยู่' };
  try {
    var cfg = getConfigPayload(), fs = cfg.flexScheduler || {};
    if (fs.enabled !== true || !fs.contents || !fs.altText) return { success: true, skipped: true, message: 'ยังไม่ได้เปิด Scheduler' };
    var tz = 'Asia/Bangkok', now = new Date();
    var dateKey = Utilities.formatDate(now, tz, 'yyyy-MM-dd'), timeKey = Utilities.formatDate(now, tz, 'HH:mm');
    var currentMinute = Number(timeKey.slice(0, 2)) * 60 + Number(timeKey.slice(3, 5));
    var drawInfo = getConfiguredDrawInfo_(cfg, dateKey);
    if (!drawInfo.enabled) return { success: true, skipped: true, message: 'วันนี้ปิดงวด จึงไม่ส่ง Broadcast' };
    var openingTime = drawInfo.openTime || cfg.defaultOpen || '06:00';
    var targetMinute = Number(String(openingTime).slice(0, 2)) * 60 + Number(String(openingTime).slice(3, 5));
    if (currentMinute < targetMinute) return { success: true, skipped: true, message: 'ยังไม่ถึงเวลาเปิดระบบ ' + openingTime } ;
    var props = PropertiesService.getScriptProperties(), sentKey = 'FLEX_BROADCAST_SENT_' + dateKey;
    if (props.getProperty(sentKey)) return { success: true, skipped: true, message: 'วันนี้ส่งไปแล้ว' };
    var result = broadcastFlex_(getLineToken_(), fs.altText, fs.contents);
    if (result.success) props.setProperty(sentKey, new Date().toISOString());
    return result;
  } finally { lock.releaseLock(); }
}
function broadcastFlex_(token, altText, contents) {
  if (!token) return { success: false, message: 'ไม่พบ Channel Access Token กรุณาบันทึกการตั้งค่า' };
  if (!altText || String(altText).length > 400) return { success: false, message: 'AltText ต้องมีความยาว 1-400 ตัวอักษร' };
  if (!contents || (contents.type !== 'bubble' && contents.type !== 'carousel')) return { success: false, message: 'Flex contents ไม่ถูกต้อง' };
  var response = UrlFetchApp.fetch('https://api.line.me/v2/bot/message/broadcast', {
    method: 'post', contentType: 'application/json',
    headers: { Authorization: 'Bearer ' + token },
    payload: JSON.stringify({ messages: [{ type: 'flex', altText: String(altText), contents: contents }] }),
    muteHttpExceptions: true
  });
  var code = response.getResponseCode(), body = response.getContentText();
  if (code >= 200 && code < 300) return { success: true, message: 'ส่ง Broadcast สำเร็จ', sentAt: new Date().toISOString() };
  return { success: false, message: 'LINE API ตอบกลับ HTTP ' + code + ': ' + body };
}
