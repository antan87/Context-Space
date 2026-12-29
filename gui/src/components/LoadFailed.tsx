import { Button } from '../design/index.js';

/** In place of a part whose code did not arrive, as when the app was updated while its window was open. Only a reload gets the new code. */
export function LoadFailed() {
  return (
    <div role="alert" className="flex flex-wrap items-center justify-between gap-2 py-3 text-xs">
      <p className="text-muted-foreground">This part could not be loaded.</p>
      <Button size="sm" variant="outline" onClick={() => window.location.reload()}>Reload</Button>
    </div>
  );
}
