import type { TenderProcess } from '@/types/comprar';

/**
 * Exportación a Excel (.xlsx) armada en el navegador.
 *
 * El archivo se genera con las columnas reales de la planilla (mismos nombres y
 * mismo orden) y al final se agregan las columnas que calcula el panel.
 * No hay dependencias externas: se escribe el paquete OOXML y el ZIP a mano.
 */

export type XlsxCell = string | number | null;

export interface XlsxColumn {
  header: string;
  width: number;
}

export interface XlsxSheet {
  name: string;
  columns: XlsxColumn[];
  rows: XlsxCell[][];
}

/** Filas crudas de una pestaña: encabezados tal cual están en la planilla + filas. */
export interface RawSheetData {
  headers: string[];
  rows: string[][];
}

/* ------------------------------------------------------------------ */
/* ZIP (sin compresión: los .xlsx de este tamaño no lo necesitan)      */
/* ------------------------------------------------------------------ */

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (let i = 0; i < data.length; i++) {
    crc = CRC_TABLE[(crc ^ data[i]) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

interface ZipEntry {
  name: string;
  data: Uint8Array;
}

function zipStore(entries: ZipEntry[]): Uint8Array {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBytes = encoder.encode(entry.name);
    const crc = crc32(entry.data);
    const size = entry.data.length;

    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); // firma
    lv.setUint16(4, 20, true); // versión necesaria
    lv.setUint16(6, 0x0800, true); // UTF-8
    lv.setUint16(8, 0, true); // método: store
    lv.setUint16(10, 0, true); // hora
    lv.setUint16(12, 0x2821, true); // fecha (1980-01-01)
    lv.setUint32(14, crc, true);
    lv.setUint32(18, size, true);
    lv.setUint32(22, size, true);
    lv.setUint16(26, nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(nameBytes, 30);

    chunks.push(local, entry.data);

    const cen = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(cen.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint16(12, 0, true);
    cv.setUint16(14, 0x2821, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, size, true);
    cv.setUint32(24, size, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cen.set(nameBytes, 46);
    central.push(cen);

    offset += local.length + size;
  }

  const centralSize = central.reduce((acc, c) => acc + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const total = offset + centralSize + end.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const chunk of [...chunks, ...central, end]) {
    out.set(chunk, pos);
    pos += chunk.length;
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* OOXML                                                               */
/* ------------------------------------------------------------------ */

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    // Caracteres de control no válidos en XML (Excel rechaza el archivo)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '');
}

function columnLetter(index: number): string {
  let n = index + 1;
  let letters = '';
  while (n > 0) {
    const rem = (n - 1) % 26;
    letters = String.fromCharCode(65 + rem) + letters;
    n = Math.floor((n - 1) / 26);
  }
  return letters;
}

function cellXml(value: XlsxCell, ref: string, styleId: number): string {
  if (value === null || value === undefined || value === '') {
    return `<c r="${ref}" s="${styleId}"/>`;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return `<c r="${ref}" s="${styleId}"><v>${value}</v></c>`;
  }
  return `<c r="${ref}" s="${styleId}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(
    String(value)
  )}</t></is></c>`;
}

const STYLES_XML = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Calibri"/></font></fonts>
<fills count="3"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill><fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/><bgColor indexed="64"/></patternFill></fill></fills>
<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0" applyAlignment="1"><alignment vertical="top" wrapText="1"/></xf><xf numFmtId="0" fontId="1" fillId="2" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="0"/></xf></cellXfs>
<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>
</styleSheet>`;

function sheetXml(sheet: XlsxSheet): string {
  const lastCol = columnLetter(Math.max(sheet.columns.length - 1, 0));
  const lastRow = sheet.rows.length + 1;

  const cols = sheet.columns
    .map(
      (col, i) =>
        `<col min="${i + 1}" max="${i + 1}" width="${col.width}" customWidth="1"/>`
    )
    .join('');

  const headerRow = `<row r="1">${sheet.columns
    .map((col, i) => cellXml(col.header, `${columnLetter(i)}1`, 1))
    .join('')}</row>`;

  const bodyRows = sheet.rows
    .map((row, r) => {
      const rowNumber = r + 2;
      const cells = row
        .map((value, c) => cellXml(value, `${columnLetter(c)}${rowNumber}`, 0))
        .join('');
      return `<row r="${rowNumber}">${cells}</row>`;
    })
    .join('');

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<dimension ref="A1:${lastCol}${lastRow}"/>
<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/><selection pane="bottomLeft" activeCell="A2" sqref="A2"/></sheetView></sheetViews>
<sheetFormatPr defaultRowHeight="15"/>
<cols>${cols}</cols>
<sheetData>${headerRow}${bodyRows}</sheetData>
<autoFilter ref="A1:${lastCol}${lastRow}"/>
</worksheet>`;
}

export function buildXlsx(sheet: XlsxSheet): Uint8Array {
  const encoder = new TextEncoder();
  const safeName = sheet.name.replace(/[\[\]:*?/\\]/g, ' ').slice(0, 31) || 'Hoja1';

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;

  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXml(
    safeName
  )}" sheetId="1" r:id="rId1"/></sheets></workbook>`;

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;

  return zipStore([
    { name: '[Content_Types].xml', data: encoder.encode(contentTypes) },
    { name: '_rels/.rels', data: encoder.encode(rootRels) },
    { name: 'xl/workbook.xml', data: encoder.encode(workbook) },
    { name: 'xl/_rels/workbook.xml.rels', data: encoder.encode(workbookRels) },
    { name: 'xl/styles.xml', data: encoder.encode(STYLES_XML) },
    { name: 'xl/worksheets/sheet1.xml', data: encoder.encode(sheetXml(sheet)) },
  ]);
}

/* ------------------------------------------------------------------ */
/* Armado de las filas                                                 */
/* ------------------------------------------------------------------ */

const NUMERIC_HEADERS = new Set([
  'nodeitem',
  'cantidad',
  'precioestimadounitario',
  'subtotalovalorestimado',
]);

export function normalizeHeader(header: string): string {
  return (header || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function parseLocalizedNumber(raw: string): number | null {
  const cleaned = (raw || '').trim().replace(/\s/g, '').replace(/[^0-9.,-]/g, '');
  if (!cleaned) return null;
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;
  if (lastComma > lastDot) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else {
    normalized = cleaned.replace(/,/g, '');
  }
  const value = Number(normalized);
  return Number.isFinite(value) ? value : null;
}

function rawCellValue(raw: string, header: string): XlsxCell {
  const text = (raw ?? '').trim();
  if (!text) return null;
  if (NUMERIC_HEADERS.has(normalizeHeader(header))) {
    const num = parseLocalizedNumber(text);
    if (num !== null) return num;
  }
  return text;
}

function columnWidth(header: string): number {
  const key = normalizeHeader(header);
  if (key === 'objeto' || key === 'descripciondelitem') return 55;
  if (key.startsWith('requisito') || key.startsWith('resumen') || key.startsWith('alertas')) return 60;
  if (key === 'linkalpliego') return 45;
  if (key === 'observacionparticularpliego') return 55;
  if (key === 'nodeitem' || key === 'cantidad' || key === 'unidaddemedida') return 12;
  if (key === 'nproceso') return 22;
  return 24;
}

function processKeyOf(headers: string[], row: string[]): string {
  let index = headers.findIndex((h) => normalizeHeader(h) === 'nproceso');
  if (index < 0) index = 0;
  return (row[index] ?? '').trim();
}

const LICITACIONES_DERIVED: { header: string; width: number; value: (t: TenderProcess) => XlsxCell }[] = [
  { header: 'Estado Interno', width: 16, value: (t) => t.estadoInterno },
  { header: 'Responsable', width: 22, value: (t) => t.responsable || null },
  { header: 'Notas del Equipo', width: 40, value: (t) => t.notasEquipo || null },
  { header: 'Rubro Real (IA)', width: 26, value: (t) => t.rubroRealIA },
  { header: 'Tipo de Compra (IA)', width: 18, value: (t) => t.tipoCompraIA },
  { header: 'Urgencia de Apertura', width: 22, value: (t) => t.urgenciaEtiqueta },
  { header: 'Score Relevancia (IA)', width: 18, value: (t) => t.scoreRelevanciaIA },
  { header: 'Renglones en Planilla', width: 18, value: (t) => t.cantidadRenglones },
  { header: 'Circulares', width: 12, value: (t) => t.cantidadCirculares },
  {
    header: 'Ruido / Fecha Anómala',
    width: 20,
    value: (t) =>
      t.esRuidoCatalogacion || t.urgenciaCategoria === 'ANOMALIA' ? 'Sí' : 'No',
  },
  { header: 'Provincia (normalizada)', width: 22, value: (t) => t.provincia || 'Sin determinar' },
];

const ITEMS_DERIVED: { header: string; width: number; key: string }[] = [
  { header: 'Familia (parseada)', width: 28, key: 'familia' },
  { header: 'Atributos Técnicos (parseados)', width: 55, key: 'atributos' },
  { header: 'Tipo de Gasto', width: 26, key: 'inciso' },
  { header: 'Costo Unitario Propio', width: 18, key: 'costo' },
  { header: 'Margen %', width: 12, key: 'margen' },
  { header: 'Precio Unitario Oferta', width: 20, key: 'precioOferta' },
  { header: 'Subtotal Oferta', width: 20, key: 'subtotalOferta' },
  { header: 'Marca / Proveedor', width: 22, key: 'marca' },
  { header: 'Código SIBYS Repetido', width: 18, key: 'clon' },
];

/** Licitaciones: columnas de la planilla tal cual + columnas calculadas por el panel. */
export function buildLicitacionesExport(
  raw: RawSheetData,
  tenders: TenderProcess[]
): XlsxSheet {
  const headers = raw.headers.length ? raw.headers : ['N° proceso'];
  const rowsByKey = new Map<string, string[]>();
  for (const row of raw.rows) {
    const key = processKeyOf(headers, row);
    if (key && !rowsByKey.has(key)) rowsByKey.set(key, row);
  }

  const columns: XlsxColumn[] = [
    ...headers.map((header) => ({ header, width: columnWidth(header) })),
    ...LICITACIONES_DERIVED.map(({ header, width }) => ({ header, width })),
  ];

  const rows: XlsxCell[][] = tenders.map((tender) => {
    const rawRow = rowsByKey.get(tender.nroProceso) ?? [];
    const base = headers.map((header, i) => rawCellValue(rawRow[i] ?? '', header));
    return [...base, ...LICITACIONES_DERIVED.map((col) => col.value(tender))];
  });

  return { name: 'Licitaciones', columns, rows };
}

/** Ítems de una licitación: columnas de la planilla tal cual + columnas del panel. */
export function buildItemsExport(
  raw: RawSheetData,
  tender: TenderProcess,
  soloRenglones?: number[]
): XlsxSheet {
  const headers = raw.headers.length ? raw.headers : ['N° proceso'];
  // La planilla titula la columna "N° de ítem" (normalizada: "ndeitem").
  const itemNumberIndex = headers.findIndex((h) =>
    ['ndeitem', 'nodeitem', 'nroitem', 'renglon', 'item'].includes(normalizeHeader(h))
  );
  const renglonesPedidos = soloRenglones ? new Set(soloRenglones) : null;

  const itemsByNumber = new Map<number, TenderProcess['items'][number]>();
  for (const item of tender.items) itemsByNumber.set(item.nroItem, item);

  const columns: XlsxColumn[] = [
    ...headers.map((header) => ({ header, width: columnWidth(header) })),
    ...ITEMS_DERIVED.map(({ header, width }) => ({ header, width })),
  ];

  const rows: XlsxCell[][] = raw.rows
    .filter((rawRow) => {
      if (!renglonesPedidos) return true;
      const numero = Number((rawRow[itemNumberIndex] ?? '').toString().trim());
      return renglonesPedidos.has(numero);
    })
    .map((rawRow) => {
    const base = headers.map((header, i) => rawCellValue(rawRow[i] ?? '', header));
    const itemNumber = Number((rawRow[itemNumberIndex] ?? '').toString().trim());
    const item = itemsByNumber.get(itemNumber);
    const unitPrice = item
      ? Math.round(item.costoUnitarioPropio * (1 + item.margenPct / 100))
      : null;
    const derived: XlsxCell[] = item
      ? [
          item.familiaProducto || null,
          item.atributos.map((a) => `${a.key}: ${a.value}`).join(' · ') || null,
          item.incisoTipo,
          item.costoUnitarioPropio,
          item.margenPct,
          unitPrice,
          unitPrice === null ? null : Math.round(unitPrice * item.cantidad),
          item.marcaProveedorOferta || null,
          item.esClonSIBYS ? 'Sí' : 'No',
        ]
      : ITEMS_DERIVED.map(() => null);
    return [...base, ...derived];
  });

  return { name: 'Items', columns, rows };
}

/* ------------------------------------------------------------------ */
/* Nombres de archivo y descarga                                       */
/* ------------------------------------------------------------------ */

function twoDigits(value: number): string {
  return String(value).padStart(2, '0');
}

export function licitacionesFileName(date = new Date()): string {
  return `licitaciones-${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(
    date.getDate()
  )}.xlsx`;
}

export function itemsFileName(nroProceso: string): string {
  const safe = (nroProceso || 'proceso').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  return `items-${safe}.xlsx`;
}

export function downloadXlsx(fileName: string, sheet: XlsxSheet): void {
  const bytes = buildXlsx(sheet);
  const blob = new Blob([bytes.buffer as ArrayBuffer], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

