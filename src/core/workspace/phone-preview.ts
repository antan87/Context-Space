/**
 * @module core/workspace/phone-preview
 * Whether this computer has the part for the phone app. That part is not ready for everyone, so nothing shows or does it
 * until somebody writes `"phonePreview": { "on": true }` in config.json and starts ContextSpace again. No screen and no
 * request can turn it on. This hides it; it does not protect it, because anyone may edit their own file.
 */

import type { NexusFlowConfig } from '../../types.js';
import { loadConfig } from './config.js';

export interface PhonePreview {
  readonly on: boolean;
  /** Where phones away from home and this computer meet. */
  readonly relay?: string;
}

/** Only a clear yes counts, also when somebody wrote something else in the file. */
export function phonePreviewOf({ phonePreview }: Pick<NexusFlowConfig, 'phonePreview'>): PhonePreview {
  const { on, relay } = (phonePreview ?? {}) as { on?: unknown; relay?: unknown };
  return on === true ? { on, ...(typeof relay === 'string' ? { relay } : {}) } : { on: false };
}

/** For what is only told about it, such as the privacy guide, which is also there when the settings cannot be read. */
export async function hasPhonePreview(): Promise<boolean> {
  try {
    return phonePreviewOf(await loadConfig({ quiet: true })).on;
  } catch {
    return false;
  }
}
