import { useEffect, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { AppEvent, AppEventKind } from '../../../../src/shared/events.js';
import { appEventBus } from './eventBus.js';

const subscribeConnected = (listener: () => void) => appEventBus.subscribeConnected(listener);
const getConnected = () => appEventBus.connected;

/** Connects the app's single multiplexed EventBus SSE stream while `enabled` is true. */
export function useAppEventBus(enabled: boolean): void {
  const queryClient = useQueryClient();
  useEffect(() => {
    if (!enabled) return;
    return appEventBus.start(queryClient);
  }, [enabled, queryClient]);
}

/** Whether the multiplexed server EventBus SSE stream is currently open. */
export function useEventBusConnected(): boolean {
  return useSyncExternalStore(subscribeConnected, getConnected, () => false);
}

/** Subscribes a React component to one EventBus event kind (for imperative refreshes like WorkroomsPage). */
export function useAppEventSubscription(kind: AppEventKind, onEvent: (event: AppEvent) => void, enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    return appEventBus.subscribeEvent(kind, onEvent);
  }, [kind, onEvent, enabled]);
}
