/**
 * Geek CRM <-> Google Sheet sync ("Geek CRM Leads")
 * Paste this into the sheet once: Extensions > Apps Script > Code.gs (replace everything), save,
 * then reload the sheet and use the menu "Geek CRM > Set up".
 *
 * Tabs (made by Set up, columns decided by the CRM, in the columns of the old "CRM Lead Data" sheet):
 *   All Leads > website Lead > Opportunity > Accounts
 * - The Email (Email ID) of a row links it to its person in the CRM. Accounts: one row per campaign.
 * - Sr. No: 1, 2, 3 ... in date order; the second person of the same company is 5.1, 5.2 ...
 *   (type a new row with 5.1 and the person is added to row 5's company as a referral).
 * - When the CRM changes the tabs' shape, the old tabs are kept aside, hidden, as "old - <name>" and new ones are filled.
 * - Status is a dropdown. Future follow ups need FFU Date, FFU Subject and FFU Message (the email goes by itself on the day).
 * - Dates are real dates: edit them by hand and the CRM keeps your date.
 * - Edit any cell and the CRM is updated within 5 minutes; CRM changes come back every 5 minutes.
 *   Only the cells that really changed are written, on both sides: a cell someone typed in is never replaced before the CRM
 *   has taken it. If the CRM cannot take it, it stays as typed, with a note that says why.
 * - A new row is sent once nobody has typed in it since the last sync (5 to 10 minutes), so a half typed row is never taken.
 *   A row someone typed is never deleted by the sync: if the person is in the CRM already, a note says where.
 * - A whole row copied to make a new one is a new person (the hidden CRM ID is not shared).
 * - Keep the column names as they are: a tab with a renamed column waits (Sync status says which one).
 * - Links in Meeting Notes / Remarks are kept. Extra columns the team adds at the right are never touched.
 * - Rows are not moved around by the sync. "Geek CRM > Put rows in order" sorts them by Sr. No.
 * - Only people with an active login in the Geek CRM (Employees page) can open or edit this sheet and the account
 *   folders; nobody else can even view it. The list follows the CRM by itself.
 * - Accounts: a Drive folder each ("Drive Folder" column); CRM files are copied in, and files the team adds are read
 *   and sent to the CRM (estimates become bills, invoices / POs / GST go on the account's deal).
 */

var PARENT_FOLDER = 'Geek CRM - Accounts';
var AUTO = ['Last Updated', 'CRM ID', 'Order', 'Edited']; // filled by the sync, never sent to the CRM
var HIDDEN = ['Last Updated', 'CRM ID', 'Order', 'Edited'];
var TIME_LIMIT_MS = 5 * 60 * 1000;
var STORE = '_CRM sync (do not edit)'; // hidden tab: what each row looked like at the last sync
var MAX_CELLS = 400; // cells written per tab in one sync (the rest in the next one)
var LOG = 'Not saved'; // every change the CRM did not take, with the reason (lines are never deleted by the script)
var LOG_HEAD = ['When', 'Tab', 'Row', 'Column', 'Typed in the sheet', 'Why it was not saved', 'The CRM has', 'Status', 'Key'];
var RED = '#f4b6b6'; // a cell the CRM did not take
var LOGQ = []; // what goes in the Not saved tab at the end of this run
var FRESH = []; // new lines this run that only the sheet sees (sent to the CRM's System health)

/* ---------------- menu + setup ---------------- */
function onOpen() {
  SpreadsheetApp.getUi()
    .createMenu('Geek CRM')
    .addItem('Sync now', 'syncNow')
    .addItem('Put rows in order', 'sortRows')
    .addItem('Set up', 'setup')
    .addItem('Sync status', 'showStatus')
    .addItem('Not saved changes', 'showNotSaved')
    .addToUi();
  // changes that did not reach the CRM: said as soon as the sheet opens
  try {
    var n = openCount_(SpreadsheetApp.getActive());
    if (n) SpreadsheetApp.getUi().alert('Geek CRM', n + (n === 1 ? ' change was' : ' changes were') + ' not saved in the CRM.\n\nThose cells are red (point at a cell to see why). Fix the cell and it is saved by itself.\nThe list is in the "' + LOG + '" tab.', SpreadsheetApp.getUi().ButtonSet.OK);
  } catch (e) {}
}
function showNotSaved() {
  var ss = SpreadsheetApp.getActive();
  var sh = ss.getSheetByName(LOG);
  if (sh) ss.setActiveSheet(sh);
  else SpreadsheetApp.getUi().alert('Nothing has failed to save so far.');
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
  ['SHARED', 'SHARED_AT', 'NOTES', 'TEAM', 'RULES_AT', 'DRIVE_AT'].forEach(function (k) {
    props.deleteProperty(k);
  });
  if (!props.getProperty('LAST_PUSH')) props.setProperty('LAST_PUSH', new Date().toISOString());

  var cfg = api_('get', '/tabs');
  var ss = SpreadsheetApp.getActive();
  // the old single "CRM" tab is not used any more
  var old = ss.getSheetByName('CRM');
  if (old) old.setName('CRM (old - can delete)');
  newLayout_(ss, cfg);
  cfg.tabs.forEach(function (t, i) {
    var sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name, i);
    layout_(sh, t);
  });
  props.setProperty('TABS', JSON.stringify(cfg.tabs.map(function (t) { return t.name; })));

  ScriptApp.getProjectTriggers().forEach(function (tr) {
    ScriptApp.deleteTrigger(tr);
  });
  ScriptApp.newTrigger('sync').timeBased().everyMinutes(5).create();
  ScriptApp.newTrigger('onEditSync').forSpreadsheet(ss).onEdit().create(); // an edited row goes to the CRM at once
  ui.alert('Set up done. The first sync brings every lead, website lead, opportunity and account from the CRM (a few minutes for the big tabs). Starting it now.\n\nFrom now on an edited row is sent to the CRM within seconds, and a message at the bottom right says if it was saved. A cell the CRM does not take turns red and keeps what was typed.');
  sync();
}

/** header row, frozen row, hidden columns, dropdowns and date format of one tab */
function layout_(sh, t) {
  var H = t.headers.concat(['Edited']);
  var L = H.map(label_);
  var cur = sh.getLastColumn() ? sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0] : [];
  if (cur.slice(0, L.length).map(function (x) { return String(x).trim(); }).join('|') !== L.join('|')) {
    if (sh.getMaxColumns() < H.length) sh.insertColumnsAfter(sh.getMaxColumns(), H.length - sh.getMaxColumns());
    sh.getRange(1, 1, 1, H.length).setValues([L]).setFontWeight('bold').setWrap(true); // (colours are the team's own: never set)
  }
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
  (t.numbers || []).forEach(function (col) {
    var c = H.indexOf(col) + 1;
    if (c) sh.getRange(2, c, rows, 1).setNumberFormat('[>=10000000]##\\,##\\,##\\,##0.##;[>=100000]##\\,##\\,##0.##;##,##0.##');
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

/** menu: sort every tab by its Sr. No (whole rows, with their links and extra columns) */
function sortRows() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) return SpreadsheetApp.getUi().alert('A sync is running. Try again in a minute.');
  try {
    var tabs = JSON.parse(PropertiesService.getScriptProperties().getProperty('TABS') || '[]');
    tabs.forEach(function (name) {
      var sh = SpreadsheetApp.getActive().getSheetByName(name);
      if (!sh || sh.getLastRow() < 3) return;
      var c = index_(sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0])['Order'];
      if (c !== undefined) sh.getRange(2, 1, sh.getLastRow() - 1, sh.getLastColumn()).sort({ column: c + 1, ascending: true });
    });
  } finally {
    lock.releaseLock();
  }
}

/** not used any more: kept so an old trigger of the first version does not fail */
function onEditStamp() {}

/* ---------------- the sync ----------------
 * The hidden store tab keeps, for every row, the value each cell had when the sheet and the CRM last agreed ("base").
 *   cell differs from base  -> a person changed it: it goes to the CRM
 *   CRM differs from base   -> the CRM changed it: it goes in the cell
 * So an edit is found by itself, whoever made it and however (typing, paste, phone), and it can not be lost.
 */
function sync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  var started = Date.now();
  var props = PropertiesService.getScriptProperties();
  var log = [];
  var ss = SpreadsheetApp.getActive();
  var store = null;
  LOGQ = [];
  FRESH = [];
  try {
    if (!props.getProperty('CRM_URL') || !props.getProperty('SECRET')) throw new Error('Not set up: use Geek CRM > Set up');
    var cfg = api_('get', '/tabs');
    try {
      CacheService.getScriptCache().put('CFG', JSON.stringify(cfg), 21600);
    } catch (e) {}
    var laid = newLayout_(ss, cfg);
    if (laid) log.push(laid);
    plainRows_(ss, cfg);
    editTrigger_(ss);
    props.setProperty('TABS', JSON.stringify(cfg.tabs.map(function (t) { return t.name; })));
    var startIso = new Date().toISOString();
    store = storeRead_(ss);
    var rulesDue = Date.now() - Number(props.getProperty('RULES_AT') || 0) > 60 * 60 * 1000;
    var sent = {};
    var made = {};
    cfg.tabs.forEach(function (t) {
      var sh = ss.getSheetByName(t.name);
      if (!sh) {
        sh = ss.insertSheet(t.name);
        layout_(sh, t);
        made[t.name] = true;
      } else if (rulesDue) rules_(sh, t);
      sent[t.name] = { cells: {}, held: {}, tried: {}, made: {} };
      log.push(t.name + ': ' + push_(sh, t, props, store, sent[t.name]));
    });
    props.setProperty('LAST_PUSH', startIso);
    cfg.tabs.forEach(function (t) {
      var sh = ss.getSheetByName(t.name);
      var before = sh.getLastRow();
      log.push(t.name + ': ' + pull_(sh, t, store, sent[t.name]));
      if (sh.getLastRow() > before) rules_(sh, t); // new rows get the Status dropdown and the date check too
    });
    storeWrite_(ss, store);
    store = null;
    var open = logFlush_(ss);
    if (open) log.push(open + ' changes not saved in the CRM (red cells, list in the "' + LOG + '" tab)');
    if (rulesDue) props.setProperty('RULES_AT', String(Date.now()));
    var shared = share_();
    if (shared) log.push(shared);
    // the Drive folders are slow to read: every 30 minutes is enough (Google limits a script's time per day)
    if (Date.now() - Number(props.getProperty('DRIVE_AT') || 0) > 29 * 60 * 1000) {
      log.push(drive_(ss.getSheetByName('Accounts'), started));
      props.setProperty('DRIVE_AT', String(Date.now()));
    }
    props.setProperty('LAST_RESULT', log.join('\n'));
    try {
      api_('post', '/health', { notSaved: open, result: log.join('\n').slice(0, 1900), issues: FRESH.slice(0, 50) });
    } catch (e) {}
  } catch (err) {
    props.setProperty('LAST_RESULT', 'Stopped: ' + err.message);
    if (store) storeWrite_(ss, store); // what was done so far is remembered
    try {
      logFlush_(ss);
    } catch (e) {}
    try {
      api_('post', '/health', { notSaved: openCount_(ss), result: 'Stopped: ' + err.message });
    } catch (e) {}
  } finally {
    props.setProperty('LAST_RUN', new Date().toString());
    lock.releaseLock();
  }
}

/** the store: { "<tab>|<CRM ID>": { b: {column: value}, n: note } } */
function storeRead_(ss) {
  var sh = ss.getSheetByName(STORE);
  var out = { rows: {}, text: {}, was: 0 };
  if (!sh || !sh.getLastRow()) return out;
  sh.getRange(1, 1, sh.getLastRow(), 2).getValues().forEach(function (r) {
    if (!r[0]) return;
    try {
      out.rows[r[0]] = JSON.parse(r[1]);
      out.was++;
    } catch (e) {}
  });
  out.before = JSON.stringify(out.rows);
  return out;
}
function storeWrite_(ss, store) {
  if (JSON.stringify(store.rows) === store.before) return;
  var sh = ss.getSheetByName(STORE);
  if (!sh) {
    sh = ss.insertSheet(STORE, ss.getSheets().length);
    sh.hideSheet();
  }
  var rows = Object.keys(store.rows).map(function (k) { return [k, JSON.stringify(store.rows[k])]; });
  var last = sh.getLastRow();
  if (rows.length) {
    if (sh.getMaxRows() < rows.length) sh.insertRowsAfter(sh.getMaxRows(), rows.length - sh.getMaxRows());
    sh.getRange(1, 1, rows.length, 2).setNumberFormat('@').setValues(rows);
  }
  if (last > rows.length) sh.getRange(rows.length + 1, 1, last - rows.length, 2).clearContent();
}

/** the tab as it is now: every row with each cell as plain text (a date as 2026-12-17, a link as "text https://…") */
function readTab_(sh, t) {
  var data = sh.getDataRange().getValues();
  var ci = index_(data[0] || []);
  var links = {};
  (t.links || []).forEach(function (h) {
    if (ci[h] !== undefined && data.length > 1) links[h] = sh.getRange(2, ci[h] + 1, data.length - 1, 1).getRichTextValues();
  });
  var formulas = data.length > 1 ? sh.getRange(2, 1, data.length - 1, data[0].length).getFormulas() : [];
  var rows = [];
  for (var i = 1; i < data.length; i++) {
    var cells = {};
    var made = {}; // cells filled by a formula
    var lost = {}; // a formula that shows nothing or an error now: not something a person typed
    var filled = false;
    t.headers.forEach(function (h) {
      if (AUTO.indexOf(h) >= 0 || ci[h] === undefined) return;
      cells[h] = withLinks_(canon_(cell_(data[i][ci[h]])), links[h] && links[h][i - 1][0]);
      if (formulas[i - 1][ci[h]]) made[h] = true;
      if (made[h] && (cells[h] === '' || /^#[A-Z\/0]+[!?A]$|^Loading\.\.\.$/.test(cells[h]))) lost[h] = true;
      if (!isNo_(t, h) && cells[h] !== '') filled = true;
    });
    rows.push({ row: i + 1, id: String(data[i][ci['CRM ID']] || ''), cells: cells, made: made, lost: lost, filled: filled, raw: data[i] });
  }
  return { ci: ci, rows: rows };
}
function canon_(v) {
  return String(v === null || v === undefined ? '' : v).replace(/\r\n?/g, '\n').trim();
}
function withLinks_(text, rich) {
  if (!rich) return text;
  var urls = [];
  rich.getRuns().forEach(function (run) {
    var u = run.getLinkUrl();
    if (u && text.indexOf(u) < 0 && text.indexOf(u.replace(/\/$/, '')) < 0 && urls.indexOf(u) < 0) urls.push(u);
  });
  return urls.length ? canon_(text + ' ' + urls.join(' ')) : text;
}
/** the columns a person may change (not the number, not the read-only ones) */
function columns_(t) {
  return t.headers.filter(function (h) {
    return AUTO.indexOf(h) < 0 && !isNo_(t, h) && (t.readOnly || []).indexOf(h) < 0;
  });
}

/** a column the sync needs was renamed or deleted */
function missing_(t, ci) {
  var gone = t.headers.filter(function (h) { return ci[h] === undefined; });
  return gone.length ? 'STOPPED, column name missing in row 1: ' + gone.join(', ') + ' (type the name back)' : '';
}
function look_(cells) {
  return JSON.stringify(Object.keys(cells).sort().map(function (h) { return h === 'Sr. No' ? '' : cells[h]; }));
}
/** the same CRM ID in two rows: a copied row. The one that still looks like the CRM keeps it, the other one is a new row */
function ownIds_(sh, t, tab, store) {
  var by = {};
  tab.rows.forEach(function (r) { if (r.id) (by[r.id] = by[r.id] || []).push(r); });
  Object.keys(by).forEach(function (id) {
    if (by[id].length < 2) return;
    var b = (store.rows[t.name + '|' + id] || { b: {} }).b;
    var same = function (r) { return Object.keys(r.cells).filter(function (h) { return h !== 'Sr. No' && r.cells[h] === (b[h] || ''); }).length; };
    var best = by[id].reduce(function (x, y) { return same(y) > same(x) ? y : x; });
    by[id].forEach(function (r) {
      if (r === best) return;
      sh.getRange(r.row, tab.ci['CRM ID'] + 1).setValue('');
      r.id = '';
    });
  });
}

/** cells changed in the tab since the last sync (and new rows) go to the CRM */
function push_(sh, t, props, store, sent, opts) {
  opts = opts || {};
  sent.res = sent.res || {};
  var tab = readTab_(sh, t);
  var ci = tab.ci;
  var gap = missing_(t, ci);
  if (gap) return gap;
  var cols = columns_(t);
  var kc = keyCol_(t, ci);
  ownIds_(sh, t, tab, store);
  var last = store.rows['new|' + t.name] || { wait: {}, done: {} }; // new rows of the last sync: seen once, or answered
  var next = { wait: {}, done: {} };
  var bySr = {};
  tab.rows.forEach(function (r) { if (r.id) bySr[r.cells['Sr. No']] = r.id; });
  var rows = [];
  tab.rows.forEach(function (r) {
    var values = {};
    if (opts.only && !opts.only[r.row]) return;
    if (r.id) {
      sent.cells[r.id] = r.cells;
      var known = store.rows[t.name + '|' + r.id];
      // first time with this script: a row still marked as edited by the old one is sent whole
      var ed = !known && ci['Edited'] !== undefined ? r.raw[ci['Edited']] : '';
      cols.forEach(function (h) {
        if (r.cells[h] === undefined) return;
        if (r.lost[h]) return;
        if (r.made[h] && known && (known.b[h] || '').indexOf(r.cells[h] + ' http') === 0) return; // the same words, only the link was not given this time
        if (known ? r.cells[h] !== (known.b[h] || '') : ed) values[h] = r.cells[h];
      });
      (t.groups || []).forEach(function (g) {
        if (g.some(function (h) { return values[h] !== undefined; })) g.forEach(function (h) { if (r.cells[h] !== undefined) values[h] = r.cells[h]; });
      });
      if (!Object.keys(values).length) return;
      sent.tried[r.id] = values;
      rows.push({ key: r.row, id: r.id, cells: true, values: values, editedAt: new Date().toISOString() });
    } else if (r.filled && !opts.only) {
      var sr = r.cells['Sr. No'] || '';
      r.look = look_(r.cells);
      if (last.done[r.look]) {
        next.done[r.look] = last.done[r.look]; // answered already (the note is on it): again only when the row is changed
        return;
      }
      var mail = t.many ? '' : (r.cells[t.key] || '').toLowerCase();
      var twin = mail && tab.rows.filter(function (o) { return o.id && (o.cells[t.key] || '').toLowerCase() === mail; })[0];
      if (twin) {
        sh.getRange(r.row, kc + 1).setNote('Not saved: this email is already in row ' + twin.row + '. Edit that row, or change the email here.');
        return;
      }
      if (!last.wait[r.look]) {
        next.wait[r.look] = 1; // maybe still being typed: sent in the next sync if it looks the same
        return;
      }
      rows.push({ key: r.row, id: '', look: r.look, parentId: /^\d+\.\d+$/.test(sr) ? bySr[sr.split('.')[0]] || '' : '', values: r.cells, editedAt: new Date().toISOString() });
    }
  });
  var waits = Object.keys(next.wait).length;
  var keep = function () {
    if (Object.keys(next.wait).length || Object.keys(next.done).length) store.rows['new|' + t.name] = next;
    else delete store.rows['new|' + t.name];
  };
  if (!rows.length) {
    keep();
    return waits ? waits + ' new rows wait for the next sync' : 'nothing new';
  }
  // changed in the sheet AND in the CRM since the last sync: the sheet's value is kept, the CRM's one is written down
  if (rows.some(function (r) { return r.id; })) {
    var now = {};
    try {
      api_('get', '/rows?tab=' + encodeURIComponent(t.name)).rows.forEach(function (x) { now[x.id] = x.values; });
    } catch (e) {}
    rows.forEach(function (r) {
      var known = r.id && store.rows[t.name + '|' + r.id];
      if (!known || !now[r.id]) return;
      Object.keys(r.values).forEach(function (h) {
        var crm = canon_(now[r.id][h]);
        var b = known.b[h] || '';
        if (crm !== b && crm !== r.values[h] && loose_(crm) !== loose_(b) && !(known.w && known.w[h] === crm)) LOGQ.push({ op: 'info', key: t.name + '|' + r.id + '|' + h, tab: t.name, row: rowLabel_(t, tab.rows.filter(function (o) { return o.id === r.id; })[0] || { cells: r.values }), col: label_(h), typed: r.values[h], why: 'Changed in the sheet and in the CRM at the same time. The sheet\'s value was kept; the CRM had the value on the right.', crm: crm });
      });
    });
  }
  var changed = 0, noted = 0;
  for (var s = 0; s < rows.length; s += 100) {
    var part = rows.slice(s, s + 100);
    var res = api_('post', '/rows', { tab: t.name, rows: part.map(dots_) });
    res.results.forEach(function (x, k) {
      var r = part[k];
      var msg = x.skip || x.note || '';
      if (msg) noted++;
      if (x.changed) changed++;
      sent.res[r.key] = { msg: msg, id: x.id || r.id, changed: !!x.changed };
      if (r.id) {
        // stays in the sheet as typed (only the cells the reason is about, when the CRM says which), and is tried again
        if (msg) sent.held[r.id] = { cols: x.bad && x.bad.length ? x.bad : Object.keys(r.values), msg: msg };
        if (x.id && x.id !== r.id && !tab.rows.some(function (o) { return o.id === x.id; })) {
          // the CRM keeps this row under another id now (e.g. an estimate number typed on a campaign row)
          sh.getRange(r.key, ci['CRM ID'] + 1).setValue(x.id);
          if (store.rows[t.name + '|' + r.id]) store.rows[t.name + '|' + x.id] = store.rows[t.name + '|' + r.id];
          delete store.rows[t.name + '|' + r.id];
          ['cells', 'held', 'tried'].forEach(function (k) { if (sent[k][r.id]) sent[k][x.id] = sent[k][r.id]; });
        }
      } else if (x.id && tab.rows.some(function (o) { return o.id === x.id; })) {
        next.done[r.look] = 1;
        sh.getRange(r.key, kc + 1).setNote('This person is already in this tab; what you typed was saved there. You can delete this row.');
      } else if (x.id) {
        tab.rows.push({ id: x.id, row: r.key, cells: r.values });
        sent.made[x.id] = { made: x.made !== false, look: r.look };
        sh.getRange(r.key, ci['CRM ID'] + 1).setValue(x.id);
        var kcell = sh.getRange(r.key, kc + 1);
        kcell.clearNote();
        if (isRed_(kcell)) kcell.setBackground(null);
        LOGQ.push({ op: 'saved', key: t.name + '|row:' + r.key });
        sent.cells[x.id] = r.values;
        if (msg) sent.held[x.id] = { cols: cols, msg: msg };
      } else if (msg) {
        next.done[r.look] = 1;
        sh.getRange(r.key, kc + 1).setNote('Not saved in the CRM: ' + msg + '\n(This row keeps what you typed. Fix it and it is sent again.)').setBackground(RED);
        LOGQ.push({ op: 'open', key: t.name + '|row:' + r.key, tab: t.name, row: 'New row ' + r.key, col: label_(t.key || 'Email'), typed: r.values[t.key] || '', why: msg, crm: '' });
      } // a new row the CRM could not take: it stays, with the reason
    });
  }
  keep();
  return 'sent ' + rows.length + ' rows, ' + changed + ' changed' + (noted ? ', ' + noted + ' with a note (see the cells with a corner mark)' : '');
}

/** what the CRM changed goes in the tab, cell by cell; a cell a person changed in the meantime is left alone */
function pull_(sh, t, store, sent) {
  var res = api_('get', '/rows?tab=' + encodeURIComponent(t.name));
  var tab = readTab_(sh, t);
  var ci = tab.ci;
  var gap = missing_(t, ci);
  if (gap) return gap;
  var cols = t.headers.filter(function (h) { return AUTO.indexOf(h) < 0 && !isNo_(t, h) && ci[h] !== undefined; });
  var here = {};
  tab.rows.forEach(function (r) {
    if (r.id && !here[r.id]) here[r.id] = r; // (a copy made this minute is looked at in the next sync)
  });
  var crm = {};
  var wrote = {}; // cells written now, read once more at the end
  var written = 0, waiting = 0, shown = 0;

  res.rows.forEach(function (x) {
    crm[x.id] = x;
    var r = here[x.id];
    if (!r) return;
    var key = t.name + '|' + x.id;
    var known = store.rows[key] || { b: {} };
    var was = sent.cells[x.id] || {};
    var held = sent.held[x.id];
    var tried = sent.tried[x.id];
    var first = !store.rows[key];
    var red = {}; // cells the CRM did not take: they keep what was typed, marked, with the reason
    var base = {};
    var shape = {};
    var still = null; // the row is the same one, with the same cells, as a moment ago (checked once, just before writing)
    cols.forEach(function (h) {
      var want = canon_(x.values[h]);
      var now = r.cells[h];
      var old = known.b[h] !== undefined ? known.b[h] : null;
      if (was[h] !== undefined && now !== was[h]) base[h] = was[h]; // typed while this sync was running: sent next time
      else if (held && held.cols.indexOf(h) >= 0 && now !== want) {
        base[h] = old !== null ? old : want; // not taken by the CRM: stays as typed (and is tried again in each sync)
        red[h] = held.msg;
      } else if (tried && tried[h] !== undefined && tried[h] === now && now !== want && loose_(now) !== loose_(want) && !(known.w && known.w[h] === want)) {
        base[h] = old !== null ? old : want; // the CRM kept its own value without saying why: what was typed stays
        red[h] = 'The CRM kept "' + want.slice(0, 200) + '" and did not take what was typed here.';
      }
      else if (now === want) base[h] = want;
      else if (known.w && known.w[h] === want && now === old) (base[h] = now), (shape[h] = want); // Google shows it its own way
      else if (first && now !== '' && want === '' && !(tried && tried[h] !== undefined) && (t.readOnly || []).indexOf(h) < 0) base[h] = ''; // typed before this script came: sent next time
      else if (written >= MAX_CELLS) {
        base[h] = now;
        waiting++;
      } else {
        if (!still) still = sh.getRange(r.row, 1, 1, r.raw.length).getValues()[0];
        if (String(still[ci['CRM ID']] || '') !== x.id || canon_(cell_(still[ci[h]])) !== canon_(cell_(r.raw[ci[h]]))) base[h] = old !== null ? old : now; // moved or typed this second
        else {
          put_(sh, t, r.row, ci[h] + 1, h, x.values[h]);
          base[h] = want;
          (wrote[x.id] = wrote[x.id] || []).push(h);
          written++;
        }
      }
      if (base[h] === '') delete base[h];
    });
    var entry = { b: base };
    if (Object.keys(shape).length) entry.w = shape;
    if (held && !Object.keys(red).length && held.cols.some(function (h) { return ci[h] === undefined; })) red[keyName_(t, ci)] = held.msg; // (about a cell not in this tab)
    if (known.red) entry.red = known.red;
    if (known.c) entry.c = known.c;
    marks_(sh, t, ci, r, entry, red, x.values);
    if (entry.red) shown++;
    store.rows[key] = entry;
  });

  // rows that left this tab (moved to the next one, or deleted in the CRM); one with an edit not sent yet waits for the next sync
  var gone = [];
  var elsewhere = 0;
  Object.keys(here).forEach(function (id) {
    if (crm[id]) return;
    var was = sent.cells[id];
    if (was && cols.some(function (h) { return here[id].cells[h] !== was[h]; })) return;
    if (sent.made[id] && !sent.made[id].made) {
      // typed here, but the person was in the CRM already and belongs to another tab: the row stays, with the reason
      var row = here[id].row;
      sh.getRange(row, ci['CRM ID'] + 1).setValue('');
      sh.getRange(row, keyCol_(t, ci) + 1).setNote('This person is already in the CRM and shows in another tab; what you typed was saved there. You can delete this row.');
      var news = store.rows['new|' + t.name] || { wait: {}, done: {} };
      news.done[sent.made[id].look] = 1;
      store.rows['new|' + t.name] = news;
      delete store.rows[t.name + '|' + id];
      delete here[id];
      elsewhere++;
      return;
    }
    var known = store.rows[t.name + '|' + id] || { b: {} };
    if (sent.held[id] || known.red) {
      // what was typed in this row did not reach the CRM and the row is not in this tab of the CRM any more: never deleted,
      // it stays as typed, red, with the reason (the team copies it where it belongs, then deletes the row)
      var why = (sent.held[id] && sent.held[id].msg) || Object.keys(known.red || {}).map(function (h) { return known.red[h]; })[0] || '';
      var msg = 'This row is not in the ' + t.name + ' tab of the CRM any more' + (why ? ' (' + why + ')' : '') + '. What you typed is kept here: put it where it belongs, then delete this row.';
      var red = {};
      red[keyName_(t, ci)] = msg;
      marks_(sh, t, ci, here[id], known, red, null);
      store.rows[t.name + '|' + id] = known;
      return;
    }
    gone.push(here[id]);
    delete store.rows[t.name + '|' + id];
    delete here[id];
  });
  Object.keys(store.rows).forEach(function (k) {
    if (k.indexOf(t.name + '|') !== 0 || crm[k.slice(t.name.length + 1)] || here[k.slice(t.name.length + 1)]) return;
    // a row the team deleted while it was red: its lines in the Not saved tab are closed
    Object.keys(store.rows[k].red || {}).forEach(function (h) { LOGQ.push({ op: 'closed', key: k + '|' + h }); });
    delete store.rows[k];
  });
  gone.forEach(function (r) {
    // the team's own columns at the right of a row that leaves: copied to the Not saved tab first
    var extra = [];
    var H = sh.getRange(1, 1, 1, r.raw.length).getValues()[0];
    r.raw.forEach(function (v, c) {
      var name = String(H[c] || '').trim();
      if (c >= t.headers.length + 1 && cell_(v) !== '') extra.push((name || 'Column ' + (c + 1)) + ': ' + cell_(v));
    });
    if (extra.length) LOGQ.push({ op: 'copy', key: t.name + '|' + r.id + '|row', tab: t.name, row: rowLabel_(t, r), col: 'Whole row', typed: extra.join('\n'), why: 'This row left the ' + t.name + ' tab (it moved in the CRM). The extra columns your team filled are copied here.', crm: '' });
  });
  gone.sort(function (a, b) { return b.row - a.row; });
  gone.forEach(function (r) {
    if (String(sh.getRange(r.row, ci['CRM ID'] + 1).getValue() || '') === r.id) sh.deleteRow(r.row); // (someone may have moved the rows this second)
  });

  // rows new in this tab: after the row that comes before them in the CRM's order
  var ids = sh.getLastRow() > 1 ? sh.getRange(2, ci['CRM ID'] + 1, sh.getLastRow() - 1, 1).getValues().map(function (v) { return String(v[0] || ''); }) : [];
  var added = 0;
  var k = 0;
  while (k < res.rows.length) {
    if (here[res.rows[k].id]) {
      k++;
      continue;
    }
    var block = [];
    var prev = k ? res.rows[k - 1].id : '';
    while (k < res.rows.length && !here[res.rows[k].id]) block.push(res.rows[k++]);
    var at = (prev ? ids.indexOf(prev) + 1 : 0) + 1; // the sheet row they go after
    sh.insertRowsAfter(at, block.length);
    addRows_(sh, t, ci, at + 1, block, store);
    var add = block.map(function (x) { return x.id; });
    ids = ids.slice(0, at - 1).concat(add, ids.slice(at - 1));
    add.forEach(function (id) {
      here[id] = true;
      wrote[id] = cols;
    });
    added += block.length;
  }

  // Google may keep a value its own way ("10%" as 0.1): what the cell says now is what a later edit is compared with
  if (written || added) {
    SpreadsheetApp.flush();
    readTab_(sh, t).rows.forEach(function (r) {
      var entry = store.rows[t.name + '|' + r.id];
      if (!wrote[r.id] || !entry) return;
      wrote[r.id].forEach(function (h) {
        var want = canon_(crm[r.id].values[h]);
        if (r.cells[h] === want) return;
        entry.b[h] = r.cells[h];
        (entry.w = entry.w || {})[h] = want;
      });
    });
  }

  // the columns the sync fills itself: number, order, last updated
  autoColumns_(sh, ci, crm, t);
  return res.rows.length + ' rows from the CRM, ' + written + ' cells updated' + (waiting ? ', ' + waiting + ' more in the next sync' : '') + (added ? ', ' + added + ' rows added' : '') + (gone.length ? ', ' + gone.length + ' rows left the tab' : '') + (elsewhere ? ', ' + elsewhere + ' rows are in another tab' : '') + (shown ? ', ' + shown + ' notes' : '');
}

/** the same thing written another way (capitals, spaces, ₹ and commas) */
function loose_(s) {
  return String(s).toLowerCase().replace(/[\s,₹]/g, '');
}
/** written as plain text, so that Google does not turn a phone number or "10%" into something else */
function text_(t, h, v) {
  return (t.dates || []).indexOf(h) < 0 && (t.numbers || []).indexOf(h) < 0 && AUTO.indexOf(h) < 0 && typeof v === 'string' && v !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(v);
}
function value_(t, h, v) {
  if (v === undefined || v === null) return '';
  if ((t.dates || []).indexOf(h) >= 0 && /^\d{4}-\d{2}-\d{2}$/.test(String(v))) {
    return Utilities.parseDate(String(v), zone_(), 'yyyy-MM-dd');
  }
  return v;
}
/** one cell; "Meeting Notes https://…" becomes the words with the link on them again */
function put_(sh, t, row, col, h, v) {
  var cell = sh.getRange(row, col);
  var m = (t.links || []).indexOf(h) >= 0 && canon_(v).match(/^([^\n]*\S) (https?:\/\/\S+)$/);
  if (m && !/https?:\/\//.test(m[1])) cell.setRichTextValue(SpreadsheetApp.newRichTextValue().setText(m[1]).setLinkUrl(m[2]).build());
  else {
    if (text_(t, h, v)) cell.setNumberFormat('@');
    cell.setValue(value_(t, h, v));
  }
}
function addRows_(sh, t, ci, first, list, store) {
  var width = Object.keys(ci).reduce(function (a, h) { return t.headers.indexOf(h) >= 0 ? Math.max(a, ci[h] + 1) : a; }, 1);
  var out = list.map(function (x) {
    var line = [];
    for (var c = 0; c < width; c++) line.push('');
    var base = {};
    t.headers.forEach(function (h) {
      if (ci[h] === undefined) return;
      line[ci[h]] = h === 'CRM ID' ? x.id : h === 'Order' ? x.order : h === 'Last Updated' ? (x.updatedAt ? new Date(x.updatedAt) : '') : value_(t, h, x.values[h]);
      if (AUTO.indexOf(h) < 0 && !isNo_(t, h) && canon_(x.values[h]) !== '') base[h] = canon_(x.values[h]);
    });
    store.rows[t.name + '|' + x.id] = { b: base };
    return line;
  });
  t.headers.forEach(function (h) {
    if (ci[h] !== undefined && list.some(function (x) { return text_(t, h, x.values[h]); }) && !list.some(function (x) { return /^\d{4}-\d{2}-\d{2}$/.test(String(x.values[h])); })) sh.getRange(first, ci[h] + 1, out.length, 1).setNumberFormat('@');
  });
  // new rows look like data, not like the yellow bold header row Google copies the look from
  sh.getRange(first, 1, out.length, width).clearNote().setValues(out).setBackground(null).setFontWeight('normal').setWrap(false);
  (t.links || []).forEach(function (h) {
    if (ci[h] === undefined) return;
    list.forEach(function (x, i) {
      if (/\S https?:\/\/\S+$/.test(canon_(x.values[h]))) put_(sh, t, first + i, ci[h] + 1, h, x.values[h]);
    });
  });
}
function autoColumns_(sh, ci, crm, t) {
  var n = sh.getLastRow() - 1;
  if (n < 1) return;
  var ids = sh.getRange(2, ci['CRM ID'] + 1, n, 1).getValues();
  var fill = function (h, of) {
    if (ci[h] === undefined) return;
    var range = sh.getRange(2, ci[h] + 1, n, 1);
    var now = range.getValues();
    var diff = false;
    var next = now.map(function (v, i) {
      var x = crm[String(ids[i][0] || '')];
      if (!x) return v;
      var want = of(x);
      var same = want instanceof Date ? v[0] instanceof Date && Math.abs(v[0] - want) < 1000 : String(v[0]) === String(want);
      if (same) return v;
      diff = true;
      return [want];
    });
    if (diff) range.setValues(next);
  };
  if (t.number) fill(t.number, function (x) { return String(x.values[t.number] || ''); });
  fill('Order', function (x) { return x.order; });
  fill('Last Updated', function (x) { return x.updatedAt ? new Date(x.updatedAt) : ''; });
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
  var done = {}; // one folder per account (an account has a row per campaign)
  var brandCol = ci['Brand Name'] !== undefined ? ci['Brand Name'] : ci['Brand name'];
  for (var i = 1; i < data.length; i++) {
    if (Date.now() - started > TIME_LIMIT_MS) break;
    var row = data[i];
    var crmId = String(row[ci['CRM ID']] || '');
    var cid = crmId.indexOf('a:') === 0 ? crmId.split(':')[1] : crmId.indexOf('c:') === 0 ? crmId.slice(2) : '';
    if (!cid || done[cid]) continue;
    done[cid] = true;
    var link = row[ci['Drive Folder']];
    if (!link) for (var j = 1; j < data.length; j++) if (String(data[j][ci['CRM ID']] || '').split(':')[1] === cid && data[j][ci['Drive Folder']]) link = data[j][ci['Drive Folder']];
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
      f = folder_(parent, String(row[brandCol] || 'Company').replace(/[\\/]/g, '-'));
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
/* ---------------- an edit goes to the CRM at once (installable "on edit" trigger, made by Set up) ---------------- */
function onEditSync(e) {
  var ss = SpreadsheetApp.getActive();
  if (!e || !e.range) return;
  var sh = e.range.getSheet();
  var cfg = cfg_();
  var t = cfg ? cfg.tabs.filter(function (x) { return x.name === sh.getName(); })[0] : null;
  if (!t) return;
  var r0 = e.range.getRow();
  var n = e.range.getNumRows();
  if (r0 + n - 1 < 2) return;
  if (n > 20) return ss.toast('Many rows were changed at once: they go to the CRM in the next sync (within 5 minutes).', 'Geek CRM', 6);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(8000)) return ss.toast('A sync is running: your change goes to the CRM within 5 minutes.', 'Geek CRM', 5);
  LOGQ = [];
  FRESH = [];
  try {
    var props = PropertiesService.getScriptProperties();
    var store = storeRead_(ss);
    var only = {};
    for (var i = Math.max(2, r0); i < r0 + n; i++) only[i] = true;
    var sent = { cells: {}, held: {}, tried: {}, made: {}, res: {} };
    var gap = push_(sh, t, props, store, sent, { only: only });
    if (/^STOPPED/.test(gap)) return ss.toast(gap, 'Geek CRM', 10);
    var tab = readTab_(sh, t);
    var ci = tab.ci;
    var bad = [], saved = 0, fresh = 0;
    tab.rows.forEach(function (r) {
      if (!only[r.row]) return;
      if (!r.id) {
        if (r.filled) fresh++;
        return;
      }
      var key = t.name + '|' + r.id;
      var entry = store.rows[key] || { b: {} };
      if (!sent.res[r.row]) {
        // nothing to send: a red cell put back to what the CRM has is fine again
        if (!entry.red) return;
        var still = {};
        Object.keys(entry.red).forEach(function (h) { if ((r.cells[h] || '') !== (entry.b[h] || '')) still[h] = entry.red[h]; });
        marks_(sh, t, ci, r, entry, still, null);
        store.rows[key] = entry;
        if (!Object.keys(still).length) saved++;
        return;
      }
      var held = sent.held[r.id];
      var red = {};
      Object.keys(sent.tried[r.id] || {}).forEach(function (h) {
        if (held && held.cols.indexOf(h) >= 0) red[h] = held.msg;
        else if (r.cells[h] === '') delete entry.b[h];
        else entry.b[h] = r.cells[h]; // taken: the CRM has it now
      });
      if (held && !Object.keys(red).length) red[keyName_(t, ci)] = held.msg;
      marks_(sh, t, ci, r, entry, red, null);
      store.rows[key] = entry;
      if (held) bad.push(held.msg);
      else saved++;
    });
    storeWrite_(ss, store);
    var open = logFlush_(ss);
    if (FRESH.length) {
      try {
        api_('post', '/health', { notSaved: open, issues: FRESH.slice(0, 50) });
      } catch (e) {}
    }
    if (bad.length) ss.toast(unique_(bad).join('\n').slice(0, 400) + '\n\nThe cell stays as you typed it and is red. Fix it and it is saved by itself.', 'Not saved in the CRM', 15);
    else if (saved) ss.toast('Saved in the CRM ✓', 'Geek CRM', 3);
    else if (fresh) ss.toast('New row: it goes to the CRM in the next sync, once nobody is typing in it (5 to 10 minutes).', 'Geek CRM', 6);
  } catch (err) {
    ss.toast('Could not reach the CRM just now: your change goes in the next sync (within 5 minutes).\n' + err.message, 'Geek CRM', 8);
    try {
      api_('post', '/health', { notSaved: openCount_(ss), error: 'Instant save failed in "' + sh.getName() + '": ' + err.message });
    } catch (e) {}
  } finally {
    lock.releaseLock();
  }
}
/** the tabs and their columns (kept for 6 hours by each sync, so an edit does not wait for the CRM to say them) */
function cfg_() {
  try {
    var c = CacheService.getScriptCache().get('CFG');
    if (c) return JSON.parse(c);
  } catch (e) {}
  var cfg = api_('get', '/tabs');
  try {
    CacheService.getScriptCache().put('CFG', JSON.stringify(cfg), 21600);
  } catch (e) {}
  return cfg;
}

/* ---------------- cells the CRM did not take: red, the reason on the cell, a line in the Not saved tab ---------------- */
function isRed_(cell) {
  return String(cell.getBackground() || '').toLowerCase() === RED;
}
function rowLabel_(t, r) {
  var c = r.cells || {};
  var no = t.number ? c[t.number] : '';
  var who = c['Brand Name'] ? c['Brand Name'] + (c['Campaign Name'] ? ' · ' + c['Campaign Name'] : '') : c.Name || c['SPOC Name'] || c[t.key] || '';
  return (no ? no + ' · ' : '') + who + (r.row ? ' (row ' + r.row + ')' : '');
}
function keyName_(t, ci) {
  return ci[t.key || 'Email'] !== undefined ? t.key || 'Email' : Object.keys(ci)[0];
}
/** red: { column: reason } for this row now; entry.red: what was red before. Cells that are fine now go back to normal */
function marks_(sh, t, ci, r, entry, red, crm) {
  var was = entry.red || {};
  var colour = entry.c || {}; // the team's own colour of a cell before it turned red (put back after)
  Object.keys(was).forEach(function (h) {
    if (red[h] || ci[h] === undefined) return;
    var cell = sh.getRange(r.row, ci[h] + 1);
    if (isRed_(cell)) cell.setBackground(colour[h] || null);
    delete colour[h];
    cell.clearNote();
    LOGQ.push({ op: 'saved', key: t.name + '|' + r.id + '|' + h });
  });
  Object.keys(red).forEach(function (h) {
    if (ci[h] === undefined) return;
    var cell = sh.getRange(r.row, ci[h] + 1);
    if (!was[h]) {
      var bg = String(cell.getBackground() || '').toLowerCase();
      if (bg && bg !== '#ffffff' && bg !== RED) colour[h] = bg;
    }
    if (was[h] !== red[h]) cell.setBackground(RED).setNote('Not saved in the CRM: ' + red[h] + '\n\n(This cell keeps what you typed. Fix it and it is saved by itself; the colour then goes.)');
    LOGQ.push({ op: 'open', key: t.name + '|' + r.id + '|' + h, tab: t.name, row: rowLabel_(t, r), col: label_(h), typed: r.cells[h] || '', why: red[h], crm: crm ? canon_(crm[h]) : '' });
  });
  if (Object.keys(red).length) entry.red = red;
  else delete entry.red;
  if (Object.keys(colour).length) entry.c = colour;
  else delete entry.c;
}
/** writes this run's lines in the Not saved tab; returns how many changes are still not saved */
function logFlush_(ss) {
  var sh = ss.getSheetByName(LOG);
  if (!LOGQ.length) return sh ? openCount_(ss) : 0;
  if (!sh) {
    sh = ss.insertSheet(LOG, ss.getSheets().length);
    sh.getRange(1, 1, 1, LOG_HEAD.length).setValues([LOG_HEAD]).setFontWeight('bold');
    sh.setFrozenRows(1);
    sh.hideColumns(LOG_HEAD.length);
  }
  var last = sh.getLastRow();
  var data = last > 1 ? sh.getRange(2, 1, last - 1, LOG_HEAD.length).getValues() : [];
  var openAt = {};
  data.forEach(function (d, i) { if (d[7] === 'Not saved') openAt[d[8]] = i; });
  var when = new Date();
  var add = [];
  var touched = {};
  LOGQ.forEach(function (q) {
    var i = openAt[q.key];
    if (q.op === 'saved' || q.op === 'closed') {
      if (i === undefined) Object.keys(openAt).forEach(function (k) { if (k.indexOf(q.key + '|') === 0) i = openAt[k]; }); // (a whole row)
      if (i === undefined) return;
      data[i][7] = (q.op === 'closed' ? 'Row deleted in the sheet ✓ ' : 'Saved ✓ ') + Utilities.formatDate(when, zone_(), 'd MMM, h:mm a');
      delete openAt[data[i][8]];
      touched[i] = true;
    } else if (q.op === 'open' && i !== undefined) {
      if (String(data[i][4]) === String(q.typed) && String(data[i][5]) === String(q.why)) return;
      data[i][0] = Utilities.formatDate(when, zone_(), 'd MMM yyyy, h:mm a');
      data[i][4] = q.typed;
      data[i][5] = q.why;
      data[i][6] = q.crm;
      touched[i] = true;
    } else {
      if (q.op !== 'open' && add.concat(data).some(function (d) { return d[8] === q.key && String(d[4]) === String(q.typed) && String(d[6]) === String(q.crm); })) return;
      var line = [when, q.tab, q.row, q.col, q.typed, q.why, q.crm, q.op === 'open' ? 'Not saved' : q.op === 'copy' ? 'Copy of a row' : 'Sheet value kept', q.key];
      add.push(line);
      if (q.op !== 'open' || /^The CRM kept/.test(q.why)) FRESH.push({ tab: q.tab, row: q.row, col: q.col, why: q.why, typed: String(q.typed || '').slice(0, 300), crm: String(q.crm || '').slice(0, 300) });
      if (q.op === 'open') openAt[q.key] = data.length + add.length - 1;
    }
  });
  if (Object.keys(touched).length) sh.getRange(2, 1, data.length, LOG_HEAD.length).setValues(data);
  if (add.length) {
    if (sh.getMaxRows() < last + add.length) sh.insertRowsAfter(sh.getMaxRows(), last + add.length - sh.getMaxRows());
    sh.getRange(last + 1, 1, add.length, LOG_HEAD.length).setNumberFormat('@').setValues(add.map(function (l) { return l.map(function (v) { return v instanceof Date ? Utilities.formatDate(v, zone_(), 'd MMM yyyy, h:mm a') : String(v === undefined || v === null ? '' : v); }); }));
  }
  LOGQ = [];
  return openCount_(ss);
}
function openCount_(ss) {
  var sh = ss.getSheetByName(LOG);
  if (!sh || sh.getLastRow() < 2) return 0;
  return sh.getRange(2, 8, sh.getLastRow() - 1, 1).getValues().filter(function (v) { return v[0] === 'Not saved'; }).length;
}

/** the CRM drops names with a dot in what it is sent ("S.No", "Estimate No."): the dot goes as ․ (U+2024) */
function dots_(r) {
  var out = {};
  Object.keys(r).forEach(function (k) { out[k] = r[k]; });
  var v = {};
  Object.keys(r.values || {}).forEach(function (k) { v[k.replace(/\./g, '\u2024')] = r.values[k]; });
  out.values = v;
  return out;
}
/** column name -> place; a name used twice (Accounts: GST) is "GST (2)" the second time */
function index_(H) {
  var ci = {};
  var seen = {};
  H.forEach(function (h, i) {
    var name = String(h).trim();
    if (!name) return;
    seen[name] = (seen[name] || 0) + 1;
    ci[seen[name] > 1 ? name + ' (' + seen[name] + ')' : name] = i;
  });
  return ci;
}
/** what row 1 says for a column ("GST (2)" says GST) */
function label_(h) {
  return String(h).replace(/ \(\d+\)$/, '');
}
function isNo_(t, h) {
  return h === 'Sr. No' || (!!t.number && h === t.number);
}
/** the column a row's notes go on: its Email */
function keyCol_(t, ci) {
  var c = ci[t.key || 'Email'];
  return c === undefined ? 0 : c;
}
/**
 * the CRM changed the tabs' shape: the tabs as they were are kept aside, hidden ("old - All Leads" …), and new ones are made
 * in the new columns (the first sync fills them from the CRM). Nothing typed is lost: it was sent to the CRM by the last
 * syncs, and the old tabs stay until someone deletes them.
 */
function newLayout_(ss, cfg) {
  var props = PropertiesService.getScriptProperties();
  var want = String(cfg.layout || 1);
  if (props.getProperty('LAYOUT') === want) return '';
  var names = cfg.tabs.map(function (t) { return t.name; });
  var before = JSON.parse(props.getProperty('TABS') || '[]').concat(['All Leads', 'Opportunity', 'Accounts', 'Estimates', 'Invoice']);
  var stamp = Utilities.formatDate(new Date(), zone_(), 'd MMM');
  var moved = [];
  ss.getSheets().forEach(function (sh) {
    var n = sh.getName();
    if (n === STORE || n.indexOf('old - ') === 0) return;
    if (names.indexOf(n) < 0 && before.indexOf(n) < 0) return; // the team's own tabs are not touched
    var t = cfg.tabs.filter(function (x) { return x.name === n; })[0];
    var ci = index_(sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0] : []);
    if (t && sh.getLastRow() <= 1 && !t.headers.filter(function (h) { return ci[h] === undefined; }).length) return; // already new and empty
    var name = 'old - ' + n + ' (' + stamp + ')';
    var k = 2;
    while (ss.getSheetByName(name)) name = 'old - ' + n + ' (' + stamp + ' ' + k++ + ')';
    sh.setName(name);
    moved.push(name);
  });
  cfg.tabs.forEach(function (t, i) {
    var sh = ss.getSheetByName(t.name) || ss.insertSheet(t.name, i);
    layout_(sh, t);
  });
  moved.forEach(function (n) {
    try {
      ss.getSheetByName(n).hideSheet();
    } catch (e) {}
  });
  var st = ss.getSheetByName(STORE);
  if (st && st.getLastRow()) st.getRange(1, 1, st.getLastRow(), 2).clearContent(); // what the old tabs looked like
  props.setProperty('LAYOUT', want);
  props.deleteProperty('RULES_AT');
  return moved.length ? 'New tabs made; the old ones are kept aside, hidden: ' + moved.join(', ') : '';
}
/**
 * the "on edit" trigger that saves an edited row at once: made by the sync itself (it runs as the person who set the sheet
 * up), so pasting a new script is enough — no Set up needed. The first version's empty "onEditStamp" trigger is removed.
 */
function editTrigger_(ss) {
  try {
    var mine = ScriptApp.getProjectTriggers();
    var has = false;
    mine.forEach(function (tr) {
      var f = tr.getHandlerFunction();
      if (f === 'onEditStamp') ScriptApp.deleteTrigger(tr);
      else if (f === 'onEditSync') has = true;
    });
    if (!has) ScriptApp.newTrigger('onEditSync').forSpreadsheet(ss).onEdit().create();
  } catch (e) {}
}
/**
 * once: the tabs of the first version of this layout were yellow and bold everywhere — made plain (no colour, the header
 * bold, red cells stay). After this the script never sets a colour except red on a cell the CRM did not take, so the team
 * can colour anything they like.
 */
function plainRows_(ss, cfg) {
  var props = PropertiesService.getScriptProperties();
  if (props.getProperty('PLAIN_ROWS') === '2') return;
  cfg.tabs.forEach(function (t) {
    var sh = ss.getSheetByName(t.name);
    if (!sh || sh.getLastRow() < 2) return;
    var n = sh.getLastRow() - 1;
    var w = t.headers.length + 1;
    var rg = sh.getRange(2, 1, n, w);
    var bg = rg.getBackgrounds().map(function (row) { return row.map(function (c) { return String(c).toLowerCase() === RED ? RED : null; }); });
    rg.setBackgrounds(bg).setFontWeight('normal').setWrap(false);
    sh.getRange(1, 1, 1, w).setBackground(null).setFontWeight('bold');
    rules_(sh, t); // the rows the first version added had no Status dropdown / date check
  });
  var lg = ss.getSheetByName(LOG);
  if (lg) lg.getRange(1, 1, 1, LOG_HEAD.length).setBackground(null);
  props.setProperty('PLAIN_ROWS', '2');
}
function unique_(a) {
  return a.filter(function (x, i) { return a.indexOf(x) === i; });
}
var ZONE = '';
function zone_() {
  return ZONE || (ZONE = SpreadsheetApp.getActive().getSpreadsheetTimeZone());
}
function cell_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, zone_(), 'yyyy-MM-dd'); // the day as the sheet shows it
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
