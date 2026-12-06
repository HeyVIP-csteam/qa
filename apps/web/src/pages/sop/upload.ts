import { api } from '../../lib/api';
import { extractSopText, fileTypeOf, sha256Hex } from '../../lib/sop-extract';

export const MAX_SOP_BYTES = 20 * 1024 * 1024;

/** Extract the text in the browser, create the version (text stored), then upload the original file. */
export async function uploadSopVersion(docId: string, file: File, note: string, onStep: (s: string) => void): Promise<{ id: string; status: string }> {
  const fileType = fileTypeOf(file.name);
  if (!fileType) throw new Error('Only PDF, Word (.docx), Excel (.xlsx) and .txt files are supported.');
  if (file.size > MAX_SOP_BYTES) throw new Error('The file is larger than 20 MB.');
  onStep('Reading the document…');
  const text = await extractSopText(file);
  const chars = text.blocks.reduce((n, b) => n + b.text.length, 0);
  if (chars < 20) {
    throw new Error(
      fileType === 'pdf'
        ? 'No text found in this PDF. It is probably a scanned image; please upload the Word / text version of the SOP.'
        : 'No text found in this file.',
    );
  }
  const sha256 = await sha256Hex(await file.arrayBuffer());
  onStep('Saving the text…');
  const v = await api<{ id: string; status: string; uploadPath: string }>(`/sop/documents/${docId}/versions`, {
    json: { fileName: file.name, fileType, fileSize: file.size, sha256, note: note || undefined, text },
  });
  onStep('Uploading the original file…');
  const res = await fetch(v.uploadPath, {
    method: 'PUT',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/octet-stream', 'x-icx-upload': '1' },
    body: file,
  });
  if (!res.ok) throw new Error(`The text was saved, but the original file could not be uploaded (HTTP ${res.status}). Upload it again from the document page.`);
  return v;
}
