/** Ctrl+` (Cmd+J on a Mac): show or hide the chat beside what is open. One definition for the page and for Review. */
export function isChatToggleKey(event: KeyboardEvent): boolean {
  if (event.repeat || event.isComposing || event.altKey || event.shiftKey) return false;
  return (event.ctrlKey || event.metaKey) && (event.key === '`' || event.code === 'Backquote')
    || (event.metaKey && (event.key.toLowerCase() === 'j' || event.code === 'KeyJ'));
}
