import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import '../changes/adapters/MonacoDiffAdapter.js';
import { diffSides, mergeSides, parseColourizedLines, type DiffSourceLine } from './diffTokens.js';

const luminance = (rgb: number[]) => rgb.reduce((sum, channel, index) => {
  const value = channel / 255;
  return sum + [0.2126, 0.7152, 0.0722][index] * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
}, 0);

/** Diff rows have a tinted background. Keep every colour at 4.5:1 or better on the least readable tinted row:
 * in the dark themes lighten a colour below luminance 0.30; in the light themes darken one above 0.13 (the 10%
 * red or green tint over the palest light surface has luminance 0.79, so 4.5:1 needs 0.137 or less). */
function readableColour(colour: string, dark: boolean): string {
  const rgb = colour.match(/\d+/g)?.map(Number);
  if (!rgb || rgb.length < 3) return colour;
  const channels = rgb.slice(0, 3);
  const before = channels.join(',');
  if (dark) {
    while (luminance(channels) < 0.30) for (let i = 0; i < 3; i++) channels[i] = Math.min(255, channels[i]! + 1);
  } else {
    while (luminance(channels) > 0.13) for (let i = 0; i < 3; i++) channels[i] = Math.max(0, channels[i]! - 1);
  }
  return channels.join(',') === before ? colour : `rgb(${channels.join(', ')})`;
}

const colourize = async (lines: string[], language: string) =>
  parseColourizedLines(lines, await monaco.editor.colorize(lines.join('\n'), language, { tabSize: 1 }));

export async function colourDiff(hunks: DiffSourceLine[][], language: string, theme: 'vs' | 'vs-dark') {
  monaco.editor.setTheme(theme);
  const tokens = await Promise.all(hunks.map(async (lines) => {
    const sides = diffSides(lines);
    const [old, added] = await Promise.all([colourize(sides.old, language), colourize(sides.new, language)]);
    return mergeSides(lines, old, added);
  }));
  const colours = new Map<string, string>();
  const probe = document.createElement('span');
  probe.hidden = true;
  document.body.append(probe);
  try {
    return tokens.map((hunk) => hunk.map((line) => line.map(({ text, className }) => {
      if (!colours.has(className)) {
        probe.className = className;
        colours.set(className, readableColour(getComputedStyle(probe).color, theme === 'vs-dark'));
      }
      return { text, colour: className ? colours.get(className) : undefined };
    })));
  } finally {
    probe.remove();
  }
}
