import * as monaco from 'monaco-editor/esm/vs/editor/editor.api';
import '../changes/adapters/MonacoDiffAdapter.js';
import { parseColourizedLines } from './diffTokens.js';

const luminance = (rgb: number[]) => rgb.reduce((sum, channel, index) => {
  const value = channel / 255;
  return sum + [0.2126, 0.7152, 0.0722][index] * (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
}, 0);

/** Dark diff rows have a tinted background. Lighten only colours below the
 * luminance needed for 4.5:1 on the darkest theme's brightest tinted rows. */
function readableColour(colour: string, dark: boolean): string {
  const rgb = colour.match(/\d+/g)?.map(Number);
  if (!dark || !rgb || rgb.length !== 3) return colour;
  while (luminance(rgb) < 0.30) {
    for (let i = 0; i < rgb.length; i++) rgb[i] = Math.min(255, rgb[i] + 1);
  }
  return `rgb(${rgb.join(', ')})`;
}

export async function colourDiff(hunks: string[][], language: string, theme: 'vs' | 'vs-dark') {
  monaco.editor.setTheme(theme);
  const tokens = await Promise.all(hunks.map(async (lines) => parseColourizedLines(lines,
    await monaco.editor.colorize(lines.join('\n'), language, { tabSize: 1 }))));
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
