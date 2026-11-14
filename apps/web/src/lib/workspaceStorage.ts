import { parseWorkspace, type Workspace } from '@scalphelper/shared';

/** Where the workspace is kept between sessions. Milestone 2b swaps in a server-backed one. */
export interface WorkspaceStorage {
  /** The saved workspace, or null when there is none or it cannot be used. */
  load(): Workspace | null;
  save(workspace: Workspace): void;
}

export const STORAGE_KEY = 'scalphelper.workspace.v1';

export const localWorkspaceStorage: WorkspaceStorage = {
  load() {
    try {
      const text = window.localStorage.getItem(STORAGE_KEY);
      return text ? parseWorkspace(JSON.parse(text)) : null;
    } catch {
      return null;
    }
  },
  save(workspace) {
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(workspace));
    } catch {
      // Private mode or a full disk: the workspace still works for this session.
    }
  },
};
