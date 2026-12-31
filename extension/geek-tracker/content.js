// Runs only on crm.geekcreativeagency.com. It passes your Geek login (the one this site already keeps) to the
// extension, so the extension can report for you. It reads nothing else on the page.
(() => {
  const send = () => {
    try {
      const token = localStorage.getItem('geek_token') || '';
      chrome.runtime.sendMessage({ type: 'geek-login', token });
    } catch {
      /* extension reloading */
    }
  };
  send();
  window.addEventListener('storage', (e) => e.key === 'geek_token' && send());
  // signing in or out in this tab does not fire "storage" here: look again now and then
  setInterval(send, 60000);
})();
