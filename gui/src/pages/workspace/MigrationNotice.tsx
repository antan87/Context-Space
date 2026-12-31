import { BRAND_NAME, LEGACY_BRAND_NAME } from '../../lib/brand.js';
import { Button } from '../../design/index.js';
import type { Migration } from './useMigration.js';

/** Offers to upgrade a workspace that still has the format of an earlier version. */
export function MigrationNotice({ migration }: { migration: Migration }) {
  if (!migration.needed) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs">
      <span className="text-warning-foreground">
        <strong className="font-semibold">Legacy {LEGACY_BRAND_NAME} workspace.</strong> Upgrade to use the current workspace format.
      </span>
      <Button variant="outline" size="sm" onClick={() => void migration.run()} disabled={migration.running}>
        {migration.running ? 'Upgrading…' : `Migrate to ${BRAND_NAME}`}
      </Button>
    </div>
  );
}
