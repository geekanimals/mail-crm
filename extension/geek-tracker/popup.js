chrome.storage.local.get('status').then(({ status: s }) => {
  const line = document.getElementById('line');
  const last = document.getElementById('last');
  if (!s) { line.textContent = 'Open the Geek portal once to connect.'; return; }
  if (!s.ok) { line.textContent = s.msg || 'Not connected'; return; }
  document.getElementById('dot').classList.toggle('on', s.checkedIn);
  line.textContent = `${s.name ? `${s.name} — ` : ''}${s.checkedIn ? `checked in, reporting (${s.state})` : 'not checked in (nothing is sent until you check in)'}`;
  last.textContent = `Last report: ${new Date(s.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
});
