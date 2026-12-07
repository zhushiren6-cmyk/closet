// Bridge to the Android shell (window.ClosetAndroid). In a normal browser none of this is used.
const A = globalThis.ClosetAndroid;
export const isAndroid = !!A;
export const canOrderSync = !!(A && A.openOrderSync);

let seq = 0;
const pending = new Map();
globalThis.__closetNative = (id, status, text) => {
  const done = pending.get(id);
  if (done) { pending.delete(id); done(status, text); }
};

function callNativeAsync(fn) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, (status, text) => {
      if (status === -1) reject(Object.assign(new Error('timeout'), { name: 'TimeoutError' }));
      else if (status < 0) reject(new Error(text));
      else resolve({ status, text });
    });
    try { fn(id); }
    catch (e) { pending.delete(id); reject(e); }
  });
}

/**
 * POST through native code, so model APIs that block browser (CORS) calls still work.
 * Resolves { status, text }; rejects with name 'TimeoutError' or a network error.
 */
export const nativePost = (url, headers, body, timeoutMs) =>
  callNativeAsync(id => A.http(id, url, JSON.stringify(headers), body, timeoutMs));

export const openOrderSync = p => A.openOrderSync(p?.id ?? '', p?.name ?? '', p?.url ?? '', p?.desktopUrl ?? '');

export function takePendingOrders() {
  try { return A?.takePendingOrders?.() ?? null; } catch { return null; }
}
export function takePendingShare() {
  try { return A?.takePendingShare?.() ?? null; } catch { return null; }
}

/** Downloads an image natively (no CORS, with browser cookies/referer); resolves { status, text: dataUrl }. */
export const nativeFetchImage = (url, fallbackUrl = '', referer = '') =>
  callNativeAsync(id => A.fetchImage(id, url, fallbackUrl, referer));

/** Fetches OpenGraph/JSON-LD metadata for a shopping product URL; resolves parsed JSON object. */
export async function nativeFetchUrlMeta(url) {
  const { status, text } = await callNativeAsync(id => A.fetchUrlMeta(id, url));
  if (status < 200 || status >= 300) throw new Error(text || `HTTP ${status}`);
  return JSON.parse(text);
}

/** Asks the user where to save [text]. */
export const saveFile = (name, text) => A.saveFile(name, text);

/** The old native wardrobe as a backup JSON string, once; null if none. */
export function legacyBackup() {
  try { return A?.legacyBackup?.() ?? null; } catch { return null; }
}
export const legacyDone = () => { try { A?.legacyDone?.(); } catch { /* ignore */ } };
