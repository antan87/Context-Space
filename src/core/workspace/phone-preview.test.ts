import { describe, expect, it } from 'vitest';

import { renderDataGuide } from '../health/data-guide.js';
import { configPatchSchema, toPersistedConfig } from './config-schema.js';
import { getDefaultConfig } from './config.js';
import { phonePreviewOf } from './phone-preview.js';

const written = (phonePreview: unknown) => phonePreviewOf({ phonePreview } as Parameters<typeof phonePreviewOf>[0]);

describe('the part for phones', () => {
  it('is off for everyone, and for anything but a clear yes', () => {
    expect(phonePreviewOf(getDefaultConfig())).toEqual({ on: false });
    for (const value of [undefined, null, true, 'on', {}, { on: 'true' }, { on: 1 }, { relay: 'wss://relay.example' }]) expect(written(value)).toEqual({ on: false });
    expect(written({ on: true })).toEqual({ on: true });
    expect(written({ on: true, relay: 'wss://relay.example' })).toEqual({ on: true, relay: 'wss://relay.example' });
  });

  it('cannot be turned on by a request, and stays in the file when other settings are saved', () => {
    expect(configPatchSchema.parse({ scanDepth: 3, phonePreview: { on: true } })).toEqual({ scanDepth: 3 });
    expect(toPersistedConfig({ ...getDefaultConfig(), phonePreview: { on: true } }).phonePreview).toEqual({ on: true });
  });

  it('is in the privacy guide only where it is', () => {
    expect(renderDataGuide()).not.toMatch(/phone/i);
    expect(renderDataGuide(true)).toContain('Phones that may connect');
  });
});
