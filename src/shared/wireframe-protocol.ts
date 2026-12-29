/**
 * @module shared/wireframe-protocol
 * Shared message protocol between ContextSpace's wireframe viewer and the injected iframe helper script.
 */

export const WIREFRAME_ESCAPE_MESSAGE = 'contextspace:escape';
export const WIREFRAME_SET_FIT_TYPE = 'contextspace:wireframe:set-fit';
export const WIREFRAME_SET_ANNOTATE_TYPE = 'contextspace:wireframe:set-annotate';
export const WIREFRAME_ELEMENT_PICKED_TYPE = 'contextspace:wireframe:element-picked';
export const WIREFRAME_ANNOTATE_CANCELLED_TYPE = 'contextspace:wireframe:annotate-cancelled';

export type WireframeViewport = 'fit' | '100%' | 'desktop' | 'tablet' | 'mobile';

export const WIREFRAME_VIEWPORT_WIDTHS: Readonly<Record<'desktop' | 'tablet' | 'mobile', number>> = {
  desktop: 1280,
  tablet: 768,
  mobile: 390,
};

export interface WireframePickedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface WireframePickedElement {
  selector: string;
  tag: string;
  text: string;
  rect: WireframePickedRect;
}

function cleanText(raw: unknown, maxLen: number): string {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\x00-\x1f\x7f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function safeNumber(raw: unknown): number {
  return typeof raw === 'number' && Number.isFinite(raw) ? Math.round(raw) : 0;
}

export function parseWireframeElementPicked(data: unknown): WireframePickedElement | null {
  if (!data || typeof data !== 'object') return null;
  const record = data as Record<string, unknown>;
  if (record.type !== WIREFRAME_ELEMENT_PICKED_TYPE) return null;
  const selector = cleanText(record.selector, 180);
  if (!selector) return null;
  const tag = cleanText(record.tag, 40).toLowerCase() || 'element';
  const text = cleanText(record.text, 160);
  const rawRect = record.rect && typeof record.rect === 'object' ? (record.rect as Record<string, unknown>) : {};
  return {
    selector,
    tag,
    text,
    rect: {
      x: safeNumber(rawRect.x),
      y: safeNumber(rawRect.y),
      width: Math.max(0, safeNumber(rawRect.width)),
      height: Math.max(0, safeNumber(rawRect.height)),
    },
  };
}

export function isWireframeAnnotateCancelled(data: unknown): boolean {
  return Boolean(
    data
    && typeof data === 'object'
    && (data as Record<string, unknown>).type === WIREFRAME_ANNOTATE_CANCELLED_TYPE,
  );
}

export function formatWireframeAnnotation(
  docPath: string,
  picked: WireframePickedElement,
  comment: string,
): string {
  const cleanComment = comment.trim();
  const snippet = picked.text ? ` "${picked.text.slice(0, 60)}${picked.text.length > 60 ? '…' : ''}"` : '';
  return `Regarding \`${docPath}\` (\`${picked.selector}\`${snippet}): ${cleanComment}`;
}
