import { Alert, AlertAction, AlertDescription, AlertTitle, Button } from '../../design/index.js';
import type { DocumentUploads } from './useDocumentUploads.js';

/** What went wrong with an upload or a save, and the files whose name is taken. */
export function UploadNotices({ uploads, authorWarnings, onDismissWarnings }: {
  uploads: DocumentUploads;
  authorWarnings: readonly string[];
  onDismissWarnings: () => void;
}) {
  const { uploadErrors, uploadConflicts, uploading } = uploads;
  if (!uploadErrors.length && !uploadConflicts.length && !authorWarnings.length) return null;
  return (
    <div className="max-h-[25%] shrink-0 overflow-y-auto px-4 pt-3">
      {authorWarnings.length > 0 && (
        <Alert variant="warning" role="status" data-testid="author-warning-banner" className="mb-4 py-2.5 text-xs">
          <AlertTitle className="text-xs font-semibold leading-4 text-foreground">
            Artifact saved, but author metadata could not be updated
          </AlertTitle>
          <AlertDescription className="gap-0.5 text-xs leading-4 text-foreground">
            {authorWarnings.map((warningMsg, index) => (
              <p key={`${index}-${warningMsg}`}>{warningMsg}</p>
            ))}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => onDismissWarnings()}
            >
              Dismiss
            </Button>
          </AlertAction>
        </Alert>
      )}
      {uploadErrors.length > 0 && (
        <Alert variant="error" role="alert" data-testid="upload-error-banner" className="mb-4 py-2.5 text-xs">
          <AlertTitle className="text-xs font-semibold leading-4 text-foreground">
            Upload could not complete
          </AlertTitle>
          <AlertDescription className="gap-0.5 text-xs leading-4 text-foreground">
            {uploadErrors.map((errMsg, index) => (
              <p key={`${index}-${errMsg}`}>{errMsg}</p>
            ))}
          </AlertDescription>
          <AlertAction>
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => uploads.clearUploadErrors()}
            >
              Dismiss
            </Button>
          </AlertAction>
        </Alert>
      )}

      {uploadConflicts.map((entry) => (
        <Alert key={entry.id} variant="warning" role="alert" data-testid="upload-conflict-banner" className="mb-4 py-2.5 text-xs">
          <AlertDescription className="text-xs leading-4 text-foreground">
            <span>
              <span className="font-mono">{entry.targetPath}</span> already exists. Keep both or skip?
            </span>
          </AlertDescription>
          <AlertAction className="flex-wrap">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={uploading}
              onClick={() => void uploads.keepBoth(entry)}
            >
              Keep both
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={uploading}
              onClick={() => uploads.skipUpload(entry.id)}
            >
              Skip
            </Button>
          </AlertAction>
        </Alert>
      ))}
    </div>
  );
}
