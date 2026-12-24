/** The names the setting takes, for editors that are listed under another one. */
const LISTED_AS: Record<string, string> = {
  code: 'vscode',
  'code-insiders': 'vscode-insiders',
  idea: 'intellij',
  charm: 'pycharm',
  subl: 'sublime',
};

/** The editor from the settings when it is installed, else VS Code, else the first there is. */
export function preferredEditor<T extends { id: string }>(editors: readonly T[], setting: string | null | undefined): T | undefined {
  const find = (id: string) => editors.find((editor) => editor.id === id);
  return (setting ? find(LISTED_AS[setting] ?? setting) : undefined) ?? find('vscode-insiders') ?? find('vscode') ?? editors[0];
}
