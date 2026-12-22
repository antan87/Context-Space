import { FULL_ACCESS_MODES } from '../../../../src/agent/conversation-types.js';

/** One choice in a permission menu. It warns when the agent would no longer ask for anything. */
export function ModeOption({ value, label }: { value: string; label: string }) {
  if (!FULL_ACCESS_MODES.has(value)) return label;
  return (
    <span className="flex flex-col">
      <span>{label}</span>
      <span className="text-xs text-destructive">Runs commands and changes files without asking</span>
    </span>
  );
}
