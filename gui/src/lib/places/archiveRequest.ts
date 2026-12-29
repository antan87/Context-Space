const ARCHIVE_EVENT = 'ctxspace:archive-workspace';

/** Asks to archive a workspace from anywhere. It opens the dialog, which says what happens and asks first. */
export function requestArchive(branchName: string): void {
  window.dispatchEvent(new CustomEvent(ARCHIVE_EVENT, { detail: branchName }));
}

export function onArchiveRequest(listener: (branchName: string) => void): () => void {
  const hear = (event: Event) => listener((event as CustomEvent<string>).detail);
  window.addEventListener(ARCHIVE_EVENT, hear);
  return () => window.removeEventListener(ARCHIVE_EVENT, hear);
}
