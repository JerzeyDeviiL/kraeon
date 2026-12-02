// Save helper used by video download etc: native save dialog in Electron,
// anchor download in browsers.
export async function saveBlobShim(
  name: string,
  data: Uint8Array | Blob,
  filterName: string,
  ext: string,
): Promise<string | null> {
  const bytes = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : data;
  if (window.kraeon?.saveFile) {
    const dir = localStorage.getItem('kraeon.exportDir');
    const r = await window.kraeon.saveFile(name, bytes, filterName, ext, dir ? `${dir}/${name}` : undefined);
    return r.ok ? (r.path ?? name) : null;
  }
  const blob = data instanceof Blob ? data : new Blob([bytes.buffer as ArrayBuffer]);
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  return name;
}
