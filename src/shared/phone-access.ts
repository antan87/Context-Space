/**
 * @module shared/phone-access
 * What the Settings screen shows about the phones that may reach this computer.
 */

/** `all` counts for every workspace there is now and every one that is made later. */
export type PhoneWorkspaces = 'all' | readonly string[];

export interface PhoneShown {
  readonly id: string;
  readonly name: string;
  readonly workspaces: PhoneWorkspaces;
  /** It may also allow what an agent asks permission for, such as running a command. */
  readonly approves: boolean;
  readonly addedAt: string;
  readonly lastSeenAt?: string;
  readonly connected: boolean;
  /** Removed and cut off, but not saved: it can connect again after a restart. Removing it once more tries again. */
  readonly removalNotSaved?: true;
}

export type PairingShown =
  | { readonly step: 'closed' }
  | { readonly step: 'code'; readonly code: string; readonly expiresAt: number }
  | { readonly step: 'asking'; readonly phone: { readonly name: string; readonly checkNumber: string }; readonly expiresAt: number };

export interface PhoneAccessShown {
  /** What the person chose. With a problem, no phone can connect although it is on. */
  readonly on: boolean;
  readonly problem?: string;
  /** Not there when this ContextSpace knows no relay. */
  readonly away?: { readonly on: boolean; /** Whether the relay is reached now. */ readonly connected: boolean };
  readonly phones: readonly PhoneShown[];
  readonly pairing: PairingShown;
}
