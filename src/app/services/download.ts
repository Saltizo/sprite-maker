/**
 * Browser download helpers (Export ZIP + project JSON save, SPEC §6.4).
 */

/** Trigger a download of `blob` as `fileName` (revokes the URL after). */
export function downloadBlob(blob: Blob, fileName: string): void {
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  // Revoke on a later tick so Safari/Chrome have time to start the download.
  window.setTimeout(() => URL.revokeObjectURL(url), 4000);
}

/** Download a text file (used for the project JSON document). */
export function downloadText(text: string, fileName: string, mime = 'application/json'): void {
  downloadBlob(new Blob([text], { type: mime }), fileName);
}
