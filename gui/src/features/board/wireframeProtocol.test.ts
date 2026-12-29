import { describe, expect, it, vi } from 'vitest';
import {
  WIREFRAME_ANNOTATE_CANCELLED_TYPE,
  WIREFRAME_ELEMENT_PICKED_TYPE,
  WIREFRAME_SET_ANNOTATE_TYPE,
  WIREFRAME_SET_FIT_TYPE,
} from '../../../../src/shared/wireframe-protocol.js';
import {
  buildWireframeFrameSrc,
  formatWireframeAnnotation,
  isWireframeAnnotateCancelled,
  parseWireframeElementPicked,
  postAnnotateMode,
  postFitMode,
  viewportWidthPx,
} from './wireframeProtocol.js';

describe('wireframeProtocol', () => {
  it('parses valid picked element messages and sanitizes text/selector', () => {
    expect(parseWireframeElementPicked({
      type: WIREFRAME_ELEMENT_PICKED_TYPE,
      selector: '  button.cta-upgrade\nprimary  ',
      tag: 'BUTTON',
      text: 'Start\tfree\ntrial',
      rect: { x: 10.4, y: 20.6, width: 120.2, height: -5 },
    })).toEqual({
      selector: 'button.cta-upgrade primary',
      tag: 'button',
      text: 'Start free trial',
      rect: { x: 10, y: 21, width: 120, height: 0 },
    });
  });

  it('rejects malformed picked element messages', () => {
    expect(parseWireframeElementPicked(null)).toBeNull();
    expect(parseWireframeElementPicked({ type: 'other', selector: 'div' })).toBeNull();
    expect(parseWireframeElementPicked({ type: WIREFRAME_ELEMENT_PICKED_TYPE, selector: '   ' })).toBeNull();
  });

  it('detects cancel messages', () => {
    expect(isWireframeAnnotateCancelled({ type: WIREFRAME_ANNOTATE_CANCELLED_TYPE })).toBe(true);
    expect(isWireframeAnnotateCancelled({ type: 'other' })).toBe(false);
    expect(isWireframeAnnotateCancelled(null)).toBe(false);
  });

  it('formats annotation messages for Chat', () => {
    expect(formatWireframeAnnotation('design/pricing.html', {
      selector: 'button.cta',
      tag: 'button',
      text: 'Start free trial',
      rect: { x: 0, y: 0, width: 100, height: 32 },
    }, '  Make this outline style  ')).toBe(
      'Regarding `design/pricing.html` (`button.cta` "Start free trial"): Make this outline style',
    );
    expect(formatWireframeAnnotation('design/pricing.html', {
      selector: 'section.hero',
      tag: 'section',
      text: '',
      rect: { x: 0, y: 0, width: 100, height: 32 },
    }, 'Tighten padding')).toBe('Regarding `design/pricing.html` (`section.hero`): Tighten padding');
  });

  it('maps viewports, frame URLs, and posts messages to iframe contentWindow', () => {
    expect(viewportWidthPx('fit')).toBeNull();
    expect(viewportWidthPx('100%')).toBeNull();
    expect(viewportWidthPx('desktop')).toBe(1280);
    expect(viewportWidthPx('tablet')).toBe(768);
    expect(viewportWidthPx('mobile')).toBe(390);
    expect(buildWireframeFrameSrc('/view/tok/a.html', 0)).toBe('/view/tok/a.html?frame=1');
    expect(buildWireframeFrameSrc('/view/tok/a.html', 3)).toBe('/view/tok/a.html?frame=1&v=3');

    const postMessage = vi.fn();
    const fakeFrame = { contentWindow: { postMessage } } as unknown as HTMLIFrameElement;
    postFitMode(fakeFrame, false);
    postAnnotateMode(fakeFrame, true);
    expect(postMessage).toHaveBeenNthCalledWith(1, { type: WIREFRAME_SET_FIT_TYPE, enabled: false }, '*');
    expect(postMessage).toHaveBeenNthCalledWith(2, { type: WIREFRAME_SET_ANNOTATE_TYPE, enabled: true }, '*');
    postFitMode(null, true);
  });
});
