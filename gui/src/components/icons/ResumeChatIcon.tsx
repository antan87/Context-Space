/**
 * Resume in chat: a speech bubble with a play mark, "carry on with this conversation". Drawn in lucide's line style
 * so it sits with the other icons. Inside a `group`, the play mark steps forward on hover.
 */
export function ResumeChatIcon({ size = 16, className }: { size?: number; className?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2}
      strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true">
      <path d="M7.9 20A9 9 0 1 0 4 16.1L2 22Z" />
      <path d="M9.6 8.1v7.8l6.1-3.9Z" fill="currentColor" stroke="none"
        className="transition-transform duration-150 ease-out group-hover:translate-x-px motion-reduce:transition-none" />
    </svg>
  );
}
