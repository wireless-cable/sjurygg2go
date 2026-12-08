// Firefox: open a page of this extension, so that the driver can run code in it (BiDi needs a page). Vivaldi: the
// driver runs code in this service worker.
chrome.runtime.onInstalled.addListener(() => {
  if (chrome.runtime.getURL('').startsWith('moz-extension:')) chrome.tabs.create({ url: 'page.html' });
});
