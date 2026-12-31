import * as path from 'node:path';
import { DATA_INVENTORY } from './data-inventory.js';
import { resolveBrandHomeDir, resolveUserStorePath, resolveWorkspaceFilePathSync } from '../../utils/constants.js';
import { backupsDir, dbFilePath } from '../workspace-db/index.js';

/** Somebody without the part for phones reads nothing about it, since none of it happens there. */
const classesFor = (phones: boolean) => DATA_INVENTORY.filter(({ id }) => phones || id !== 'phones');

export function getDataGuide(workspacePath?: string, phones = false) {
  return {
    classes: classesFor(phones),
    locations: {
      profile: resolveBrandHomeDir(),
      config: resolveUserStorePath('config'),
      projects: resolveUserStorePath('projects'),
      schedules: resolveUserStorePath('schedules'),
      documentDrafts: path.join(resolveBrandHomeDir(), 'document-drafts'),
      ...(workspacePath ? {
        workspace: workspacePath,
        manifest: resolveWorkspaceFilePathSync(workspacePath, 'manifest').path,
        database: dbFilePath(workspacePath),
        backups: backupsDir(workspacePath),
        logs: resolveWorkspaceFilePathSync(workspacePath, 'logsDir').path,
        ledger: resolveWorkspaceFilePathSync(workspacePath, 'chatLedger').path,
      } : {}),
    },
    locationNotice: 'These paths are private to this local view and are excluded from diagnostics. Custom adapters and assistant tools control their own locations. Primary and legacy roots may coexist.',
  };
}

export function renderDataGuide(phones = false): string {
  return '# ContextSpace data and privacy\n\n' + classesFor(phones).map(entry =>
    `## ${entry.title}\n\nOwner: ${entry.owner}\nStorage: ${entry.storage}\nNetwork: ${entry.network}\nRetention: ${entry.retention}\nControls: ${entry.controls}\nRecovery: ${entry.recovery}`,
  ).join('\n\n') + '\n';
}
