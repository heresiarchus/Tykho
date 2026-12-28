// Тихо для Chrome: спільний із Firefox код звертається до browser.*; у Chrome (Manifest V3)
// ті самі виклики є в chrome.* і так само повертають обіцянки.
if (typeof globalThis.browser === 'undefined') globalThis.browser = chrome;
