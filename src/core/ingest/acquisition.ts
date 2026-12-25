/**
 * File-acquisition helpers (SPEC §4): drag & drop via DataTransfer items +
 * `webkitGetAsEntry` folder recursion, `showDirectoryPicker()` where
 * available (Chrome/Edge 86+ enhancement only), and classic
 * `<input type="file" multiple>` / `webkitdirectory` file lists.
 *
 * This is the only DOM-facing part of ingest; everything downstream
 * (naming, validation, ZIP) is DOM-free.
 */

import type { FileInput } from './types';

/** Structural type for `webkitGetAsEntry()` results (file or directory). */
export interface EntryLike {
  name: string;
  isFile: boolean;
  isDirectory: boolean;
}

/** A file entry from `webkitGetAsEntry()` (callback-style `file()`). */
export interface FileEntryLike extends EntryLike {
  isFile: true;
  file: (success: (file: File) => void, error?: (err: unknown) => void) => void;
}

/** A directory entry from `webkitGetAsEntry()`. */
export interface DirectoryEntryLike extends EntryLike {
  isDirectory: true;
  readEntries: (
    success: (entries: EntryLike[]) => void,
    error?: (err: unknown) => void,
  ) => void;
}

/** Minimal `DataTransferItem` surface used here (webkit entry + file). */
export interface DataTransferItemLike {
  kind: string;
  getAsFile?: () => File | null;
  webkitGetAsEntry?: () => EntryLike | null;
}

/** Minimal `DataTransfer` surface used here. */
export interface DataTransferLike {
  items?: {
    length: number;
    [index: number]: DataTransferItemLike;
  };
  files?: FileList | File[];
}

/** Promisified `entry.file()` from the webkit file-entry API. */
export function fileFromEntry(entry: FileEntryLike): Promise<File> {
  return new Promise((resolve, reject) => {
    entry.file(resolve, reject);
  });
}

/**
 * Read every entry of a directory entry. WebKit returns at most 100 entries
 * per `readEntries()` call and an empty array to signal completion, so we
 * loop until empty (a known quirk of the API).
 */
export async function readAllEntries(
  dir: DirectoryEntryLike,
): Promise<EntryLike[]> {
  const all: EntryLike[] = [];
  for (;;) {
    const batch = await new Promise<EntryLike[]>((resolve, reject) => {
      dir.readEntries(resolve, reject);
    });
    if (batch.length === 0) return all;
    all.push(...batch);
  }
}

/**
 * Recursively collect files from a webkit entry tree into `FileInput`s.
 * Folder structure becomes the `relativePath` prefix (name prefix per SPEC §4).
 */
export async function collectFromEntryTree(
  entry: EntryLike,
  prefix = '',
): Promise<FileInput[]> {
  if (entry.isFile) {
    const file = await fileFromEntry(entry as FileEntryLike);
    return [{ name: entry.name, relativePath: `${prefix}${entry.name}`, blob: file }];
  }
  if (entry.isDirectory) {
    const children = await readAllEntries(entry as DirectoryEntryLike);
    const nested = await Promise.all(
      children.map((child) => collectFromEntryTree(child, `${prefix}${entry.name}/`)),
    );
    return nested.flat();
  }
  return [];
}

/**
 * Extract files/folders from a drop event's `DataTransfer`. Uses
 * `webkitGetAsEntry` for folder recursion and falls back to `getAsFile()` /
 * `dt.files` where entries are unavailable.
 */
export async function collectEntriesFromDataTransfer(
  dt: DataTransferLike,
): Promise<FileInput[]> {
  const out: FileInput[] = [];
  const items = dt.items;

  if (items) {
    for (let i = 0; i < items.length; i += 1) {
      const item = items[i];
      const entry = item.webkitGetAsEntry?.();
      if (entry) {
        out.push(...(await collectFromEntryTree(entry)));
        continue;
      }
      const file = item.getAsFile?.();
      if (file) out.push({ name: file.name, blob: file });
    }
  }

  if (out.length === 0 && dt.files) {
    for (const file of Array.from(dt.files)) {
      out.push({
        name: file.name,
        relativePath:
          (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
        blob: file,
      });
    }
  }

  return out;
}

/** Is the File System Access API `showDirectoryPicker()` available? */
export function directoryPickerSupported(
  globalObj: unknown = globalThis,
): boolean {
  return (
    typeof globalObj === 'object' &&
    globalObj !== null &&
    'showDirectoryPicker' in globalObj
  );
}

/**
 * Minimal structural view of a File System Access directory handle. This
 * TS lib version does not type `values()`/`entries()` on
 * FileSystemDirectoryHandle, so we accept both iteration shapes and cast
 * at the single boundary instead of leaking `any` through the codebase.
 */
interface DirectoryHandleLike {
  kind: string;
  name: string;
  values?: () => AsyncIterable<unknown>;
  entries?: () => AsyncIterable<[string, unknown]>;
  getFile?: () => Promise<File>;
}

/** Recursively list files under a File System Access directory handle. */
export async function filesFromDirectoryHandle(
  dir: FileSystemDirectoryHandle,
  prefix = '',
): Promise<FileInput[]> {
  const out: FileInput[] = [];
  const like = dir as unknown as DirectoryHandleLike;
  const iterable = like.values?.() ?? like.entries?.();
  if (!iterable) return out;

  for await (const item of iterable) {
    // entries() yields [name, handle] pairs; values() yields handles.
    const pair = Array.isArray(item) ? (item as [string, unknown]) : null;
    const handle = (pair ? pair[1] : item) as unknown as DirectoryHandleLike;
    const name = pair ? pair[0] : handle.name;

    if (handle.kind === 'file') {
      if (!handle.getFile) continue;
      const file = await handle.getFile();
      out.push({ name: file.name, relativePath: `${prefix}${name}`, blob: file });
    } else {
      out.push(
        ...(await filesFromDirectoryHandle(
          handle as unknown as FileSystemDirectoryHandle,
          `${prefix}${name}/`,
        )),
      );
    }
  }
  return out;
}

/**
 * Folder picker via `showDirectoryPicker()` (Chrome/Edge 86+ enhancement,
 * SPEC §4). Returns an empty array when the user cancels; throws only for
 * genuine API failures. Never the only acquisition path.
 */
export async function pickDirectoryFiles(): Promise<FileInput[]> {
  const picker = (
    globalThis as {
      showDirectoryPicker?: () => Promise<FileSystemDirectoryHandle>;
    }
  ).showDirectoryPicker;
  if (!picker) return [];

  let handle: FileSystemDirectoryHandle;
  try {
    handle = await picker.call(globalThis);
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') return [];
    throw err;
  }
  return filesFromDirectoryHandle(handle);
}

/** Convert a classic `<input type="file">` FileList into `FileInput`s. */
export function fileInputsFromFileList(
  files: FileList | readonly File[],
): FileInput[] {
  return Array.from(files).map((file) => ({
    name: file.name,
    relativePath:
      (file as File & { webkitRelativePath?: string }).webkitRelativePath || undefined,
    blob: file,
  }));
}