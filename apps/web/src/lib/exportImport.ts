import { validateWorkspaceFile, type WorkspaceFile } from '@scalphelper/shared';

const pad = (n: number) => String(n).padStart(2, '0');

/** scalphelper-workspace-2026-11-16.json, by the local date. */
export function exportFileName(now: Date): string {
  return `scalphelper-workspace-${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}.json`;
}

export function exportText(file: WorkspaceFile): string {
  return JSON.stringify(file, null, 2);
}

/** Checks an imported file exactly like a PUT. Unknown symbols and indicator ids are kept. */
export function readImport(text: string): { ok: true; file: WorkspaceFile } | { ok: false; error: string } {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return { ok: false, error: 'Not a JSON file' };
  }
  return validateWorkspaceFile(raw);
}

/** Saves `text` as a download named `name`. */
export function downloadText(name: string, text: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
