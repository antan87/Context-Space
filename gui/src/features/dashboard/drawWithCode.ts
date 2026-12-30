/**
 * Runs the drawing code of a widget. The code only exists inside a worker, and the worker inside a locked frame: no page, no network,
 * and stopped after a second. It gives back SVG text, which the card shows as a picture, where no script or link in it works.
 */
import type { WidgetRow } from '../../../../src/shared/dashboard.js';

export interface DrawInput {
  rows: WidgetRow[];
  width: number;
  height: number;
  colors: Record<'text' | 'muted' | 'accent' | 'line' | 'good' | 'bad', string>;
}

const POLICY = "default-src 'none'; script-src 'unsafe-inline' blob:; worker-src blob:; connect-src 'none'; form-action 'none'; base-uri 'none'";
const MAX_SVG = 1_000_000;

// Our own script, the only one in the frame. The widget's code goes from the message straight into the worker.
const HOST = `addEventListener('message', (event) => {
  if (event.source !== parent) return;
  const done = (answer) => { clearTimeout(timer); worker.terminate(); parent.postMessage(answer, '*'); };
  const source = 'onmessage = (e) => { const d = e.data; try { postMessage({ svg: String(draw(d.rows, d.width, d.height, d.colors)) }); }'
    + ' catch (x) { postMessage({ error: String((x && x.message) || x) }); } };'
    + 'function draw(rows, width, height, colors) {\\n' + event.data.code + '\\n}';
  const worker = new Worker(URL.createObjectURL(new Blob([source], { type: 'text/javascript' })));
  const timer = setTimeout(() => done({ error: 'It took longer than a second, so it was stopped.' }), 1000);
  worker.onmessage = (e) => done(e.data);
  worker.onerror = (e) => { e.preventDefault(); done({ error: e.message || 'The code cannot be read.' }); };
  worker.postMessage(event.data.input);
}, { once: true });
parent.postMessage('ready', '*');`;

export const frameDocument = `<!doctype html><meta http-equiv="Content-Security-Policy" content="${POLICY}"><script>${HOST}</script>`;

export function drawWithCode(code: string, input: DrawInput, signal: AbortSignal): Promise<string> {
  return new Promise((resolve, reject) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('sandbox', 'allow-scripts');
    frame.referrerPolicy = 'no-referrer';
    frame.hidden = true;
    frame.srcdoc = frameDocument;
    const stop = () => {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      signal.removeEventListener('abort', aborted);
      frame.remove();
    };
    const fail = (message: string) => { stop(); reject(new Error(message)); };
    const aborted = () => fail('Stopped.');
    let started = false;
    const receive = (event: MessageEvent) => {
      if (event.source !== frame.contentWindow) return;
      // Only the first one is ours: the widget's code can send the same word.
      if (event.data === 'ready' && !started) { started = true; frame.contentWindow!.postMessage({ code, input }, '*'); return; }
      const { svg, error } = (event.data ?? {}) as { svg?: unknown; error?: unknown };
      if (typeof svg !== 'string') { fail(String(error ?? 'The code gave nothing back.').slice(0, 300)); return; }
      if (!/^\s*<svg[\s>]/.test(svg)) { fail('The code must return one <svg> element as text.'); return; }
      if (svg.length > MAX_SVG) { fail('The drawing is too large.'); return; }
      stop();
      resolve(svg);
    };
    const timer = setTimeout(() => fail('The drawing did not start.'), 8000);
    window.addEventListener('message', receive);
    signal.addEventListener('abort', aborted);
    document.body.append(frame);
  });
}
