/**
 * Lector de Excel (.xlsx) para el navegador, sin dependencias.
 *
 * Un .xlsx es un ZIP con XML adentro. El navegador ya sabe descomprimir
 * (DecompressionStream 'deflate-raw'), así que acá se lee el índice del ZIP,
 * se descomprime la hoja y las cadenas compartidas, y se arma una matriz de
 * texto fila por fila, igual que si fuera un CSV.
 */

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  localHeaderOffset: number;
}

function findEndOfCentralDirectory(view: DataView): number {
  const maxBack = Math.min(view.byteLength, 66000);
  for (let i = view.byteLength - 22; i >= view.byteLength - maxBack; i--) {
    if (view.getUint32(i, true) === 0x06054b50) return i;
  }
  return -1;
}

function readCentralDirectory(bytes: Uint8Array): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const eocd = findEndOfCentralDirectory(view);
  if (eocd < 0) throw new Error('El archivo no parece un Excel (.xlsx).');
  const total = view.getUint16(eocd + 10, true);
  let offset = view.getUint32(eocd + 16, true);

  const entries = new Map<string, ZipEntry>();
  const decoder = new TextDecoder('utf-8');

  for (let i = 0; i < total; i++) {
    if (view.getUint32(offset, true) !== 0x02014b50) break;
    const method = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const nameLen = view.getUint16(offset + 28, true);
    const extraLen = view.getUint16(offset + 30, true);
    const commentLen = view.getUint16(offset + 32, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLen));
    entries.set(name, { name, method, compressedSize, localHeaderOffset });
    offset += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntry(bytes: Uint8Array, entry: ZipEntry): Promise<string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const local = entry.localHeaderOffset;
  if (view.getUint32(local, true) !== 0x04034b50) throw new Error('Excel dañado.');
  const nameLen = view.getUint16(local + 26, true);
  const extraLen = view.getUint16(local + 28, true);
  const start = local + 30 + nameLen + extraLen;
  const raw = bytes.subarray(start, start + entry.compressedSize);

  if (entry.method === 0) return new TextDecoder('utf-8').decode(raw);

  const stream = new Blob([raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer])
    .stream()
    .pipeThrough(new DecompressionStream('deflate-raw'));
  const out = await new Response(stream).arrayBuffer();
  return new TextDecoder('utf-8').decode(out);
}

/** Columna de una referencia tipo "B7" -> 1 (base 0). */
function columnIndexFromRef(ref: string): number {
  const letters = (ref.match(/^[A-Z]+/i)?.[0] ?? 'A').toUpperCase();
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return index - 1;
}

function parseSharedStrings(xml: string): string[] {
  if (!xml) return [];
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  return Array.from(doc.getElementsByTagName('si')).map((si) =>
    Array.from(si.getElementsByTagName('t'))
      .map((t) => t.textContent ?? '')
      .join('')
  );
}

function parseSheet(xml: string, shared: string[]): string[][] {
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const rows: string[][] = [];
  const rowNodes = Array.from(doc.getElementsByTagName('row'));

  rowNodes.forEach((rowNode, rowIdx) => {
    const rowNumber = Number(rowNode.getAttribute('r') || rowIdx + 1);
    const cells: string[] = [];
    const cellNodes = Array.from(rowNode.getElementsByTagName('c'));
    let autoIndex = 0;

    for (const cell of cellNodes) {
      const ref = cell.getAttribute('r');
      const colIdx = ref ? columnIndexFromRef(ref) : autoIndex;
      autoIndex = colIdx + 1;

      const type = cell.getAttribute('t');
      let value = '';
      if (type === 's') {
        const v = cell.getElementsByTagName('v')[0]?.textContent ?? '';
        value = shared[Number(v)] ?? '';
      } else if (type === 'inlineStr') {
        value = Array.from(cell.getElementsByTagName('t'))
          .map((t) => t.textContent ?? '')
          .join('');
      } else {
        value = cell.getElementsByTagName('v')[0]?.textContent ?? '';
      }
      while (cells.length < colIdx) cells.push('');
      cells[colIdx] = value;
    }
    while (rows.length < rowNumber - 1) rows.push([]);
    rows[rowNumber - 1] = cells;
  });

  return rows;
}

/** Primer hoja del libro, como matriz de texto. */
export async function readXlsxRows(file: File): Promise<string[][]> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = readCentralDirectory(bytes);

  const sheetNames = Array.from(entries.keys())
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/i.test(name))
    .sort((a, b) => {
      const na = Number(a.match(/(\d+)\.xml$/)?.[1] ?? 0);
      const nb = Number(b.match(/(\d+)\.xml$/)?.[1] ?? 0);
      return na - nb;
    });
  if (sheetNames.length === 0) throw new Error('El Excel no tiene ninguna hoja con datos.');

  const sharedEntry = entries.get('xl/sharedStrings.xml');
  const shared = sharedEntry ? parseSharedStrings(await readZipEntry(bytes, sharedEntry)) : [];
  const sheetXml = await readZipEntry(bytes, entries.get(sheetNames[0])!);
  return parseSheet(sheetXml, shared);
}

/** CSV con separador ; o , (Excel en español usa punto y coma). */
export function readCsvRows(text: string): string[][] {
  const clean = text.replace(/^\uFEFF/, '');
  const firstLine = clean.split(/\r?\n/)[0] ?? '';
  const sep = (firstLine.match(/;/g)?.length ?? 0) >= (firstLine.match(/,/g)?.length ?? 0) ? ';' : ',';

  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (quoted) {
      if (ch === '"' && clean[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') {
        quoted = false;
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else if (ch !== '\r') {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

/** Lee el archivo que devuelve el proveedor: .xlsx o .csv. */
export async function readTableFile(file: File): Promise<string[][]> {
  if (/\.csv$/i.test(file.name)) return readCsvRows(await file.text());
  return readXlsxRows(file);
}
