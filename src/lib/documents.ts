import JSZip from 'jszip';

export interface DocxBlock {
  kind: 'heading' | 'paragraph' | 'table';
  level?: number;
  text?: string;
  rows?: string[][];
}

export interface XlsxSheet {
  name: string;
  rows: string[][];
}

export interface PptxSlide {
  index: number;
  title: string;
  paragraphs: string[];
}

const xmlParser = new DOMParser();

function getTextContentAll(el: Element, localName: string): string[] {
  const nodes = el.getElementsByTagNameNS('*', localName);
  const out: string[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const t = nodes[i].textContent?.trim();
    if (t) out.push(t);
  }
  return out;
}

export async function parseDocx(bytes: Uint8Array): Promise<DocxBlock[]> {
  const zip = await JSZip.loadAsync(bytes);
  const docFile = zip.file('word/document.xml');
  if (!docFile) throw new Error('Invalid DOCX document.');
  const xmlStr = await docFile.async('string');
  const doc = xmlParser.parseFromString(xmlStr, 'application/xml');
  const body = doc.getElementsByTagNameNS('*', 'body')[0];
  if (!body) return [];

  const blocks: DocxBlock[] = [];
  for (let i = 0; i < body.children.length; i++) {
    const child = body.children[i];
    const name = child.localName;
    if (name === 'p') {
      const styleEl = child.getElementsByTagNameNS('*', 'pStyle')[0];
      const styleVal = styleEl?.getAttribute('w:val') || styleEl?.getAttribute('val') || '';
      const text = getTextContentAll(child, 't').join('');
      if (!text.trim()) continue;
      const headingMatch = styleVal.match(/Heading(\d)/i);
      if (headingMatch) {
        blocks.push({ kind: 'heading', level: Number(headingMatch[1]), text });
      } else {
        blocks.push({ kind: 'paragraph', text });
      }
    } else if (name === 'tbl') {
      const trs = child.getElementsByTagNameNS('*', 'tr');
      const rows: string[][] = [];
      for (let r = 0; r < trs.length; r++) {
        const tcs = trs[r].getElementsByTagNameNS('*', 'tc');
        const row: string[] = [];
        for (let c = 0; c < tcs.length; c++) {
          row.push(getTextContentAll(tcs[c], 't').join(' '));
        }
        rows.push(row);
      }
      if (rows.length > 0) blocks.push({ kind: 'table', rows });
    }
  }
  return blocks;
}

function colLettersToIndex(ref: string): number {
  const letters = ref.replace(/[0-9]/g, '').toUpperCase();
  let idx = 0;
  for (let i = 0; i < letters.length; i++) {
    idx = idx * 26 + (letters.charCodeAt(i) - 64);
  }
  return Math.max(0, idx - 1);
}

export async function parseXlsx(bytes: Uint8Array): Promise<XlsxSheet[]> {
  const zip = await JSZip.loadAsync(bytes);

  // Shared strings
  const sharedStrings: string[] = [];
  const ssFile = zip.file('xl/sharedStrings.xml');
  if (ssFile) {
    const ssXml = xmlParser.parseFromString(await ssFile.async('string'), 'application/xml');
    const sis = ssXml.getElementsByTagNameNS('*', 'si');
    for (let i = 0; i < sis.length; i++) {
      sharedStrings.push(getTextContentAll(sis[i], 't').join(''));
    }
  }

  // Sheet names from workbook.xml
  const sheetNames: string[] = [];
  const wbFile = zip.file('xl/workbook.xml');
  if (wbFile) {
    const wbXml = xmlParser.parseFromString(await wbFile.async('string'), 'application/xml');
    const sheets = wbXml.getElementsByTagNameNS('*', 'sheet');
    for (let i = 0; i < sheets.length; i++) {
      sheetNames.push(sheets[i].getAttribute('name') || `Sheet ${i + 1}`);
    }
  }

  const sheetFiles = Object.keys(zip.files)
    .filter((f) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(f))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)/)?.[1] || 0);
      const nb = Number(b.match(/(\d+)/)?.[1] || 0);
      return na - nb;
    });

  const sheets: XlsxSheet[] = [];
  for (let s = 0; s < sheetFiles.length; s++) {
    const sf = zip.file(sheetFiles[s]);
    if (!sf) continue;
    const sXml = xmlParser.parseFromString(await sf.async('string'), 'application/xml');
    const rowEls = sXml.getElementsByTagNameNS('*', 'row');
    const rows: string[][] = [];
    let maxCols = 0;

    for (let r = 0; r < Math.min(rowEls.length, 500); r++) {
      const cells = rowEls[r].getElementsByTagNameNS('*', 'c');
      const rowArr: string[] = [];
      for (let c = 0; c < cells.length; c++) {
        const cell = cells[c];
        const ref = cell.getAttribute('r') || '';
        const colIdx = ref ? colLettersToIndex(ref) : c;
        const t = cell.getAttribute('t') || '';
        const vEl = cell.getElementsByTagNameNS('*', 'v')[0];
        const isEl = cell.getElementsByTagNameNS('*', 'is')[0];
        let val = '';
        if (t === 's' && vEl?.textContent) {
          val = sharedStrings[Number(vEl.textContent)] ?? '';
        } else if (t === 'inlineStr' && isEl) {
          val = getTextContentAll(isEl, 't').join('');
        } else if (vEl?.textContent) {
          val = vEl.textContent;
        }
        rowArr[colIdx] = val;
        maxCols = Math.max(maxCols, colIdx + 1);
      }
      rows.push(rowArr);
    }

    const normalized = rows.map((row) => {
      const out: string[] = [];
      for (let i = 0; i < maxCols; i++) out.push(row[i] ?? '');
      return out;
    });

    sheets.push({
      name: sheetNames[s] || `Sheet ${s + 1}`,
      rows: normalized,
    });
  }

  return sheets;
}

export async function parsePptx(bytes: Uint8Array): Promise<PptxSlide[]> {
  const zip = await JSZip.loadAsync(bytes);
  const slideFiles = Object.keys(zip.files)
    .filter((f) => /^ppt\/slides\/slide\d+\.xml$/i.test(f))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)/)?.[1] || 0);
      const nb = Number(b.match(/(\d+)/)?.[1] || 0);
      return na - nb;
    });

  const slides: PptxSlide[] = [];
  for (let i = 0; i < slideFiles.length; i++) {
    const sf = zip.file(slideFiles[i]);
    if (!sf) continue;
    const xml = xmlParser.parseFromString(await sf.async('string'), 'application/xml');
    const pEls = xml.getElementsByTagNameNS('*', 'p');
    const paragraphs: string[] = [];
    for (let p = 0; p < pEls.length; p++) {
      const line = getTextContentAll(pEls[p], 't').join('');
      if (line.trim()) paragraphs.push(line.trim());
    }
    slides.push({
      index: i + 1,
      title: paragraphs[0] || `Slide ${i + 1}`,
      paragraphs: paragraphs.slice(1),
    });
  }
  return slides;
}

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (rows.length >= 600) break;
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}
