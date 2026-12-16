import { describe, expect, it, vi } from 'vitest';
import { escapeReachesNavigation, focusReturnTarget, navigationAction } from './navigationContract.js';

describe('workspace navigation', () => {
  it('closes the innermost scope even when it has a trail', () => {
    expect(navigationAction('close', { scope: 'inline', canGoBack: true })).toBe('dismiss-inline');
    expect(navigationAction('close', { scope: 'destination', canGoBack: true })).toBe('return-to-conversation');
    expect(navigationAction('close', { scope: 'none' })).toBe('none');
  });

  it('steps back through the existing trail and respects the scope’s behavior at its start', () => {
    expect(navigationAction('back', { scope: 'inline', canGoBack: true })).toBe('step-back');
    expect(navigationAction('back', { scope: 'destination', canGoBack: true, closeWhenBackIsUnavailable: true })).toBe('step-back');
    expect(navigationAction('back', { scope: 'inline' })).toBe('none');
    expect(navigationAction('back', { scope: 'destination', closeWhenBackIsUnavailable: true })).toBe('return-to-conversation');
  });

  it('lets an inner control take Escape and otherwise unwinds the open scope', () => {
    expect(escapeReachesNavigation('Escape', false, true)).toBe(false);
    expect(escapeReachesNavigation('Escape', true, false)).toBe(false);
    expect(escapeReachesNavigation('Enter', false, false)).toBe(false);
    expect(escapeReachesNavigation('Escape', false, false)).toBe(true);
    expect(navigationAction('escape', { scope: 'inline', canGoBack: true })).toBe('step-back');
    expect(navigationAction('escape', { scope: 'inline' })).toBe('dismiss-inline');
    expect(navigationAction('escape', { scope: 'destination' })).toBe('return-to-conversation');
  });
});

describe('workspace focus', () => {
  it('returns to the opener or a visible fallback after navigation', () => {
    const available = (control: string) => control !== 'folded';
    expect(focusReturnTarget('navigation', true, 'opener', 'menu', available)).toBe('opener');
    expect(focusReturnTarget('navigation', true, 'folded', 'menu', available)).toBe('menu');
    expect(focusReturnTarget('navigation', true, null, 'menu', available)).toBe('menu');
    expect(focusReturnTarget('navigation', true, null, 'folded', available)).toBeNull();
  });

  it('leaves focus alone during a background update or when the user has already moved it', () => {
    const available = vi.fn(() => true);
    expect(focusReturnTarget('background', true, 'opener', 'menu', available)).toBeNull();
    expect(focusReturnTarget('navigation', false, 'opener', 'menu', available)).toBeNull();
    expect(available).not.toHaveBeenCalled();
  });
});
