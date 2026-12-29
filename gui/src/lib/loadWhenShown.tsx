// eslint-disable-next-line no-restricted-syntax -- the one place that may: see Awaited below
import { lazy, useState, type ComponentType, type ReactNode } from 'react';
import { createStore, useStore } from './smallStore.js';

interface Options {
  /** Shown while the code is on its way. */
  loading?: ReactNode;
  /** Shown when the code does not arrive. Without it the error goes to the nearest error boundary, and with none the window goes blank. */
  failed?: ReactNode;
  /**
   * True when what is on screen may stay until this part has arrived, as between two pages. It needs a Suspense around
   * it, and a change of screen that is a transition, which the router's are.
   */
  keepScreen?: () => boolean;
}

/**
 * A component whose code loads the first time it is shown, in a chunk of its own.
 *
 * Use this and not React.lazy inside Suspense: once React has drawn a Suspense placeholder, it holds back whatever
 * arrives in the next 300 ms until they have passed. Code comes from the computer itself here and takes about 40 ms, so
 * the Board, Review and every page stood ready and unseen for most of that time.
 */
export function loadWhenShown<P extends object>(load: () => Promise<ComponentType<P>>, { loading = null, failed, keepScreen = () => false }: Options = {}): ComponentType<P> {
  const store = createStore<{ Part: ComponentType<P> | null; failure: { error: unknown } | null }>({ Part: null, failure: null });
  let arrival: Promise<ComponentType<P>> | null = null;
  const arrive = () => {
    if (!arrival) {
      arrival = load();
      arrival.then((Part) => store.patch({ Part }), (error: unknown) => store.patch({ failure: { error } }));
    }
    return arrival;
  };
  // React keeps the screen as it is only for its own lazy parts. No placeholder is drawn then, so nothing is held back.
  const Awaited = lazy(() => arrive().then((Part) => ({ default: Part as ComponentType<object> })));

  return function LoadedPart(props: P) {
    const { Part, failure } = useStore(store);
    // Decided once: drawing the same part in another way would start it afresh.
    const [awaited] = useState(() => !store.get().Part && keepScreen());
    if (awaited) return <Awaited {...props} />;
    if (failure) {
      if (failed !== undefined) return failed;
      // To the nearest error boundary, as a part that fails while it draws.
      throw failure.error;
    }
    if (Part) return <Part {...props} />;
    void arrive();
    return loading;
  };
}
