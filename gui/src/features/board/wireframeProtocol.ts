import {
  WIREFRAME_ESCAPE_MESSAGE,
  WIREFRAME_SET_ANNOTATE_TYPE,
  WIREFRAME_SET_FIT_TYPE,
  WIREFRAME_VIEWPORT_WIDTHS,
  formatWireframeAnnotation,
  isWireframeAnnotateCancelled,
  parseWireframeElementPicked,
  type WireframePickedElement,
  type WireframePickedRect,
  type WireframeViewport,
} from '../../../../src/shared/wireframe-protocol.js';

export {
  WIREFRAME_ESCAPE_MESSAGE,
  WIREFRAME_VIEWPORT_WIDTHS,
  formatWireframeAnnotation,
  isWireframeAnnotateCancelled,
  parseWireframeElementPicked,
  type WireframePickedElement,
  type WireframePickedRect,
  type WireframeViewport,
};

export function viewportWidthPx(viewport: WireframeViewport): number | null {
  if (viewport === 'desktop' || viewport === 'tablet' || viewport === 'mobile') {
    return WIREFRAME_VIEWPORT_WIDTHS[viewport];
  }
  return null;
}

export function buildWireframeFrameSrc(viewUrl: string, reloadSeq: number): string {
  const sep = viewUrl.includes('?') ? '&' : '?';
  return reloadSeq > 0 ? `${viewUrl}${sep}frame=1&v=${reloadSeq}` : `${viewUrl}${sep}frame=1`;
}

export function postFitMode(frame: HTMLIFrameElement | null, enabled: boolean): void {
  frame?.contentWindow?.postMessage({ type: WIREFRAME_SET_FIT_TYPE, enabled }, '*');
}

export function postAnnotateMode(frame: HTMLIFrameElement | null, enabled: boolean): void {
  frame?.contentWindow?.postMessage({ type: WIREFRAME_SET_ANNOTATE_TYPE, enabled }, '*');
}
