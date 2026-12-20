import { useEffect, useState } from 'react';
import { editorThemeName, watchEditorTheme } from '../../lib/editorTheme.js';
import { colourableLanguage } from './diffTokens.js';
import type { PullRequestFile } from './pullRequests.js';
import type { colourDiff } from './monacoDiffTokens.js';

export function useDiffTokens(file: PullRequestFile) {
  const language = colourableLanguage(file.path, file.diff);
  // Depend on the lines (kind and text), so a fresh response with identical hunks keeps its colours.
  const source = language ? JSON.stringify(file.diff?.hunks.map((hunk) => hunk.lines.map((line) => ({ kind: line.kind, text: line.text })))) : '';
  const [result, setResult] = useState<{ source: string; language: string; tokens: Awaited<ReturnType<typeof colourDiff>> }>();
  useEffect(() => {
    if (!language || !source) return;
    let cancelled = false;
    let generation = 0;
    const update = async () => {
      const request = ++generation;
      try {
        const { colourDiff } = await import('./monacoDiffTokens.js');
        if (cancelled || request !== generation) return;
        const tokens = await colourDiff(JSON.parse(source), language, editorThemeName());
        if (!cancelled && request === generation) setResult({ source, language, tokens });
      } catch {
        // The source is still visible if the editor or a language fails to load.
      }
    };
    void update();
    const unwatch = watchEditorTheme(() => void update());
    return () => { cancelled = true; unwatch(); };
  }, [source, language]);
  return result?.source === source && result.language === language ? result.tokens : undefined;
}
