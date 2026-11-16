import { parseWorkspace, type Workspace } from '@scalphelper/shared';

// Milestone 2a kept the workspace in this browser's localStorage. Since 2b the server keeps it;
// the old copy is read once, imported, and removed (workspaceSync).

export const STORAGE_KEY = 'scalphelper.workspace.v1';

/** The 2a workspace, or null when there is none or it cannot be used. */
export function readV1Workspace(local: Pick<Storage, 'getItem'>): Workspace | null {
  try {
    const text = local.getItem(STORAGE_KEY);
    return text ? parseWorkspace(JSON.parse(text)) : null;
  } catch {
    return null;
  }
}

export function removeV1Workspace(local: Pick<Storage, 'removeItem'>): void {
  try {
    local.removeItem(STORAGE_KEY);
  } catch {
    // Private mode or storage switched off: nothing was there to import either.
  }
}
