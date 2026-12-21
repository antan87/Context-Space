import { FULL_ACCESS_MODES, isEditingMode } from '../../../../src/agent/conversation-types.js';

/** One choice in a permission menu. It says so when choosing it takes editing over from another agent. */
export function ModeOption({ value, label, isWriter, writerAlias }: {
  value: string;
  label: string;
  isWriter: boolean;
  writerAlias?: string;
}) {
  const takesOver = !isWriter && writerAlias && isEditingMode(value);
  const fullAccess = FULL_ACCESS_MODES.has(value);
  if (!takesOver && !fullAccess) return label;
  return (
    <span className="flex flex-col">
      <span>{label}</span>
      {fullAccess && <span className="text-xs text-destructive">Runs commands and changes files without asking</span>}
      {takesOver && <span className="text-xs text-muted-foreground">{writerAlias} becomes read-only</span>}
    </span>
  );
}
