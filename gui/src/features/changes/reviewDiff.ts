/** A single read supplies both the displayed diff and the revision used by draft anchors. */
export async function prepareReviewDiff<T extends { diff: string }>(data: T, signal: AbortSignal) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(data.diff));
  if (signal.aborted) return null;
  const revision = Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return { data, revision };
}
