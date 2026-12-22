/**
 * @module utils/lazy
 * Loads a module the first time one of its functions is called, so starting the CLI does not load every command.
 */

type AnyFunction = (...args: never[]) => unknown;
type FunctionNames<M> = { [K in keyof M]: M[K] extends AnyFunction ? K : never }[keyof M];
type Lazy<F> = F extends (...args: infer A) => infer R ? (...args: A) => Promise<Awaited<R>> : never;

/**
 * Stands in for the function `name` of a module that is not loaded yet.
 *
 * @example const statusCommand = lazy(() => import('./commands/status.js'), 'statusCommand');
 */
export function lazy<M extends object, K extends FunctionNames<M>>(load: () => Promise<M>, name: K): Lazy<M[K]> {
  const call = async (...args: unknown[]): Promise<unknown> => {
    const loaded = await load();
    return (loaded[name] as (...args: unknown[]) => unknown)(...args);
  };
  return call as Lazy<M[K]>;
}
