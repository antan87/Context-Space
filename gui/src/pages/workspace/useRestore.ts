import { useState } from 'react';

/** Makes an archived workspace active again. `restore` is missing when the page was not given a way to. */
export function useRestore(workspaceId: string, onRestore: ((workspaceId: string) => Promise<void>) | undefined) {
  const [restoring, setRestoring] = useState(false);
  const restore = onRestore && (async () => {
    setRestoring(true);
    try {
      await onRestore(workspaceId);
    } finally {
      setRestoring(false);
    }
  });
  return { restoring, restore };
}

export type Restore = ReturnType<typeof useRestore>;
