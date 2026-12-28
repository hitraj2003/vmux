/** Saves a small preference. Chats can fill the storage, and a full storage must not stop the app: the value then
 *  only lasts until Vmux closes. The chats themselves report a full storage. */
export function keep(key: string, value: string) {
  try { localStorage.setItem(key, value); } catch { /* Storage full. */ }
}
