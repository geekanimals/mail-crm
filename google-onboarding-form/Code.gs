/**
 * Geek CRM – Onboarding Google Form → CRM (Joining & Exit)
 *
 * Every NEW submission of the Employee Onboarding Form is sent to the CRM: the answers, then each uploaded document.
 * Old submissions are never sent (this runs only on submit). The CRM matches the person by email, saves the details
 * and documents, turns on their portal login and emails them their access (no password in any email).
 *
 * Set up once (in the Google account that owns the form):
 *   1. Open the form → ⋮ (top right) → Script editor. Paste this whole file in place of what is there. Save.
 *   2. Project Settings (gear) → Script properties → Add:
 *        CRM_URL            https://crm.geekcreativeagency.com
 *        ONBOARDING_SECRET  (the same value as ONBOARDING_SECRET in the CRM backend .env)
 *   3. Run the function "setup" once (Run ▶), and allow the access Google asks for.
 *   4. Done. Run "test" to check the connection (it sends nothing to anyone).
 *
 * The form must collect the person's email ("Collect email addresses" in Settings → Responses, or an "Email" question).
 */

function setup() {
  var form = FormApp.getActiveForm();
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'onSubmit') ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger('onSubmit').forForm(form).onFormSubmit().create();
  Logger.log('Ready: new submissions of "' + form.getTitle() + '" will go to the CRM.');
}

function test() {
  var res = post_('/api/public/onboarding/form', { email: 'not-an-email', responseId: 'test', answers: {} });
  // "has no valid email" means the URL and the secret are right
  Logger.log(res.code + ' ' + res.text);
}

function onSubmit(e) {
  var r = e.response;
  var answers = {};
  var uploads = [];
  var email = r.getRespondentEmail() || '';
  r.getItemResponses().forEach(function (ir) {
    var item = ir.getItem();
    var q = item.getTitle();
    var a = ir.getResponse();
    if (item.getType() === FormApp.ItemType.FILE_UPLOAD) {
      (a || []).forEach(function (id) { uploads.push({ question: q, id: id }); });
      answers[q] = (a || []).length + ' file(s)';
      return;
    }
    answers[q] = a;
    if (!email && /e-?mail/i.test(q) && /@/.test(String(a))) email = String(a).trim();
  });
  var id = r.getId();
  var res = post_('/api/public/onboarding/form', { email: email, responseId: id, answers: answers });
  if (res.code >= 300) throw new Error('CRM refused the answers: ' + res.code + ' ' + res.text);
  uploads.forEach(function (u) {
    var file = DriveApp.getFileById(u.id);
    var blob = file.getBlob();
    var out = post_('/api/public/onboarding/form/file', {
      email: email,
      responseId: id,
      question: u.question,
      name: file.getName(),
      mime: blob.getContentType(),
      data: Utilities.base64Encode(blob.getBytes()),
    });
    if (out.code >= 300) Logger.log('File not saved (' + file.getName() + '): ' + out.code + ' ' + out.text);
  });
}

function post_(path, body) {
  var p = PropertiesService.getScriptProperties();
  var url = String(p.getProperty('CRM_URL') || '').replace(/\/$/, '');
  var secret = p.getProperty('ONBOARDING_SECRET') || '';
  if (!url || !secret) throw new Error('Set CRM_URL and ONBOARDING_SECRET in Project Settings → Script properties');
  var r = UrlFetchApp.fetch(url + path, {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-onboarding-secret': secret },
    payload: JSON.stringify(body),
    muteHttpExceptions: true,
  });
  return { code: r.getResponseCode(), text: r.getContentText().slice(0, 300) };
}
