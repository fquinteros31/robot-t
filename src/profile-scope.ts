let scope = 'default';
let contextVersion = '';
let epoch = 0;

export function currentProfileScope() {
  return scope;
}

export function currentProfileContextVersion() {
  return contextVersion;
}

export function currentProfileEpoch() {
  return epoch;
}

export const PROFILE_SCOPE_STORAGE_KEY = 'spot.context-scope';

export function updateProfileScope(profileId?: string) {
  const next = profileId?.trim() || 'default';
  if (next === scope) return false;
  scope = next;
  epoch++;
  if (typeof window !== 'undefined') {
    try { window.localStorage.setItem(PROFILE_SCOPE_STORAGE_KEY, next); } catch { /* storage may be unavailable */ }
    window.dispatchEvent(new CustomEvent('spot-profile-changed', { detail: { profileId: next } }));
  }
  return true;
}

// Cross-tab sync: another tab that resolves a new session profile broadcasts
// the scope through storage; this tab adopts it (epoch++, remount via main).
let storageListenerInstalled = false;
export function installProfileScopeStorageSync() {
  if (storageListenerInstalled || typeof window === 'undefined') return;
  storageListenerInstalled = true;
  window.addEventListener('storage', event => {
    if (event.key === PROFILE_SCOPE_STORAGE_KEY && event.newValue && event.newValue !== currentProfileScope()) {
      updateProfileScope(event.newValue);
    }
  });
}

export function setProfileContextVersion(version?: string) {
  contextVersion = version ?? '';
}

export function scopedKey(key: string) {
  return `${key}.${scope}`;
}

export function scopedPrefixFor(targetScope: string, prefix: string) {
  return `${prefix}${targetScope}.`;
}

export function scopedPrefix(prefix: string) {
  return scopedPrefixFor(scope, prefix);
}
