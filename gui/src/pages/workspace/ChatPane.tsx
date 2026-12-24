import { Button } from '../../design/index.js';
import { ChatDockSlot } from '../../features/chat/ChatDockSlot.js';
import { reopenParkedCodeWindow, useCodeWindowParked } from '../../features/workspace-shell/openRequests.js';

/** The chat's place on the page. The chat itself is not drawn here: it lives above the router and sits over this box, so it stays alive. */
export function ChatPane({ workspaceId, beside, noRoomForReview }: {
  workspaceId: string;
  /** Another part is open next to it. */
  beside: boolean;
  /** The chat has the page because Review does not fit next to it. */
  noRoomForReview: boolean;
}) {
  const reviewWaits = useCodeWindowParked(workspaceId) && noRoomForReview;
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col" style={{ flex: beside ? '1 1 0%' : '1 1 100%' }}>
      {/* Review waits, one press away. */}
      {reviewWaits && (
        <div data-testid="review-parked" className="flex shrink-0 items-center gap-2 border-b border-border bg-muted/30 px-3 py-1.5 text-xs">
          <span className="min-w-0 flex-1 truncate text-muted-foreground">Review is open, with your file and place kept</span>
          <Button size="sm" variant="outline" className="shrink-0" onClick={() => reopenParkedCodeWindow(workspaceId)}>Show Review</Button>
        </div>
      )}
      <div className="min-h-0 flex-1"><ChatDockSlot /></div>
    </div>
  );
}
