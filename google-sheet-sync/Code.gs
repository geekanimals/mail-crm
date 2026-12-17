/**
 * Geek CRM <-> Google Sheet sync
 * Paste this into the sheet: Extensions > Apps Script > Code.gs (replace everything), save,
 * then reload the sheet and use the menu "Geek CRM > Set up".
 *
 * - One tab "CRM": one row per person (a company with nobody in it gets its own row).
 * - Edit any cell (Status, Remarks, Stage, Owner, GST ...) and the CRM is updated within 5 minutes.
 * - Changes made in the CRM (new leads, replies, stage changes ...) come back into the sheet every 5 minutes.
 * - The latest edit wins.
 * - The sheet and every account folder are shared (Editor) with the emails given in Set up, so the team can edit
 *   rows and drop files into the folders. New account folders get the same access on their own.
 * - Stage "Account" / "Old client": a Drive folder is made for the company (link in "Drive Folder").
 *   Its CRM files (estimates, invoices, POs, GST, agreement) are copied in, and any file the team puts in the folder
 *   is read and sent to the CRM (estimates become bills, invoices / POs / GST go on the account's deal).
 */

var TAB = 'CRM';
var HEADERS = ['Sr. No', 'Lead Date', 'Buying Signal', 'Name', 'Email', 'Mobile', 'Designation', 'Linkedin', 'Company', 'Industry', 'Location', 'Website', 'Email/Linkedin Sent Date', 'Status', 'Remarks', 'Stage', 'Owner', 'GST', 'Drive Folder', 'Last Updated', 'CRM ID', 'Company ID'];
var STAGES = ['Cold', 'Hot', 'Opportunity', 'Account', 'Old client', 'Later', 'Not interested'];
var ACCOUNT = ['Account', 'Old client'];
var PARENT_FOLDER = 'Geek CRM - Accounts';
var NOT_SENT = ['Sr. No', 'Last Updated', 'CRM ID', 'Company ID', 'Drive Folder'];
var TIME_LIMIT_MS = 4.5 * 60 * 1000;

/* ---------------- menu + setup ---------------- */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Geek CRM')
    .addItem('Sync now', 'syncNow')
    .addItem('Set up', 'setup')
    .addItem('Team emails (edit access)', 'setTeam')
    .addItem('Sync status', 'showStatus')
    .addItem('Fix Stage dropdown', 'fixDropdown')
    .addToUi();
}

function setup() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var url = ui.prompt('Geek CRM address', 'For example https://crm.geekcreativeagency.com', ui.ButtonSet.OK_CANCEL);
  if (url.getSelectedButton() !== ui.Button.OK) return;
  var secret = ui.prompt('Sheet sync secret', 'The SHEET_SYNC_SECRET value from the CRM server .env file', ui.ButtonSet.OK_CANCEL);
  if (secret.getSelectedButton() !== ui.Button.OK) return;
  var team = ui.prompt('Team emails (edit access)', 'Emails that can edit the sheet and add files to the account folders, separated by commas', ui.ButtonSet.OK_CANCEL);
  if (team.getSelectedButton() !== ui.Button.OK) return;
  props.setProperty('CRM_URL', url.getResponseText().trim().replace(/\/+$/, ''));
  props.setProperty('SECRET', secret.getResponseText().trim());
  props.setProperty('TEAM', emails_(team.getResponseText()).join(','));
  props.deleteProperty('SHARED');
  props.deleteProperty('LAST_PULL');
  props.setProperty('LAST_PUSH', new Date().toISOString());

  var sh = sheet_();
  sh.getRange(1, 1, 1, HEADERS.length).setValues([HEADERS]).setFontWeight('bold').setBackground('#fff200');
  sh.setFrozenRows(1);
  stageDropdown_(sh);
  sh.hideColumns(col_('CRM ID'), 2);

  ScriptApp.getProjectTriggers().forEach(function (t) {
    ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('onEditStamp').forSpreadsheet(SpreadsheetApp.getActive()).onEdit().create();
  ui.alert('Set up done. The first sync brings every lead, opportunity and account from the CRM (takes about a minute). Starting it now.');
  sync();
}

function setTeam() {
  var ui = SpreadsheetApp.getUi();
  var props = PropertiesService.getScriptProperties();
  var r = ui.prompt('Team emails (edit access)', 'Now: ' + (props.getProperty('TEAM') || 'none') + '\nType the full list, separated by commas', ui.ButtonSet.OK_CANCEL);
  if (r.getSelectedButton() !== ui.Button.OK) return;
  props.setProperty('TEAM', emails_(r.getResponseText()).join(','));
  props.deleteProperty('SHARED');
  ui.alert(share_() || 'Saved');
}

/** the sheet and the "Geek CRM - Accounts" folder (every account folder sits inside it, so it gets the same access) */
function share_() {
  var props = PropertiesService.getScriptProperties();
  var team = emails_(props.getProperty('TEAM') || '');
  if (!team.length || props.getProperty('SHARED') === team.join(',')) return '';
  var ss = SpreadsheetApp.getActive();
  var parent = folder_(DriveApp.getRootFolder(), PARENT_FOLDER);
  var have = {};
  ss.getEditors().forEach(function (u) {
    have[u.getEmail().toLowerCase()] = true;
  });
  var add = team.filter(function (e) {
    return !have[e];
  });
  if (add.length) ss.addEditors(add);
  var haveF = {};
  parent.getEditors().forEach(function (u) {
    haveF[u.getEmail().toLowerCase()] = true;
  });
  var addF = team.filter(function (e) {
    return !haveF[e];
  });
  if (addF.length) parent.addEditors(addF);
  props.setProperty('SHARED', team.join(','));
  return 'Edit access given to: ' + team.join(', ');
}
function emails_(text) {
  return String(text || '')
    .split(/[\s,;]+/)
    .map(function (e) {
      return e.trim().toLowerCase();
    })
    .filter(function (e) {
      return /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e);
    });
}

function showStatus() {
  var p = PropertiesService.getScriptProperties();
  SpreadsheetApp.getUi().alert('Last sync: ' + (p.getProperty('LAST_RUN') || 'never') + '\n' + (p.getProperty('LAST_RESULT') || ''));
}

function fixDropdown() {
  stageDropdown_(sheet_());
  SpreadsheetApp.getUi().alert('Every row now has the Stage dropdown: ' + STAGES.join(', '));
}

function syncNow() {
  sync();
  showStatus();
}

/* ---------------- an edit stamps the row (so it is sent to the CRM) ---------------- */
function onEditStamp(e) {
  var r = e.range;
  var sh = r.getSheet();
  if (sh.getName() !== TAB || r.getRow() < 2) return;
  var stampCol = col_('Last Updated');
  if (r.getColumn() >= stampCol) return; // the stamp itself and the hidden id columns
  var n = r.getNumRows();
  var now = new Date();
  var vals = [];
  for (var i = 0; i < n; i++) vals.push([now]);
  sh.getRange(r.getRow(), stampCol, n, 1).setValues(vals);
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
    var sh = sheet_();
    var startIso = new Date().toISOString();
    log.push(push_(sh, props));
    props.setProperty('LAST_PUSH', startIso);
    log.push(pull_(sh, props));
    var shared = share_();
    if (shared) log.push(shared);
    log.push(drive_(sh, started));
    props.setProperty('LAST_RESULT', log.join('\n'));
  } catch (err) {
    props.setProperty('LAST_RESULT', 'Stopped: ' + err.message);
  } finally {
    props.setProperty('LAST_RUN', new Date().toString());
    lock.releaseLock();
  }
}

/** rows edited in the sheet since the last push go to the CRM */
function push_(sh, props) {
  var lastPush = new Date(props.getProperty('LAST_PUSH') || 0);
  var data = sh.getDataRange().getValues();
  var H = data[0];
  var ci = index_(H);
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    var stamp = row[ci['Last Updated']];
    var id = row[ci['CRM ID']];
    var edited = stamp instanceof Date ? stamp : stamp ? new Date(stamp) : null;
    var isNew = !id && (row[ci['Name']] || row[ci['Email']] || row[ci['Company']]);
    if (!(edited && edited > lastPush) && !isNew) continue;
    var values = {};
    HEADERS.forEach(function (h) {
      if (NOT_SENT.indexOf(h) < 0 && ci[h] !== undefined) values[h] = cell_(row[ci[h]]);
    });
    rows.push({ key: i + 1, id: id || '', values: values, editedAt: (edited || new Date()).toISOString() });
  }
  if (!rows.length) return 'Sent to CRM: nothing new';
  var changed = 0;
  var notes = 0;
  for (var s = 0; s < rows.length; s += 200) {
    var res = api_('post', '/rows', { rows: rows.slice(s, s + 200) });
    res.results.forEach(function (r) {
      var rowNo = r.key;
      if (r.id) sh.getRange(rowNo, ci['CRM ID'] + 1).setValue(r.id);
      var msg = r.skip || r.note || (r.older ? 'The CRM has a newer change for this row; the CRM value was kept' : '');
      sh.getRange(rowNo, ci['CRM ID'] + 1).setNote(msg || '');
      if (msg) {
        sh.getRange(rowNo, ci['Stage'] + 1).setNote(msg);
        notes++;
      }
      if (r.changed) changed++;
    });
  }
  return 'Sent to CRM: ' + rows.length + ' rows, ' + changed + ' changed' + (notes ? ', ' + notes + ' with a note (see the Stage cell)' : '');
}

/** what changed in the CRM comes into the sheet (the newer side wins) */
function pull_(sh, props) {
  var since = props.getProperty('LAST_PULL') || '1970-01-01T00:00:00.000Z';
  var data = sh.getDataRange().getValues();
  var ci = index_(data[0]);
  var byId = {};
  for (var i = 1; i < data.length; i++) if (data[i][ci['CRM ID']]) byId[data[i][ci['CRM ID']]] = i + 1;
  var page = 0;
  var now = null;
  var updated = 0;
  var added = [];
  var serialNext = data.length; // Sr. No for new rows
  do {
    var res = api_('get', '/rows?since=' + encodeURIComponent(since) + '&page=' + page);
    if (!now) now = res.now;
    res.rows.forEach(function (r) {
      var line = HEADERS.map(function (h) {
        if (h === 'CRM ID') return r.id;
        if (h === 'Last Updated') return new Date(r.updatedAt);
        if (h === 'Sr. No') return '';
        var v = r.values[h];
        return v === undefined ? '' : v;
      });
      var at = byId[r.id];
      if (at) {
        var local = data[at - 1][ci['Last Updated']];
        if (local instanceof Date && local > new Date(r.updatedAt)) return; // edited in the sheet after the CRM: the sheet wins (sent next time)
        line[0] = data[at - 1][ci['Sr. No']];
        sh.getRange(at, 1, 1, HEADERS.length).setValues([line]);
        updated++;
      } else {
        line[0] = serialNext++;
        added.push(line);
        byId[r.id] = -1;
      }
    });
    page++;
  } while (res.more);
  if (added.length) sh.getRange(sh.getLastRow() + 1, 1, added.length, HEADERS.length).setValues(added);
  stageDropdown_(sh); // every row (new ones too) gets the Stage dropdown
  if (now) props.setProperty('LAST_PULL', now);
  return 'From CRM: ' + updated + ' rows updated, ' + added.length + ' added';
}

/** accounts: a Drive folder each; CRM files copied in; files the team adds are read and sent to the CRM */
function drive_(sh, started) {
  var data = sh.getDataRange().getValues();
  var ci = index_(data[0]);
  var parent = folder_(DriveApp.getRootFolder(), PARENT_FOLDER);
  var done = {};
  var made = 0, copied = 0, sent = 0;
  for (var i = 1; i < data.length; i++) {
    if (Date.now() - started > TIME_LIMIT_MS) break;
    var row = data[i];
    var cid = row[ci['Company ID']];
    if (!cid || done[cid] || ACCOUNT.indexOf(row[ci['Stage']]) < 0) continue;
    done[cid] = true;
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
      f = folder_(parent, String(row[ci['Company']] || 'Company').replace(/[\\/]/g, '-'));
      link = f.getUrl();
      api_('post', '/drive', { id: cid, url: link });
      for (var j = 1; j < data.length; j++) if (data[j][ci['Company ID']] === cid) sh.getRange(j + 1, ci['Drive Folder'] + 1).setValue(link);
      made++;
    }
    // what is already in the folder
    var have = {};
    var mine = [];
    var it = f.getFiles();
    while (it.hasNext()) {
      var file = it.next();
      var d = file.getDescription() || '';
      if (d.indexOf('crm:') === 0) have[d.slice(4)] = true;
      else if (d !== 'crm-sent') mine.push(file);
    }
    // CRM files into the folder
    var list = api_('get', '/rows?company=' + cid);
    var files = [];
    (list.rows || []).forEach(function (r) {
      if (r.company === cid) files = r.files || [];
    });
    files.forEach(function (x) {
      if (have[x.id] || Date.now() - started > TIME_LIMIT_MS) return;
      var resp = fetch_('get', '/file/' + x.id);
      if (resp.getResponseCode() !== 200) return;
      var blob = resp.getBlob().setName(x.name);
      f.createFile(blob).setDescription('crm:' + x.id);
      copied++;
    });
    // the team's files into the CRM
    mine.forEach(function (file) {
      if (Date.now() - started > TIME_LIMIT_MS) return;
      if (file.getSize() > 10 * 1024 * 1024) {
        file.setDescription('crm-sent');
        return;
      }
      var blob = file.getBlob();
      var res = api_('post', '/upload', {
        company: cid,
        name: file.getName(),
        mime: blob.getContentType(),
        data: Utilities.base64Encode(blob.getBytes()),
        driveId: file.getId(),
        text: textOf_(file),
      });
      if (res.ok) {
        file.setDescription('crm-sent');
        sent++;
      }
    });
  }
  return 'Drive: ' + made + ' folders made, ' + copied + ' CRM files copied, ' + sent + ' files sent to the CRM';
}

/* ---------------- helpers ---------------- */
/** the Stage column: a dropdown with every stage, on every row (only these values can be picked) */
function stageDropdown_(sh) {
  var rows = Math.max(sh.getMaxRows(), sh.getLastRow() + 200) - 1;
  if (sh.getMaxRows() < rows + 1) sh.insertRowsAfter(sh.getMaxRows(), rows + 1 - sh.getMaxRows());
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(STAGES, true).setAllowInvalid(false).setHelpText('Pick a stage: ' + STAGES.join(', ')).build();
  sh.getRange(2, col_('Stage'), rows, 1).setDataValidation(rule);
}
function textOf_(file) {
  var type = file.getMimeType();
  try {
    if (type === MimeType.GOOGLE_DOCS) return DocumentApp.openById(file.getId()).getBody().getText();
    if (!/pdf|image|word|officedocument/.test(type)) return '';
    // Google reads the file (PDF / photo / Word) by making a temporary Google Doc of it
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
function sheet_() {
  var ss = SpreadsheetApp.getActive();
  return ss.getSheetByName(TAB) || ss.insertSheet(TAB, 0);
}
function col_(h) {
  return HEADERS.indexOf(h) + 1;
}
function index_(H) {
  var ci = {};
  H.forEach(function (h, i) {
    ci[String(h).trim()] = i;
  });
  return ci;
}
function cell_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, 'Asia/Kolkata', 'd MMM yyyy');
  return String(v === null || v === undefined ? '' : v).trim();
}
function fetch_(method, path, body) {
  var p = PropertiesService.getScriptProperties();
  var opt = { method: method, muteHttpExceptions: true, headers: { 'x-sheet-secret': p.getProperty('SECRET'), 'x-sheet-url': SpreadsheetApp.getActive().getUrl() } }; // the CRM links to this sheet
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
