import { BRAND_NAME, CLI_NAME } from '../lib/brand.js';
import { Button, StartupAura } from '../design/index.js';

export function StartupScreen({ onRetry }: { onRetry?: () => void }) {
  return (
    <main className="grid min-h-dvh place-items-center bg-background p-6 text-center text-foreground">
      <div className="w-full max-w-md text-sm leading-relaxed text-muted-foreground">
        <StartupAura loading={!onRetry} />
        <h1 className="mt-4 mb-1 text-[32px] leading-tight font-semibold tracking-tight text-foreground">{BRAND_NAME}</h1>
        {onRetry ? (
          <>
            <p role="alert">Couldn’t connect to the local server.</p>
            <p>Start it with <code>{CLI_NAME} ui</code>, then try again.</p>
            <Button className="mt-4" onClick={onRetry}>Try again</Button>
          </>
        ) : (
          <p role="status">Connecting to the local server…</p>
        )}
      </div>
    </main>
  );
}
