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

export function updateProfileScope(profileId?: string) {
  const next = profileId?.trim() || 'default';
  if (next === scope) return false;
  scope = next;
  epoch++;
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('spot-profile-changed', { detail: { profileId: next } }));
  }
  return true;
}

export function setProfileContextVersion(version?: string) {
  contextVersion = version ?? '';
}

export function scopedKey(key: string) {
  return `${key}.${scope}`;
}

export function scopedPrefix(prefix: string) {
  return `${prefix}${scope}.`;
}
