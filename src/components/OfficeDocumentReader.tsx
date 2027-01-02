import React, { useEffect, useState } from 'react';
import JSZip from 'jszip';
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Download,
  FileSpreadsheet,
  FileText,
  Loader2,
  Presentation,
  RefreshCw,
} from 'lucide-react';
import { naturalCompare } from '../utils/format';
import { fetchWithProxyFallback } from '../utils/proxyFallback';

interface OfficeDocumentReaderProps {
  inlineUrl: string;
  downloadUrl: string;
  fileName: string;
  kind: 'office' | 'epub';
  allowDownloads?: boolean;
}

type DocBlock =
  | { type: 'heading'; level: number; text: string }
  | { type: 'paragraph'; text: string }
  | { type: 'listItem'; text: string }
  | { type: 'table'; rows: string[][] };

interface SheetData {
  name: string;
  rows: string[][];
}

interface SlideData {
  number: number;
  title: string;
  items: string[];
}

interface EpubChapter {
  title: string;
  blocks: DocBlock[];
}

type ParsedDocument =
  | { mode: 'docx'; blocks: DocBlock[] }
  | { mode: 'xlsx'; sheets: SheetData[] }
  | { mode: 'pptx'; slides: SlideData[] }
  | { mode: 'epub'; bookTitle: string; chapters: EpubChapter[] };

const MAX_XML_ENTRY_BYTES = 12 * 1024 * 1024;
const MAX_SHEET_ROWS = 400;
const MAX_SHEET_COLS = 40;

function getExt(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  return idx === -1 ? '' : fileName.slice(idx).toLowerCase();
}

function columnIndexFromRef(ref: string): number {
  const letters = ref.replace(/[^A-Za-z]/g, '').toUpperCase();
  let col = 0;
  for (let i = 0; i < letters.length; i++) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, col - 1);
}

function columnLabel(index: number): string {
  let n = index + 1;
  let label = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    label = String.fromCharCode(65 + rem) + label;
    n = Math.floor((n - 1) / 26);
  }
  return label;
}

function getElementsByLocalName(parent: Document | Element, localName: string): Element[] {
  const nodes = parent.getElementsByTagName('*');
  const result: Element[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i];
    if (el.localName === localName) {
      result.push(el);
    }
  }
  return result;
}

function getDirectChildElements(parent: Element): Element[] {
  const result: Element[] = [];
  for (let i = 0; i < parent.children.length; i++) {
    result.push(parent.children[i]);
  }
  return result;
}

function parseXml(xmlText: string): Document {
  const parser = new DOMParser();
  return parser.parseFromString(xmlText, 'application/xml');
}

async function readZipTextSafe(zip: JSZip, entryPath: string): Promise<string | null> {
  const entry = zip.file(entryPath);
  if (!entry) return null;
  const bytes = await entry.async('uint8array');
  if (bytes.byteLength > MAX_XML_ENTRY_BYTES) {
    throw new Error('Document interne trop volumineux pour l’aperçu direct.');
  }
  return new TextDecoder('utf-8').decode(bytes);
}

function extractTextFromElement(el: Element, textTag: string): string {
  const parts: string[] = [];
  const walker = (node: Element) => {
    if (node.localName === 'tab') {
      parts.push('  ');
      return;
    }
    if (node.localName === 'br' || node.localName === 'cr') {
      parts.push('\n');
      return;
    }
    if (node.localName === textTag) {
      parts.push(node.textContent || '');
      return;
    }
    for (let i = 0; i < node.children.length; i++) {
      walker(node.children[i]);
    }
  };
  walker(el);
  return parts.join('').replace(/\s+\n/g, '\n').trim();
}

async function parseDocx(zip: JSZip): Promise<ParsedDocument> {
  const xml = await readZipTextSafe(zip, 'word/document.xml');
  if (!xml) {
    throw new Error('Contenu DOCX introuvable dans cette archive.');
  }
  const doc = parseXml(xml);
  const body = getElementsByLocalName(doc, 'body')[0];
  if (!body) {
    throw new Error('Structure DOCX invalide.');
  }

  const blocks: DocBlock[] = [];
  for (const child of getDirectChildElements(body)) {
    if (child.localName === 'p') {
      const text = extractTextFromElement(child, 't');
      if (!text) continue;

      const pStyleEl = getElementsByLocalName(child, 'pStyle')[0];
      const styleVal = (pStyleEl?.getAttribute('w:val') || pStyleEl?.getAttribute('val') || '').toLowerCase();
      const numPr = getElementsByLocalName(child, 'numPr')[0];

      if (styleVal === 'title') {
        blocks.push({ type: 'heading', level: 1, text });
      } else if (styleVal === 'subtitle') {
        blocks.push({ type: 'heading', level: 2, text });
      } else if (/^heading(\d)$/.test(styleVal)) {
        const level = Math.min(4, Number(styleVal.replace('heading', '')) || 2);
        blocks.push({ type: 'heading', level, text });
      } else if (numPr) {
        blocks.push({ type: 'listItem', text });
      } else {
        blocks.push({ type: 'paragraph', text });
      }
    } else if (child.localName === 'tbl') {
      const rows: string[][] = [];
      for (const tr of getDirectChildElements(child)) {
        if (tr.localName !== 'tr') continue;
        const row: string[] = [];
        for (const tc of getDirectChildElements(tr)) {
          if (tc.localName !== 'tc') continue;
          const cellTexts = getDirectChildElements(tc)
            .filter((el) => el.localName === 'p')
            .map((p) => extractTextFromElement(p, 't'))
            .filter(Boolean);
          row.push(cellTexts.join(' / '));
        }
        if (row.some(Boolean)) rows.push(row);
      }
      if (rows.length > 0) {
        blocks.push({ type: 'table', rows });
      }
    }
  }

  return { mode: 'docx', blocks };
}

async function parseOdt(zip: JSZip): Promise<ParsedDocument> {
  const xml = await readZipTextSafe(zip, 'content.xml');
  if (!xml) {
    throw new Error('Contenu ODT introuvable.');
  }
  const doc = parseXml(xml);
  const textRoot = getElementsByLocalName(doc, 'text')[0];
  if (!textRoot) throw new Error('Structure ODT invalide.');

  const blocks: DocBlock[] = [];
  for (const child of getDirectChildElements(textRoot)) {
    if (child.localName === 'h') {
      const text = (child.textContent || '').trim();
      const levelAttr = Number(
        child.getAttribute('text:outline-level') || child.getAttribute('outline-level') || 2,
      );
      if (text) blocks.push({ type: 'heading', level: Math.min(4, Math.max(1, levelAttr)), text });
    } else if (child.localName === 'p') {
      const text = (child.textContent || '').trim();
      if (text) blocks.push({ type: 'paragraph', text });
    } else if (child.localName === 'list') {
      for (const li of getElementsByLocalName(child, 'list-item')) {
        const text = (li.textContent || '').trim();
        if (text) blocks.push({ type: 'listItem', text });
      }
    } else if (child.localName === 'table') {
      const rows: string[][] = [];
      for (const tr of getDirectChildElements(child)) {
        if (tr.localName !== 'table-row') continue;
        const row = getDirectChildElements(tr)
          .filter((tc) => tc.localName === 'table-cell')
          .map((tc) => (tc.textContent || '').trim());
        if (row.some(Boolean)) rows.push(row);
      }
      if (rows.length > 0) blocks.push({ type: 'table', rows });
    }
  }

  return { mode: 'docx', blocks };
}

async function parseXlsx(zip: JSZip): Promise<ParsedDocument> {
  const sharedStrings: string[] = [];
  const sharedXml = await readZipTextSafe(zip, 'xl/sharedStrings.xml');
  if (sharedXml) {
    const sDoc = parseXml(sharedXml);
    for (const si of getElementsByLocalName(sDoc, 'si')) {
      const texts = getElementsByLocalName(si, 't').map((t) => t.textContent || '');
      sharedStrings.push(texts.join(''));
    }
  }

  const sheetEntries: Array<{ name: string; path: string }> = [];
  const wbXml = await readZipTextSafe(zip, 'xl/workbook.xml');
  const relsXml = await readZipTextSafe(zip, 'xl/_rels/workbook.xml.rels');

  if (wbXml && relsXml) {
    const relMap = new Map<string, string>();
    const relDoc = parseXml(relsXml);
    for (const rel of getElementsByLocalName(relDoc, 'Relationship')) {
      const id = rel.getAttribute('Id') || '';
      let target = rel.getAttribute('Target') || '';
      if (id && target) {
        target = target.replace(/^\/+/, '');
        if (!target.startsWith('xl/')) {
          target = `xl/${target}`;
        }
        relMap.set(id, target);
      }
    }

    const wbDoc = parseXml(wbXml);
    for (const sheetEl of getElementsByLocalName(wbDoc, 'sheet')) {
      const name = sheetEl.getAttribute('name') || 'Feuille';
      const rId =
        sheetEl.getAttribute('r:id') ||
        sheetEl.getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
          'id',
        ) ||
        '';
      const target = relMap.get(rId);
      if (target && zip.file(target)) {
        sheetEntries.push({ name, path: target });
      }
    }
  }

  if (sheetEntries.length === 0) {
    const fallbackPaths = Object.keys(zip.files)
      .filter((p) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(p))
      .sort(naturalCompare);
    fallbackPaths.forEach((p, idx) => {
      sheetEntries.push({ name: `Feuille ${idx + 1}`, path: p });
    });
  }

  const sheets: SheetData[] = [];
  for (const info of sheetEntries) {
    const sheetXml = await readZipTextSafe(zip, info.path);
    if (!sheetXml) continue;
    const sDoc = parseXml(sheetXml);
    const rows: string[][] = [];
    let maxCol = 0;

    for (const rowEl of getElementsByLocalName(sDoc, 'row')) {
      if (rows.length >= MAX_SHEET_ROWS) break;
      const rowCells: string[] = [];
      let nextCol = 0;

      for (const cEl of getDirectChildElements(rowEl)) {
        if (cEl.localName !== 'c') continue;
        const ref = cEl.getAttribute('r') || '';
        const colIdx = ref ? columnIndexFromRef(ref) : nextCol;
        nextCol = colIdx + 1;
        if (colIdx >= MAX_SHEET_COLS) continue;

        const cellType = cEl.getAttribute('t') || '';
        let val = '';
        if (cellType === 'inlineStr') {
          val = getElementsByLocalName(cEl, 't')
            .map((t) => t.textContent || '')
            .join('');
        } else {
          const vEl = getElementsByLocalName(cEl, 'v')[0];
          const rawVal = vEl?.textContent || '';
          if (cellType === 's') {
            const idx = Number(rawVal);
            val = Number.isInteger(idx) && sharedStrings[idx] !== undefined ? sharedStrings[idx] : rawVal;
          } else if (cellType === 'b') {
            val = rawVal === '1' ? 'VRAI' : 'FAUX';
          } else {
            val = rawVal;
          }
        }
        rowCells[colIdx] = val;
        if (colIdx + 1 > maxCol) maxCol = colIdx + 1;
      }

      if (rowCells.some((c) => c !== undefined && c !== '')) {
        rows.push(rowCells);
      }
    }

    const normalized = rows.map((r) =>
      Array.from({ length: Math.min(maxCol, MAX_SHEET_COLS) }, (_, idx) => r[idx] ?? ''),
    );
    sheets.push({ name: info.name, rows: normalized });
  }

  return { mode: 'xlsx', sheets };
}

async function parseOds(zip: JSZip): Promise<ParsedDocument> {
  const xml = await readZipTextSafe(zip, 'content.xml');
  if (!xml) throw new Error('Contenu ODS introuvable.');
  const doc = parseXml(xml);
  const tables = getElementsByLocalName(doc, 'table');
  const sheets: SheetData[] = [];

  tables.forEach((tbl, idx) => {
    const name = tbl.getAttribute('table:name') || tbl.getAttribute('name') || `Feuille ${idx + 1}`;
    const rows: string[][] = [];
    let maxCol = 0;

    for (const tr of getDirectChildElements(tbl)) {
      if (tr.localName !== 'table-row' || rows.length >= MAX_SHEET_ROWS) continue;
      const row: string[] = [];
      for (const tc of getDirectChildElements(tr)) {
        if (tc.localName !== 'table-cell') continue;
        const repeat = Math.min(
          20,
          Number(tc.getAttribute('table:number-columns-repeated') || tc.getAttribute('number-columns-repeated') || 1),
        );
        const text = (tc.textContent || '').trim();
        for (let r = 0; r < repeat && row.length < MAX_SHEET_COLS; r++) {
          row.push(text);
        }
      }
      while (row.length > 0 && !row[row.length - 1]) row.pop();
      if (row.length > 0) {
        rows.push(row);
        if (row.length > maxCol) maxCol = row.length;
      }
    }

    if (rows.length > 0) {
      sheets.push({
        name,
        rows: rows.map((r) => Array.from({ length: maxCol }, (_, i) => r[i] ?? '')),
      });
    }
  });

  return { mode: 'xlsx', sheets };
}

async function parsePptx(zip: JSZip): Promise<ParsedDocument> {
  const slidePaths = Object.keys(zip.files)
    .filter((p) => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    .sort(naturalCompare);

  const slides: SlideData[] = [];
  for (let i = 0; i < slidePaths.length; i++) {
    const xml = await readZipTextSafe(zip, slidePaths[i]);
    if (!xml) continue;
    const doc = parseXml(xml);
    const items: string[] = [];
    for (const pEl of getElementsByLocalName(doc, 'p')) {
      const text = extractTextFromElement(pEl, 't');
      if (text) items.push(text);
    }
    const title = items[0] || `Diapositive ${i + 1}`;
    slides.push({
      number: i + 1,
      title,
      items: items.slice(1),
    });
  }

  return { mode: 'pptx', slides };
}

async function parseOdp(zip: JSZip): Promise<ParsedDocument> {
  const xml = await readZipTextSafe(zip, 'content.xml');
  if (!xml) throw new Error('Contenu ODP introuvable.');
  const doc = parseXml(xml);
  const pages = getElementsByLocalName(doc, 'page');
  const slides: SlideData[] = [];

  pages.forEach((page, idx) => {
    const items = getElementsByLocalName(page, 'p')
      .map((p) => (p.textContent || '').trim())
      .filter(Boolean);
    slides.push({
      number: idx + 1,
      title: items[0] || `Diapositive ${idx + 1}`,
      items: items.slice(1),
    });
  });

  return { mode: 'pptx', slides };
}

function resolveZipRelativePath(baseFilePath: string, relativeHref: string): string {
  const cleanHref = relativeHref.split('#')[0].split('?')[0];
  const baseParts = baseFilePath.split('/').slice(0, -1);
  for (const part of cleanHref.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') baseParts.pop();
    else baseParts.push(part);
  }
  return baseParts.join('/');
}

async function parseEpub(zip: JSZip, fallbackTitle: string): Promise<ParsedDocument> {
  const containerXml = await readZipTextSafe(zip, 'META-INF/container.xml');
  if (!containerXml) {
    throw new Error('Archive EPUB invalide (container.xml manquant).');
  }
  const containerDoc = parseXml(containerXml);
  const rootfile = getElementsByLocalName(containerDoc, 'rootfile')[0];
  const opfPath = rootfile?.getAttribute('full-path');
  if (!opfPath) {
    throw new Error('Fichier OPF introuvable dans cet EPUB.');
  }

  const opfXml = await readZipTextSafe(zip, opfPath);
  if (!opfXml) throw new Error('Métadonnées OPF illisibles.');
  const opfDoc = parseXml(opfXml);

  const titleEl = getElementsByLocalName(opfDoc, 'title')[0];
  const bookTitle = (titleEl?.textContent || fallbackTitle).trim();

  const manifest = new Map<string, string>();
  for (const item of getElementsByLocalName(opfDoc, 'item')) {
    const id = item.getAttribute('id') || '';
    const href = item.getAttribute('href') || '';
    const mediaType = item.getAttribute('media-type') || '';
    if (id && href && /html|xml/i.test(mediaType)) {
      manifest.set(id, resolveZipRelativePath(opfPath, href));
    }
  }

  const spineIds = getElementsByLocalName(opfDoc, 'itemref')
    .map((el) => el.getAttribute('idref') || '')
    .filter(Boolean);

  const chapters: EpubChapter[] = [];
  for (let i = 0; i < spineIds.length && chapters.length < 150; i++) {
    const chapterPath = manifest.get(spineIds[i]);
    if (!chapterPath) continue;
    const rawHtml = await readZipTextSafe(zip, chapterPath);
    if (!rawHtml) continue;

    // Parse chapter safely via DOMParser and extract text-only JSX blocks (never injected as HTML)
    const parsed = new DOMParser().parseFromString(rawHtml, 'text/html');
    const blocks: DocBlock[] = [];
    let chapterTitle = `Chapitre ${chapters.length + 1}`;

    const walker = (node: Element) => {
      const tag = node.tagName.toLowerCase();
      if (tag === 'script' || tag === 'style' || tag === 'noscript') return;
      if (/^h[1-4]$/.test(tag)) {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) {
          if (blocks.length === 0) chapterTitle = text;
          blocks.push({ type: 'heading', level: Number(tag[1]), text });
        }
        return;
      }
      if (tag === 'p' || tag === 'blockquote') {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) blocks.push({ type: 'paragraph', text });
        return;
      }
      if (tag === 'li') {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (text) blocks.push({ type: 'listItem', text });
        return;
      }
      for (let c = 0; c < node.children.length; c++) {
        walker(node.children[c]);
      }
    };

    if (parsed.body) {
      walker(parsed.body);
      if (blocks.length === 0) {
        const fallbackText = (parsed.body.textContent || '').replace(/\s+/g, ' ').trim();
        if (fallbackText) blocks.push({ type: 'paragraph', text: fallbackText });
      }
    }

    if (blocks.length > 0) {
      chapters.push({ title: chapterTitle.slice(0, 80), blocks });
    }
  }

  return { mode: 'epub', bookTitle, chapters };
}

function getHttpErrorMessage(status: number): string {
  if (status === 403) {
    return 'Lecture refusée par le stockage cloud (vérifiez les droits de lecture sur Tigris).';
  }
  if (status === 404) {
    return 'Fichier introuvable sur le stockage cloud.';
  }
  if (status === 503) {
    return 'Quota de téléchargement du stockage cloud temporairement atteint.';
  }
  if (status >= 500) {
    return `Le serveur ou le stockage cloud n’a pas répondu (HTTP ${status}).`;
  }
  return `Impossible de charger ce document (HTTP ${status}).`;
}

export const OfficeDocumentReader: React.FC<OfficeDocumentReaderProps> = ({
  inlineUrl,
  downloadUrl,
  fileName,
  kind,
  allowDownloads = true,
}) => {
  const [parsed, setParsed] = useState<ParsedDocument | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [activeSheet, setActiveSheet] = useState(0);
  const [activeChapter, setActiveChapter] = useState(0);
  const [retryToken, setRetryToken] = useState(0);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setParsed(null);
    setActiveSheet(0);
    setActiveChapter(0);

    fetchWithProxyFallback(inlineUrl, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) {
          throw new Error(getHttpErrorMessage(res.status));
        }
        return res.arrayBuffer();
      })
      .then(async (buffer) => {
        const zip = await JSZip.loadAsync(buffer);
        const ext = getExt(fileName);
        if (kind === 'epub' || ext === '.epub') return parseEpub(zip, fileName);
        if (ext === '.xlsx') return parseXlsx(zip);
        if (ext === '.ods') return parseOds(zip);
        if (ext === '.pptx') return parsePptx(zip);
        if (ext === '.odp') return parseOdp(zip);
        if (ext === '.odt') return parseOdt(zip);
        return parseDocx(zip);
      })
      .then((result) => {
        if (active) setParsed(result);
      })
      .catch((err) => {
        if (!active || (err instanceof Error && err.name === 'AbortError')) return;
        setError(
          err instanceof Error && err.message
            ? err.message
            : 'Impossible de lire ce document directement.',
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      controller.abort();
    };
  }, [inlineUrl, fileName, kind, retryToken]);

  if (loading) {
    return (
      <div className="flex flex-col items-center justify-center gap-3 text-slate-300 p-8">
        <Loader2 className="w-7 h-7 animate-spin text-blue-400" />
        <p className="text-xs">Préparation du document...</p>
      </div>
    );
  }

  if (error || !parsed) {
    return (
      <div className="max-w-md w-full mx-4 bg-slate-900 border border-slate-800 rounded-xl p-8 text-center text-white">
        <div className="w-12 h-12 rounded-xl bg-slate-800 text-slate-300 flex items-center justify-center mx-auto mb-4">
          <FileText className="w-6 h-6" />
        </div>
        <p className="text-sm font-medium mb-2 truncate">{fileName}</p>
        <p className="text-xs text-slate-400 mb-6 leading-relaxed">
          {error || 'Aperçu direct indisponible pour ce document.'}
        </p>
        <div className="flex flex-wrap items-center justify-center gap-2">
          <button
            type="button"
            onClick={() => setRetryToken((t) => t + 1)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-slate-200 bg-slate-800 hover:bg-slate-700 rounded-lg transition-colors"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Réessayer</span>
          </button>
          {allowDownloads && (
            <a
              href={downloadUrl}
              download={fileName}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-medium text-white bg-blue-600 hover:bg-blue-500 rounded-lg transition-colors"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Télécharger</span>
            </a>
          )}
        </div>
      </div>
    );
  }

  if (parsed.mode === 'docx') {
    return (
      <div className="w-full h-full overflow-y-auto px-4 py-6 sm:px-8">
        <article className="max-w-3xl mx-auto bg-white text-slate-900 rounded-xl shadow-xl p-6 sm:p-10 space-y-4">
          {parsed.blocks.length === 0 ? (
            <p className="text-sm text-slate-500 text-center py-8">
              Aucun texte lisible n’a été détecté dans ce document.
            </p>
          ) : (
            parsed.blocks.map((block, idx) => {
              if (block.type === 'heading') {
                const sizeClass =
                  block.level === 1
                    ? 'text-2xl font-bold pt-2'
                    : block.level === 2
                      ? 'text-xl font-semibold pt-2'
                      : 'text-base font-semibold pt-1';
                return (
                  <p key={idx} className={`${sizeClass} text-slate-950 leading-snug`}>
                    {block.text}
                  </p>
                );
              }
              if (block.type === 'listItem') {
                return (
                  <div key={idx} className="flex gap-2.5 text-sm leading-relaxed text-slate-800 pl-2">
                    <span className="text-blue-600 font-bold select-none">•</span>
                    <span>{block.text}</span>
                  </div>
                );
              }
              if (block.type === 'table') {
                return (
                  <div key={idx} className="overflow-x-auto border border-slate-200 rounded-lg my-3">
                    <table className="min-w-full text-xs border-collapse">
                      <tbody>
                        {block.rows.map((row, rIdx) => (
                          <tr
                            key={rIdx}
                            className={rIdx === 0 ? 'bg-slate-100 font-semibold' : 'border-t border-slate-200'}
                          >
                            {row.map((cell, cIdx) => (
                              <td key={cIdx} className="px-3 py-2 text-slate-800 align-top whitespace-pre-wrap">
                                {cell}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                );
              }
              return (
                <p key={idx} className="text-sm leading-relaxed text-slate-800 whitespace-pre-wrap">
                  {block.text}
                </p>
              );
            })
          )}
        </article>
      </div>
    );
  }

  if (parsed.mode === 'xlsx') {
    const sheet = parsed.sheets[activeSheet] || parsed.sheets[0];
    const colCount = sheet?.rows[0]?.length || 0;
    return (
      <div className="w-full h-full flex flex-col bg-slate-950">
        {parsed.sheets.length > 0 && (
          <div className="flex items-center gap-1.5 px-4 py-2.5 border-b border-slate-800 bg-slate-900 overflow-x-auto shrink-0">
            <FileSpreadsheet className="w-4 h-4 text-emerald-400 shrink-0 mr-1" />
            {parsed.sheets.map((s, idx) => (
              <button
                key={`${s.name}-${idx}`}
                type="button"
                onClick={() => setActiveSheet(idx)}
                className={`px-3 py-1.5 text-xs font-medium rounded-lg whitespace-nowrap transition-colors ${
                  idx === activeSheet
                    ? 'bg-emerald-600 text-white'
                    : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                }`}
              >
                {s.name}
              </button>
            ))}
          </div>
        )}
        <div className="flex-1 overflow-auto p-4">
          {!sheet || sheet.rows.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-12">
              Cette feuille est vide.
            </p>
          ) : (
            <div className="inline-block min-w-full bg-slate-900 border border-slate-800 rounded-xl overflow-hidden">
              <table className="min-w-full text-xs border-collapse tabular-nums">
                <thead>
                  <tr className="bg-slate-800/90 text-slate-400">
                    <th className="px-2.5 py-2 border-r border-slate-700 text-center font-medium w-10">
                      #
                    </th>
                    {Array.from({ length: colCount }, (_, cIdx) => (
                      <th
                        key={cIdx}
                        className="px-3 py-2 border-r border-slate-700 last:border-r-0 text-left font-medium"
                      >
                        {columnLabel(cIdx)}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {sheet.rows.map((row, rIdx) => (
                    <tr
                      key={rIdx}
                      className={`border-t border-slate-800 ${
                        rIdx === 0 ? 'bg-slate-800/40 text-white font-medium' : 'text-slate-200'
                      }`}
                    >
                      <td className="px-2.5 py-1.5 border-r border-slate-800 text-center text-slate-500 bg-slate-900/80">
                        {rIdx + 1}
                      </td>
                      {row.map((cell, cIdx) => (
                        <td
                          key={cIdx}
                          className="px-3 py-1.5 border-r border-slate-800 last:border-r-0 whitespace-nowrap max-w-xs truncate"
                          title={cell}
                        >
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  if (parsed.mode === 'pptx') {
    return (
      <div className="w-full h-full overflow-y-auto px-4 py-6 sm:px-8">
        <div className="max-w-4xl mx-auto space-y-5">
          {parsed.slides.length === 0 ? (
            <p className="text-sm text-slate-400 text-center py-12">
              Aucun texte lisible n’a été détecté dans cette présentation.
            </p>
          ) : (
            parsed.slides.map((slide) => (
              <section
                key={slide.number}
                className="bg-slate-900 border border-slate-800 rounded-xl p-6 sm:p-8 text-white shadow-lg"
              >
                <div className="flex items-center gap-2 text-xs text-amber-400 font-medium mb-3">
                  <Presentation className="w-4 h-4" />
                  <span>Diapositive {slide.number}</span>
                </div>
                <h4 className="text-lg font-semibold text-white mb-3 leading-snug">
                  {slide.title}
                </h4>
                {slide.items.length > 0 && (
                  <ul className="space-y-2 text-sm text-slate-300 leading-relaxed">
                    {slide.items.map((line, idx) => (
                      <li key={idx} className="flex gap-2.5">
                        <span className="text-blue-400 select-none">•</span>
                        <span>{line}</span>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))
          )}
        </div>
      </div>
    );
  }

  // EPUB reader
  const chapter = parsed.chapters[activeChapter] || parsed.chapters[0];
  return (
    <div className="w-full h-full flex flex-col bg-slate-950">
      <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-800 bg-slate-900 text-white shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          <BookOpen className="w-4 h-4 text-blue-400 shrink-0" />
          <span className="text-xs font-semibold truncate">{parsed.bookTitle}</span>
        </div>
        {parsed.chapters.length > 1 && (
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              disabled={activeChapter <= 0}
              onClick={() => setActiveChapter((c) => Math.max(0, c - 1))}
              aria-label="Chapitre précédent"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 transition-colors"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <select
              value={activeChapter}
              onChange={(e) => setActiveChapter(Number(e.target.value))}
              className="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-xs text-slate-200 max-w-[170px]"
            >
              {parsed.chapters.map((ch, idx) => (
                <option key={idx} value={idx}>
                  {idx + 1}. {ch.title}
                </option>
              ))}
            </select>
            <button
              type="button"
              disabled={activeChapter >= parsed.chapters.length - 1}
              onClick={() =>
                setActiveChapter((c) => Math.min(parsed.chapters.length - 1, c + 1))
              }
              aria-label="Chapitre suivant"
              className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 disabled:opacity-40 transition-colors"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-y-auto px-4 py-6 sm:px-8">
        <article className="max-w-2xl mx-auto bg-slate-900 border border-slate-800 rounded-xl p-6 sm:p-10 space-y-4">
          {!chapter ? (
            <p className="text-sm text-slate-400 text-center py-8">
              Aucun texte lisible n’a été trouvé dans ce livre.
            </p>
          ) : (
            chapter.blocks.map((block, idx) => {
              if (block.type === 'heading') {
                return (
                  <p key={idx} className="text-lg font-semibold text-white pt-2 leading-snug">
                    {block.text}
                  </p>
                );
              }
              if (block.type === 'listItem') {
                return (
                  <div key={idx} className="flex gap-2.5 text-sm leading-relaxed text-slate-200 pl-2">
                    <span className="text-blue-400 select-none">•</span>
                    <span>{block.text}</span>
                  </div>
                );
              }
              if (block.type === 'table') {
                return null;
              }
              return (
                <p key={idx} className="text-[15px] leading-relaxed text-slate-200">
                  {block.text}
                </p>
              );
            })
          )}
        </article>
      </div>
    </div>
  );
};
