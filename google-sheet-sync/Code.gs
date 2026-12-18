/**
 * Geek CRM <-> Google Sheet sync ("Geek CRM Leads")
 * Paste this into the sheet once: Extensions > Apps Script > Code.gs (replace everything), save,
 * then reload the sheet and use the menu "Geek CRM > Set up".
 *
 * Tabs (made by Set up, columns decided by the CRM - a later column change in the CRM needs no new paste):
 *   All Leads > Opportunity > Accounts > Estimates > Invoice
 * - Email is column B in every tab: it links one person across the tabs.
 * - Sr. No: 1, 2, 3 ... in date order; the second person of the same company is 5.1, 5.2 ...
 *   (type a new row with 5.1 and the person is added to row 5's company as a referral).
 * - Status is a dropdown. Future follow ups need FFU Date, FFU Subject and FFU Message (the email goes by itself on the day).
 * - Dates are real dates: edit them by hand and the CRM keeps your date.
 * - Edit any cell and the CRM is updated within 5 minutes; CRM changes come back every 5 minutes. The latest edit wins.
 * - Only people with an active login in the Geek CRM (Employees page) can open or edit this sheet and the account
 *   folders; nobody else can even view it. The list follows the CRM by itself.
 * - Accounts: a Drive folder each ("Drive Folder" column); CRM files are copied in, and files the team adds are read
 *   and sent to the CRM (estimates become bills, invoices / POs / GST go on the account's deal).
 */

var PARENT_FOLDER = 'Geek CRM - Accounts';
var AUTO = ['Last Updated', 'CRM ID', 'Order', 'Edited']; // filled by the sync, never sent to the CRM
var HIDDEN = ['CRM ID', 'Order', 'Edited'];
var TIME_LIMIT_MS = 5 * 60 * 1000;

/* ---------------- menu + setup ---------------- */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Geek CRM')
    .addItem('Sync now', 'syncNow')
    .addItem('Set up', 'setup')
    .addItem('Sync status', 'showStatus')
    .addToUi();
}

function setup() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var url = ui.prompt('Geek CRM address', 'For example https://crm.geekcreativeagency.com\n(leave empty to keep: ' + (props.getProperty('CRM_URL') || 'not set') + ')', ui.ButtonSet.OK_CANCEL);
  if (url.getSelectedButton() !== ui.Button.OK) return;
  var secret = ui.prompt('Sheet sync secret', 'The SHEET_SYNC_SECRET value from the CRM server .env file\n(leave empty to keep the saved one)', ui.ButtonSet.OK_CANCEL);
  if (secret.getSelectedButton() !== ui.Button.OK) return;
  if (url.getResponseText().trim()) props.setProperty('CRM_URL', url.getResponseText().trim().replace(/\/+$/, ''));
  if (secret.getResponseText().trim()) props.setProperty('SECRET', secret.getResponseText().trim());
  if (!props.getProperty('CRM_URL') || !props.getProperty('SECRET')) return ui.alert('The CRM address and the secret are both needed.');
  ['SHARED', 'SHARED_AT', 'NOTES', 'TEAM'].forEach(function (k) {
    props.deleteProperty(k);
  });
  props.setProperty('LAST_PUSH', new Date().toISOString());

  var cfg = api_('get', '/tabs');
  var ss = SpreadsheetApp.getActive();
  // the old single "CRM" tab is not used any more
  var old = ss.getSheetByName('CRM');
  if (old) old.setName('CRM (old - can delete)');
  cfg.tabs.forEach(function (t, i) {
    var sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name, i);
    layout_(sh, t);
  });
  props.setProperty('TABS', JSON.stringify(cfg.tabs.map(function (t) { return t.name; })));

  ScriptApp.getProjectTriggers().forEach(function (tr) {
    ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('onEditStamp').forSpreadsheet(ss).onEdit().create();
  ui.alert('Set up done. The first sync brings every lead, opportunity, account, estimate and invoice from the CRM (about a minute). Starting it now.');
  sync();
}

/** header row, frozen row, hidden columns, dropdowns and date format of one tab */
function layout_(sh, t) {
  var H = t.headers.concat(['Edited']);
  var cur = sh.getLastColumn() ? sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0] : [];
  if (cur.slice(0, H.length).join('|') !== H.join('|')) {
    if (sh.getMaxColumns() < H.length) sh.insertColumnsAfter(sh.getMaxColumns(), H.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, H.length).setValues([H]);
  }
  sh.getRange(1, 1, 1, H.length).setFontWeight('bold').setBackground('#fff200').setWrap(true);
  sh.setFrozenRows(1);
  HIDDEN.forEach(function (h) {
    sh.hideColumns(H.indexOf(h) + 1);
  });
  rules_(sh, t);
}
function rules_(sh, t) {
  var H = t.headers.concat(['Edited']);
  var rows = Math.max(sh.getMaxRows(), sh.getLastRow() + 200) - 1;
  if (sh.getMaxRows() < rows + 1) sh.insertRowsAfter(sh.getMaxRows(), rows + 1 - sh.getMaxRows());
  Object.keys(t.dropdowns || {}).forEach(function (col) {
    var c = H.indexOf(col) + 1;
    if (!c) return;
    var rule = SpreadsheetApp.newDataValidation().requireValueInList(t.dropdowns[col], true).setAllowInvalid(false).setHelpText('Pick one: ' + t.dropdowns[col].join(', ')).build();
    sh.getRange(2, c, rows, 1).setDataValidation(rule);
  });
  (t.dates || []).forEach(function (col) {
    var c = H.indexOf(col) + 1;
    if (!c) return;
    var rule = SpreadsheetApp.newDataValidation().requireDate().setAllowInvalid(false).setHelpText('A date, for example 17 Aug 2026').build();
    sh.getRange(2, c, rows, 1).setNumberFormat('d mmm yyyy').setDataValidation(rule);
  });
  var lu = H.indexOf('Last Updated') + 1;
  if (lu) sh.getRange(2, lu, rows, 1).setNumberFormat('d mmm yyyy, h:mm am/pm');
}

function showStatus() {
  var p = PropertiesService.getScriptProperties();
  SpreadsheetApp.getUi().alert('Last sync: ' + (p.getProperty('LAST_RUN') || 'never') + '\n\n' + (p.getProperty('LAST_RESULT') || ''));
}
function syncNow() {
  sync();
  showStatus();
}

/* ---------------- an edit stamps the row (so it is sent to the CRM) ---------------- */
function onEditStamp(e) {
  var r = e.range;
  var sh = r.getSheet();
  if (r.getRow() < 2) return;
  var tabs = JSON.parse(PropertiesService.getScriptProperties().getProperty('TABS') || '[]');
  if (tabs.indexOf(sh.getName()) < 0) return;
  var H = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0];
  var edited = H.indexOf('Edited') + 1;
  if (!edited) return;
  var first = r.getColumn();
  var last = first + r.getNumColumns() - 1;
  var real = false;
  for (var c = first; c <= last; c++) if (AUTO.indexOf(String(H[c - 1])) < 0) real = true;
  if (!real) return;
  var now = new Date();
  var vals = [];
  for (var i = 0; i < r.getNumRows(); i++) vals.push([now]);
  sh.getRange(r.getRow(), edited, r.getNumRows(), 1).setValues(vals);
}

/* ---------------- the sync ---------------- */
function sync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  var started = Date.now();
  var props = PropertiesService.getScriptProperties();
  var log = [];
  try {
    if (!props.getProperty('CRM_URL') || !props.getProperty('SECRET')) throw new Error('Not set up: use Geek CRM > Set up');
    var cfg = api_('get', '/tabs');
    props.setProperty('TABS', JSON.stringify(cfg.tabs.map(function (t) { return t.name; })));
    var ss = SpreadsheetApp.getActive();
    var startIso = new Date().toISOString();
    var notes = JSON.parse(props.getProperty('NOTES') || '{}');
    cfg.tabs.forEach(function (t) {
      var sh = ss.getSheetByName(t.name);
      if (!sh) {
        sh = ss.insertSheet(t.name);
        layout_(sh, t);
      }
      log.push(t.name + ': ' + push_(sh, t, props, notes));
    });
    props.setProperty('LAST_PUSH', startIso);
    cfg.tabs.forEach(function (t) {
      var sh = ss.getSheetByName(t.name);
      log.push(t.name + ': ' + pull_(sh, t, startIso, notes));
      rules_(sh, t);
    });
    props.setProperty('NOTES', JSON.stringify(notes));
    var shared = share_();
    if (shared) log.push(shared);
    log.push(drive_(ss.getSheetByName('Accounts'), started));
    props.setProperty('LAST_RESULT', log.join('\n'));
  } catch (err) {
    props.setProperty('LAST_RESULT', 'Stopped: ' + err.message);
  } finally {
    props.setProperty('LAST_RUN', new Date().toString());
    lock.releaseLock();
  }
}

/** rows edited in the tab since the last sync (and new rows) go to the CRM */
function push_(sh, t, props, notes) {
  var lastPush = new Date(props.getProperty('LAST_PUSH') || 0);
  var data = sh.getDataRange().getValues();
  if (data.length < 2) return 'nothing to send';
  var ci = index_(data[0]);
  if (ci['CRM ID'] === undefined || ci['Edited'] === undefined) return 'columns missing: use Geek CRM > Set up';
  var bySr = {};
  for (var i = 1; i < data.length; i++) if (data[i][ci['CRM ID']]) bySr[String(data[i][ci['Sr. No']]).trim()] = data[i][ci['CRM ID']];
  var rows = [];
  for (i = 1; i < data.length; i++) {
    var row = data[i];
    var id = row[ci['CRM ID']];
    var ed = row[ci['Edited']];
    var edited = ed instanceof Date ? ed : ed ? new Date(ed) : null;
    var filled = t.headers.some(function (h) {
      return AUTO.indexOf(h) < 0 && h !== 'Sr. No' && ci[h] !== undefined && String(row[ci[h]]).trim() !== '';
    });
    var isNew = !id && filled;
    if (!(edited && edited > lastPush) && !isNew) continue;
    var values = {};
    t.headers.forEach(function (h) {
      if (AUTO.indexOf(h) < 0 && (t.readOnly || []).indexOf(h) < 0 && ci[h] !== undefined) values[h] = cell_(row[ci[h]]);
    });
    var sr = String(row[ci['Sr. No']] || '').trim();
    var parent = /^\d+\.\d+$/.test(sr) ? bySr[sr.split('.')[0]] || '' : '';
    rows.push({ key: i + 1, id: id || '', parentId: parent, values: values, editedAt: (edited || new Date()).toISOString() });
  }
  if (!rows.length) return 'nothing new';
  var changed = 0, noted = 0;
  for (var s = 0; s < rows.length; s += 100) {
    var res = api_('post', '/rows', { tab: t.name, rows: rows.slice(s, s + 100) });
    res.results.forEach(function (r) {
      var msg = r.skip || r.note || (r.older ? 'The CRM changed this person after your edit, so the CRM value was kept. Edit again if needed.' : '');
      if (r.id) {
        sh.getRange(r.key, ci['CRM ID'] + 1).setValue(r.id);
        if (msg) notes[t.name + '|' + r.id] = msg;
        else delete notes[t.name + '|' + r.id];
      } else if (msg) {
        sh.getRange(r.key, ci['Email'] + 1).setNote(msg); // a new row the CRM could not take: it stays, with the reason
      }
      if (msg) noted++;
      if (r.changed) changed++;
    });
  }
  return 'sent ' + rows.length + ' rows, ' + changed + ' changed' + (noted ? ', ' + noted + ' with a note (see the yellow-cornered cells)' : '');
}

/** the tab is rewritten from the CRM, in order; rows edited during this sync and new rows the CRM did not take stay */
function pull_(sh, t, startIso, notes) {
  var res = api_('get', '/rows?tab=' + encodeURIComponent(t.name));
  var H = t.headers.concat(['Edited']);
  var data = sh.getDataRange().getValues();
  var ci = index_(data[0]);
  var start = new Date(startIso);
  var keep = {}; // CRM ID -> the sheet's row (edited after this sync started: sent next time)
  var loose = []; // rows with no CRM ID (the CRM could not take them yet)
  var looseNotes = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var id = row[ci['CRM ID']];
    var ed = row[ci['Edited']];
    var mapped = H.map(function (h) {
      return ci[h] === undefined ? '' : row[ci[h]];
    });
    if (id && ed instanceof Date && ed > start) keep[id] = mapped;
    else if (!id && H.some(function (h) { return AUTO.indexOf(h) < 0 && h !== 'Sr. No' && ci[h] !== undefined && String(row[ci[h]]).trim() !== ''; })) {
      loose.push(mapped);
      looseNotes.push(ci['Email'] !== undefined ? sh.getRange(i + 1, ci['Email'] + 1).getNote() : '');
    }
  }
  var dateCols = {};
  (t.dates || []).forEach(function (h) { dateCols[h] = true; });
  var out = res.rows.map(function (r) {
    if (keep[r.id]) return keep[r.id];
    return H.map(function (h) {
      if (h === 'CRM ID') return r.id;
      if (h === 'Order') return r.order;
      if (h === 'Edited') return '';
      if (h === 'Last Updated') return r.updatedAt ? new Date(r.updatedAt) : '';
      var v = r.values[h];
      if (v === undefined || v === null) return '';
      if (dateCols[h] && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
        var p = String(v).split('-');
        return new Date(Number(p[0]), Number(p[1]) - 1, Number(p[2]));
      }
      return v;
    });
  });
  var all = out.concat(loose);
  var last = sh.getLastRow();
  if (last > 1) {
    sh.getRange(2, 1, last - 1, Math.max(sh.getLastColumn(), H.length)).clearContent().clearNote();
  }
  if (all.length) {
    var srCol = H.indexOf('Sr. No') + 1;
    sh.getRange(2, srCol, all.length, 1).setNumberFormat('@'); // 5.1 stays 5.1 (text), never 5.10 -> 5.1
    sh.getRange(2, 1, all.length, H.length).setValues(all);
  }
  // notes: why an edit was not taken
  var idCol = H.indexOf('CRM ID');
  var stCol = (H.indexOf('Status') >= 0 ? H.indexOf('Status') : H.indexOf('Email')) + 1;
  var shown = 0;
  out.forEach(function (row, k) {
    var msg = notes[t.name + '|' + row[idCol]];
    if (msg) {
      sh.getRange(k + 2, stCol).setNote(msg);
      shown++;
    }
  });
  looseNotes.forEach(function (n, k) {
    if (n) sh.getRange(out.length + k + 2, H.indexOf('Email') + 1).setNote(n);
  });
  return res.rows.length + ' rows from the CRM' + (loose.length ? ', ' + loose.length + ' new rows waiting (see the note on Email)' : '') + (shown ? ', ' + shown + ' notes' : '');
}

/* ---------------- who can open the sheet: only active CRM team logins ---------------- */
function share_() {
  var props = PropertiesService.getScriptProperties();
  var team = (api_('get', '/team').emails || []).map(function (e) { return String(e).toLowerCase(); });
  if (!team.length) return '';
  var key = team.slice().sort().join(',');
  var lastAt = Number(props.getProperty('SHARED_AT') || 0);
  if (props.getProperty('SHARED') === key && Date.now() - lastAt < 60 * 60 * 1000) return '';
  var ss = SpreadsheetApp.getActive();
  var me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  var parent = folder_(DriveApp.getRootFolder(), PARENT_FOLDER);
  var added = [], removed = [];
  [DriveApp.getFileById(ss.getId()), parent].forEach(function (item) {
    try {
      item.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE); // no "anyone with the link"
    } catch (e) {}
    var owner = '';
    try {
      owner = String(item.getOwner().getEmail() || '').toLowerCase();
    } catch (e) {}
    var have = {};
    item.getEditors().forEach(function (u) {
      var em = String(u.getEmail() || '').toLowerCase();
      have[em] = true;
      if (em && em !== me && em !== owner && team.indexOf(em) < 0) {
        item.removeEditor(em);
        removed.push(em);
      }
    });
    item.getViewers().forEach(function (u) {
      var em = String(u.getEmail() || '').toLowerCase();
      if (em && em !== me && em !== owner && team.indexOf(em) < 0) {
        try {
          item.removeViewer(em);
          removed.push(em);
        } catch (e) {}
      }
    });
    var add = team.filter(function (e) { return !have[e] && e !== me && e !== owner; });
    add.forEach(function (e) {
      try {
        item.addEditor(e);
        added.push(e);
      } catch (err) {}
    });
  });
  props.setProperty('SHARED', key);
  props.setProperty('SHARED_AT', String(Date.now()));
  if (!added.length && !removed.length) return '';
  return 'Access: ' + (added.length ? 'given to ' + unique_(added).join(', ') : '') + (removed.length ? (added.length ? '; ' : '') + 'removed for ' + unique_(removed).join(', ') : '');
}

/* ---------------- accounts: a Drive folder each ---------------- */
function drive_(sh, started) {
  if (!sh) return 'Drive: no Accounts tab';
  var data = sh.getDataRange().getValues();
  var ci = index_(data[0]);
  var parent = folder_(DriveApp.getRootFolder(), PARENT_FOLDER);
  var made = 0, copied = 0, sent = 0;
  for (var i = 1; i < data.length; i++) {
    if (Date.now() - started > TIME_LIMIT_MS) break;
    var row = data[i];
    var crmId = String(row[ci['CRM ID']] || '');
    if (crmId.indexOf('c:') !== 0) continue;
    var cid = crmId.slice(2);
    var link = row[ci['Drive Folder']];
    var f = null;
    var m = String(link || '').match(/folders\/([A-Za-z0-9_-]+)/);
    if (m) {
      try {
        f = DriveApp.getFolderById(m[1]);
      } catch (e) {
        f = null;
      }
    }
    if (!f) {
      f = folder_(parent, String(row[ci['Brand name']] || 'Company').replace(/[\\/]/g, '-'));
      link = f.getUrl();
      api_('post', '/drive', { id: cid, url: link });
      sh.getRange(i + 1, ci['Drive Folder'] + 1).setValue(link);
      made++;
    }
    var have = {};
    var mine = [];
    var it = f.getFiles();
    while (it.hasNext()) {
      var file = it.next();
      var d = file.getDescription() || '';
      if (d.indexOf('crm:') === 0) have[d.slice(4)] = true;
      else if (d !== 'crm-sent') mine.push(file);
    }
    var list = api_('get', '/rows?company=' + cid);
    var files = (list.rows && list.rows[0] && list.rows[0].files) || [];
    files.forEach(function (x) {
      if (have[x.id] || Date.now() - started > TIME_LIMIT_MS) return;
      var resp = fetch_('get', '/file/' + x.id);
      if (resp.getResponseCode() !== 200) return;
      f.createFile(resp.getBlob().setName(x.name)).setDescription('crm:' + x.id);
      copied++;
    });
    mine.forEach(function (file) {
      if (Date.now() - started > TIME_LIMIT_MS) return;
      if (file.getSize() > 10 * 1024 * 1024) {
        file.setDescription('crm-sent');
        return;
      }
      var blob = file.getBlob();
      var res = api_('post', '/upload', { company: cid, name: file.getName(), mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()), driveId: file.getId(), text: textOf_(file) });
      if (res.ok) {
        file.setDescription('crm-sent');
        sent++;
      }
    });
  }
  return 'Drive: ' + made + ' folders made, ' + copied + ' CRM files copied, ' + sent + ' files sent to the CRM';
}

/* ---------------- helpers ---------------- */
function textOf_(file) {
  var type = file.getMimeType();
  try {
    if (type === MimeType.GOOGLE_DOCS) return DocumentApp.openById(file.getId()).getBody().getText();
    if (!/pdf|image|word|officedocument/.test(type)) return '';
    var tmp = Drive.Files.create({ name: 'tmp-read-' + file.getName(), mimeType: MimeType.GOOGLE_DOCS }, file.getBlob(), { ocrLanguage: 'en' });
    var text = DocumentApp.openById(tmp.id).getBody().getText();
    Drive.Files.remove(tmp.id);
    return text.slice(0, 20000);
  } catch (e) {
    return '';
  }
}
function folder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}
function index_(H) {
  var ci = {};
  H.forEach(function (h, i) {
    ci[String(h).trim()] = i;
  });
  return ci;
}
function unique_(a) {
  return a.filter(function (x, i) { return a.indexOf(x) === i; });
}
function cell_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd'); // the same zone the dates were written in
  return String(v === null || v === undefined ? '' : v).trim();
}
function fetch_(method, path, body) {
  var p = PropertiesService.getScriptProperties();
  var opt = { method: method, muteHttpExceptions: true, headers: { 'x-sheet-secret': p.getProperty('SECRET'), 'x-sheet-url': SpreadsheetApp.getActive().getUrl() } };
  if (body) {
    opt.contentType = 'application/json';
    opt.payload = JSON.stringify(body);
  }
  return UrlFetchApp.fetch(p.getProperty('CRM_URL') + '/api/public/sheet-sync' + path, opt);
}
function api_(method, path, body) {
  var r = fetch_(method, path, body);
  var code = r.getResponseCode();
  var json = {};
  try {
    json = JSON.parse(r.getContentText());
  } catch (e) {}
  if (code >= 400) throw new Error((json.error || 'CRM error ' + code) + ' (' + path.split('?')[0] + ')');
  return json;
}
