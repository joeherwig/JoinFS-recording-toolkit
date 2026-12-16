// File System Access API wrappers, with <input type=file>/Blob-download fallback for browsers
// that don't support it (Firefox/Safari) - see PLAN.md/REQUIREMENTS.md "File I/O".

export const hasFileSystemAccess = typeof window !== 'undefined' && 'showOpenFilePicker' in window;

const RECORDING_FILE = { description: 'JoinFS recording', mime: 'application/octet-stream', extension: '.jfs2' };

/**
 * Opens a file picker for the given extensions (the formats registry's importable ones, e.g. ['.jfs2', '.jfs', '.gpx']);
 * returns [{ file, handle }] (handle is null in the fallback path).
 */
export async function pickFilesToOpen(extensions = ['.jfs2', '.jfs', '.gpx']) {
  if (hasFileSystemAccess) {
    const handles = await window.showOpenFilePicker({
      multiple: true,
      types: [{ description: 'Recordings and tracks', accept: { 'application/octet-stream': extensions } }],
      excludeAcceptAllOption: false,
    });
    const out = [];
    for (const handle of handles) out.push({ file: await handle.getFile(), handle });
    return out;
  }
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = extensions.join(',');
    input.multiple = true;
    input.addEventListener('change', () => {
      resolve(Array.from(input.files || []).map((file) => ({ file, handle: null })));
    }, { once: true });
    input.click();
  });
}

export const KML_FILE = { description: 'KML (Google Earth, My Maps)', mime: 'application/vnd.google-earth.kml+xml', extension: '.kml' };

/**
 * Saves a file, by default a .jfs2 recording. `makeBytes()` resolves to the file's bytes. If the File System Access API is available, the
 * save location is asked for first (the picker needs a fresh user gesture, which a long export would use up); an
 * existing file is only touched once the bytes are ready. Otherwise triggers a browser download via a Blob URL.
 */
export async function saveRecordingFile(makeBytes, suggestedName = 'project.jfs2', fileType = RECORDING_FILE) {
  if (hasFileSystemAccess) {
    const types = [{ description: fileType.description, accept: { [fileType.mime]: [fileType.extension] } }];
    const handle = await window.showSaveFilePicker({ suggestedName, types });
    const bytes = await makeBytes();
    const writable = await handle.createWritable();
    await writable.write(bytes);
    await writable.close();
    return { savedVia: 'fsAccess', handle };
  }
  const blob = new Blob([await makeBytes()], { type: fileType.mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = suggestedName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
  return { savedVia: 'download' };
}
