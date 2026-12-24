import fs from 'node:fs/promises';
import path from 'node:path';

// Text out of common document types, for reading, summarising and extracting.

export const TEXT_EXT = new Set(['txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'xml', 'html', 'htm', 'log', 'yml', 'yaml', 'ini', 'cfg', 'conf', 'js', 'jsx', 'ts', 'tsx', 'py', 'java', 'kt', 'kts', 'gradle', 'c', 'cpp', 'h', 'cs', 'go', 'rs', 'rb', 'php', 'sh', 'bat', 'ps1', 'sql', 'css', 'scss', 'vue', 'svelte', 'swift', 'dart', 'toml', 'properties', 'srt', 'rtf', 'eml']);
export const DOC_EXT = new Set(['pdf', 'docx']);

export const extOf = (p) => path.extname(String(p)).slice(1).toLowerCase();
export const canRead = (p) => TEXT_EXT.has(extOf(p)) || DOC_EXT.has(extOf(p));

/** Plain text of a file, up to max characters. Throws for types it cannot read. */
export async function extractText(file, max = 200_000) {
  const ext = extOf(file);
  let text;
  if (ext === 'pdf') {
    const { extractText: pdfText, getDocumentProxy } = await import('unpdf');
    const pdf = await getDocumentProxy(new Uint8Array(await fs.readFile(file)));
    const { text: t } = await pdfText(pdf, { mergePages: true });
    text = String(t || '');
    if (!text.trim()) text = '(This PDF has no text layer; it is probably a scan or image.)';
  } else if (ext === 'docx') {
    const mammoth = (await import('mammoth')).default;
    text = (await mammoth.extractRawText({ path: file })).value;
  } else if (TEXT_EXT.has(ext) || !ext) {
    const buf = await fs.readFile(file);
    if (buf.subarray(0, 4000).includes(0)) throw new Error(`${path.basename(file)} is not a text file.`);
    text = buf.toString('utf8');
    if (ext === 'html' || ext === 'htm') text = text.replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/[ \t]+/g, ' ');
  } else {
    throw new Error(`Ghost cannot read .${ext} files as text.`);
  }
  text = text.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  return { text: text.slice(0, max), truncated: text.length > max, length: text.length };
}
