import { describe, expect, it } from 'vitest';
import { preferredEditor } from './preferredEditor.js';

const installed = (...ids: string[]) => ids.map((id) => ({ id }));

describe('the editor a workspace opens in', () => {
  it('is the one from the settings, also under the name of its command', () => {
    expect(preferredEditor(installed('vscode', 'zed'), 'zed')?.id).toBe('zed');
    expect(preferredEditor(installed('vscode-insiders', 'vscode'), 'code')?.id).toBe('vscode');
    expect(preferredEditor(installed('vscode', 'intellij', 'pycharm', 'sublime'), 'idea')?.id).toBe('intellij');
    expect(preferredEditor(installed('vscode', 'intellij', 'pycharm', 'sublime'), 'charm')?.id).toBe('pycharm');
    expect(preferredEditor(installed('vscode', 'intellij', 'pycharm', 'sublime'), 'subl')?.id).toBe('sublime');
  });

  it('is VS Code when that one is not installed or none is chosen, Insiders first', () => {
    expect(preferredEditor(installed('zed', 'vscode'), 'cursor')?.id).toBe('vscode');
    expect(preferredEditor(installed('zed', 'vscode', 'vscode-insiders'), null)?.id).toBe('vscode-insiders');
  });

  it('is else the first there is, or none', () => {
    expect(preferredEditor(installed('zed', 'cursor'), undefined)?.id).toBe('zed');
    expect(preferredEditor([], 'vscode')).toBeUndefined();
  });
});
