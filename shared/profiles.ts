import type { Environment } from './types';

export const PERSONAL_PROFILE_NAME = 'Personal';

/** Public profile view. Never includes internal ledger scopes or account identifiers. */
export interface ProfileView {
  profileId: string;
  name: string;
  role: 'owner';
}

/** Public connection state for one environment. The selection version is opaque. */
export interface ConnectionView {
  environment: Environment;
  configured: boolean;
  linked?: boolean;
  accountLabel: string;
  selectionVersion: string;
}
