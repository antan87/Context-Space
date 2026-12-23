import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { getConfigDir, getDefaultConfig, ensureConfigDir, loadConfig, saveConfig } from './config.js';
import type { NexusFlowConfig } from '../../types.js';

vi.mock('node:fs/promises');
vi.mock('node:os', async () => {
  const actual = await vi.importActual<typeof import('node:os')>('node:os');
  return {
    ...actual,
    homedir: vi.fn(),
  };
});

describe('config core module', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(os.homedir).mockReturnValue('/mock/home');
  });

  describe('getConfigDir', () => {
    it('should return path based on home directory', () => {
      const dir = getConfigDir();
      expect(dir).toContain('.contextspace');
    });
  });

  describe('getDefaultConfig', () => {
    it('should return config with defaults populated', () => {
      const config = getDefaultConfig();
      expect(config.version).toBe('1.0.0');
      expect(config.scanDepth).toBe(2);
    });
  });

  describe('ensureConfigDir', () => {
    it('should invoke fs.mkdir with correct options', async () => {
      vi.mocked(fs.mkdir).mockResolvedValue(undefined);

      await ensureConfigDir();

      expect(fs.mkdir).toHaveBeenCalledWith(expect.stringContaining('.contextspace'), { recursive: true });
    });
  });

  describe('loadConfig', () => {
    it('should load config if file exists', async () => {
      const savedConfig = {
        devDir: '/custom/dev',
      };

      vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify(savedConfig));

      const config = await loadConfig();

      expect(config.devDir).toBe('/custom/dev');

      // Should merge with defaults
      expect(config.scanDepth).toBe(2);
    });

    it('should return default config if read fails', async () => {
      vi.mocked(fs.readFile).mockRejectedValue(new Error('ENOENT'));

      const config = await loadConfig();

      expect(config.version).toBe('1.0.0');
    });

    it('warns and falls back to local on an unknown storage provider', async () => {
      vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify({ storageProvider: 'bogus' }));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const config = await loadConfig();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('bogus'));
      expect(config.storageProvider).toBe('bogus');
      warn.mockRestore();
    });

    it('suppresses the storage-fallback warning when quiet', async () => {
      vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify({ storageProvider: 'bogus' }));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      await loadConfig({ quiet: true });

      expect(warn).not.toHaveBeenCalled();
      warn.mockRestore();
    });

    it('warns and returns defaults on invalid JSON', async () => {
      vi.mocked(fs.readFile).mockResolvedValue('{ this is not valid json ');
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const config = await loadConfig();

      expect(warn).toHaveBeenCalledWith(expect.stringContaining('invalid JSON'));
      expect(config.version).toBe('1.0.0');
      warn.mockRestore();
    });
  });

  describe('saveConfig', () => {
    it('should create directory and save configuration', async () => {
      vi.mocked(fs.mkdir).mockResolvedValue(undefined);
      vi.mocked(fs.writeFile).mockResolvedValue(undefined);

      const config = getDefaultConfig();
      config.devDir = '/custom/saved/dev';

      await saveConfig(config);

      expect(fs.mkdir).toHaveBeenCalled();
      expect(fs.writeFile).toHaveBeenCalledWith(
        expect.stringContaining('config.json'),
        expect.stringContaining('/custom/saved/dev'),
        'utf-8'
      );
    });

    it('ignores a config value that tries to become the write path', async () => {
      vi.mocked(fs.mkdir).mockResolvedValue(undefined);
      vi.mocked(fs.writeFile).mockResolvedValue(undefined);

      // Network-derived config reaches saveConfig via POST /api/config, so a payload must never be
      // able to redirect where the config file lands. Guards the codeql[js/http-to-file-access]
      // suppression on the write below.
      const config = getDefaultConfig();
      config.storageProvider = '../../../../etc/passwd';
      config.adapterConfig = { '../../../../etc/passwd': { path: '/tmp/pwned' } };
      config.devDir = '/etc';

      await saveConfig(config);

      const [target] = vi.mocked(fs.writeFile).mock.calls[0] as [string, string, string];
      expect(target).not.toContain('..');
      expect(target).not.toContain('passwd');
      expect(target).not.toContain('pwned');
      expect(path.basename(target)).toBe('config.json');
    });

    describe('stores only the settings that are part of the config', () => {
      const written = () => JSON.parse(vi.mocked(fs.writeFile).mock.calls[0][1] as string) as Record<string, unknown>;

      beforeEach(() => {
        vi.mocked(fs.mkdir).mockResolvedValue(undefined);
        vi.mocked(fs.writeFile).mockResolvedValue(undefined);
      });

      it('drops a key that is not part of the config', async () => {
        await saveConfig({ ...getDefaultConfig(), unknownKey: 'value', nested: { a: 1 } } as unknown as NexusFlowConfig);

        expect(written()).not.toHaveProperty('unknownKey');
        expect(written()).not.toHaveProperty('nested');
        expect(written()).toHaveProperty('devDir');
      });

      it('keeps every setting that is part of the config, including ones only the CLI changes', async () => {
        const full: Required<NexusFlowConfig> = {
          version: '1.0.0',
          devDir: '/custom/dev',
          workspacesDir: '/custom/ws',
          defaultAssistant: 'claude',
          defaultEditor: 'code',
          scanDepth: 3,
          excludePatterns: ['dist'],
          storageProvider: 'local',
          adapterConfig: { local: { setting: 1 } },
          plugins: ['/home/me/plugins/mine.mjs'],
          lastUpdateCheck: '2026-01-01T00:00:00.000Z',
          latestVersion: '2.0.0',
          latestDownloadUrl: 'https://example.com/download',
          latestReleaseNotes: 'notes',
        };

        await saveConfig(full);

        expect(written()).toEqual(full);
      });

      it('does not mistake an inherited object property for a setting', async () => {
        await saveConfig({ ...getDefaultConfig(), toString: 'x', constructor: 'y' } as unknown as NexusFlowConfig);

        expect(Object.keys(written())).not.toContain('toString');
        expect(Object.keys(written())).not.toContain('constructor');
      });

      it('drops a stray key that is already on disk the next time the config is saved', async () => {
        vi.mocked(fs.readFile).mockResolvedValue(JSON.stringify({
          devDir: '/custom/dev',
          plugins: ['/home/me/plugins/mine.mjs'],
          strayKey: 'left behind',
        }));

        await saveConfig(await loadConfig());

        expect(written()).not.toHaveProperty('strayKey');
        expect(written()).toMatchObject({ devDir: '/custom/dev', plugins: ['/home/me/plugins/mine.mjs'] });
      });
    });
  });
});
