import type { CostLine, TenderItem, TenderProcess } from '@/types/comprar';

/**
 * PDF de cotización por ítem, sin dependencias externas.
 * Una hoja por ítem del pliego, en pesos por unidad del pliego: reparte el precio
 * de oferta entre los renglones (horas y materiales) sin imprimir el margen.
 */

const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 40;
const CONTENT_W = PAGE_W - MARGIN * 2;

type Op =
  | { kind: 'text'; x: number; y: number; size: number; bold: boolean; text: string; gray?: number }
  | { kind: 'line'; x1: number; y1: number; x2: number; y2: number; width?: number; gray?: number }
  | { kind: 'rect'; x: number; y: number; w: number; h: number; gray: number };

// Anchos de Helvetica (unidades /1000). Alcanza para alinear columnas.
const HELVETICA_WIDTHS: Record<string, number> = {
  ' ': 278, '!': 278, '"': 355, '#': 556, $: 556, '%': 889, '&': 667, "'": 191,
  '(': 333, ')': 333, '*': 389, '+': 584, ',': 278, '-': 333, '.': 278, '/': 278,
  '0': 556, '1': 556, '2': 556, '3': 556, '4': 556, '5': 556, '6': 556, '7': 556,
  '8': 556, '9': 556, ':': 278, ';': 278, '<': 584, '=': 584, '>': 584, '?': 556,
  '@': 1015, A: 667, B: 667, C: 722, D: 722, E: 667, F: 611, G: 778, H: 722, I: 278,
  J: 500, K: 667, L: 556, M: 833, N: 722, O: 778, P: 667, Q: 778, R: 722, S: 667,
  T: 611, U: 722, V: 667, W: 944, X: 667, Y: 667, Z: 611, '[': 278, '\\': 278,
  ']': 278, '^': 469, _: 556, '`': 333, a: 556, b: 556, c: 500, d: 556, e: 556,
  f: 278, g: 556, h: 556, i: 222, j: 222, k: 500, l: 222, m: 833, n: 556, o: 556,
  p: 556, q: 556, r: 333, s: 500, t: 278, u: 556, v: 500, w: 722, x: 500, y: 500,
  z: 500, '{': 334, '|': 260, '}': 334, '~': 584,
};

function charWidth(ch: string): number {
  const direct = HELVETICA_WIDTHS[ch];
  if (direct !== undefined) return direct;
  const base = ch
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .charAt(0);
  return HELVETICA_WIDTHS[base] ?? 556;
}

function textWidth(text: string, size: number, bold: boolean): number {
  let total = 0;
  for (const ch of text) total += charWidth(ch);
  return (total / 1000) * size * (bold ? 1.04 : 1);
}

function wrapText(text: string, size: number, bold: boolean, maxWidth: number): string[] {
  const palabras = String(text || '').split(/\s+/).filter(Boolean);
  const lineas: string[] = [];
  let actual = '';
  for (const palabra of palabras) {
    const candidata = actual ? `${actual} ${palabra}` : palabra;
    if (textWidth(candidata, size, bold) <= maxWidth || !actual) {
      actual = candidata;
    } else {
      lineas.push(actual);
      actual = palabra;
    }
  }
  if (actual) lineas.push(actual);
  return lineas.length > 0 ? lineas : [''];
}

function miles(entero: number): string {
  return String(Math.abs(entero)).replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

/** Pesos con centavos: $ 1.234.567,89 */
function pesos(valor: number): string {
  const centavos = Math.round((Number.isFinite(valor) ? valor : 0) * 100);
  const signo = centavos < 0 ? '-' : '';
  const abs = Math.abs(centavos);
  const entero = Math.floor(abs / 100);
  const dec = String(abs % 100).padStart(2, '0');
  return `${signo}$ ${miles(entero)},${dec}`;
}

function numero(valor: number, decimales = 2): string {
  const n = Number.isFinite(valor) ? valor : 0;
  const redondeado = Math.round(n * 10 ** decimales) / 10 ** decimales;
  return redondeado.toLocaleString('es-AR', {
    minimumFractionDigits: 0,
    maximumFractionDigits: decimales,
  });
}

function limpiar(texto: string): string {
  return String(texto || '')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\u2026/g, '...')
    .replace(/[\u2022\u00b7]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function escaparPdf(texto: string): string {
  let out = '';
  for (const ch of texto) {
    const code = ch.codePointAt(0) ?? 63;
    const seguro = code <= 255 ? ch : '?';
    if (seguro === '(' || seguro === ')' || seguro === '\\') out += `\\${seguro}`;
    else out += seguro;
  }
  return out;
}

interface LineaResuelta {
  descripcion: string;
  tipo: string;
  /** Cantidad que entra en UNA unidad del ítem del pliego. */
  cantidadUnitaria: number;
  unidad: string;
  /** Precio unitario de oferta del renglón (con el margen ya repartido). */
  precioUnitario: number;
  /** Importe que aporta a una unidad del ítem. */
  importe: number;
}

function centavos(valor: number): number {
  return Math.round((Number.isFinite(valor) ? valor : 0) * 100);
}

/**
 * Reparte el precio de oferta del ítem entre sus renglones.
 * El margen va adentro de cada precio y no se imprime.
 * La suma de los importes da exacto el precio unitario de oferta.
 */
function repartirItem(lineas: CostLine[], item: TenderItem, margenPct: number): {
  lineas: LineaResuelta[];
  precioUnitario: number;
  totalItem: number;
  horasUnitarias: number;
} {
  const cantidadItem = Number(item.cantidad) > 0 ? Number(item.cantidad) : 1;
  const factor = 1 + (Number(margenPct) || 0) / 100;

  const resueltas = lineas.map((l) => {
    const cant = Number(l.cantidad) || 0;
    const costoUnit = Number(l.costoUnitario) || 0;
    const cantidadUnitaria = cant / cantidadItem;
    const precioUnitario = centavos(costoUnit * factor) / 100;
    return {
      descripcion: limpiar(l.descripcion),
      tipo: limpiar(l.tipo),
      cantidadUnitaria,
      unidad: limpiar(l.unidad || 'un'),
      precioUnitario,
      importe: centavos(precioUnitario * cantidadUnitaria) / 100,
    };
  });

  const costoTotal = lineas.reduce(
    (acc, l) => acc + (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0),
    0
  );
  const precioUnitarioObjetivo = centavos((costoTotal / cantidadItem) * factor) / 100;
  const sumaImportes = centavos(
    resueltas.reduce((acc, l) => acc + l.importe, 0)
  ) / 100;
  const diferencia = centavos(precioUnitarioObjetivo) - centavos(sumaImportes);
  if (resueltas.length > 0 && diferencia !== 0) {
    const ultima = resueltas[resueltas.length - 1];
    ultima.importe = centavos(ultima.importe) / 100 + diferencia / 100;
  }

  const horasUnitarias = lineas
    .filter((l) => l.tipo === 'Mano de obra' && /^(hs?|h|horas?)$/i.test(l.unidad))
    .reduce((acc, l) => acc + (Number(l.cantidad) || 0), 0) / cantidadItem;

  return {
    lineas: resueltas,
    precioUnitario: precioUnitarioObjetivo,
    totalItem: centavos(precioUnitarioObjetivo * cantidadItem) / 100,
    horasUnitarias,
  };
}

function fechaLarga(): string {
  return new Date().toLocaleDateString('es-AR', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function dibujarEncabezado(tender: TenderProcess, ops: Op[]): number {
  let y = PAGE_H - MARGIN;
  ops.push({ kind: 'text', x: MARGIN, y, size: 8, bold: true, text: limpiar('ANÁLISIS DE PRECIOS POR ÍTEM'), gray: 0.45 });
  const marca = limpiar('COMPR.AR');
  ops.push({ kind: 'text', x: PAGE_W - MARGIN - textWidth(marca, 8, true), y, size: 8, bold: true, text: marca, gray: 0.45 });
  y -= 18;
  ops.push({ kind: 'text', x: MARGIN, y, size: 14, bold: true, text: limpiar(tender.nroProceso) });
  y -= 14;
  const organismo = limpiar(`${tender.organismo}${tender.unidadEjecutora ? ` · ${tender.unidadEjecutora}` : ''}`);
  for (const linea of wrapText(organismo, 9, false, CONTENT_W)) {
    ops.push({ kind: 'text', x: MARGIN, y, size: 9, bold: false, text: linea, gray: 0.25 });
    y -= 11;
  }
  const objeto = wrapText(limpiar(tender.objeto), 9, false, CONTENT_W).slice(0, 2);
  for (const linea of objeto) {
    ops.push({ kind: 'text', x: MARGIN, y, size: 9, bold: false, text: linea, gray: 0.25 });
    y -= 11;
  }
  y -= 4;
  ops.push({ kind: 'line', x1: MARGIN, y1: y, x2: PAGE_W - MARGIN, y2: y, width: 0.8, gray: 0.7 });
  return y - 20;
}

function dibujarPie(ops: Op[], pagina: number, totalPaginas: number): void {
  const texto = limpiar(`Página ${pagina} de ${totalPaginas} · ${fechaLarga()}`);
  ops.push({
    kind: 'text',
    x: PAGE_W / 2 - textWidth(texto, 7.5, false) / 2,
    y: MARGIN - 12,
    size: 7.5,
    bold: false,
    text: texto,
    gray: 0.5,
  });
}

function dibujarCabeceraTabla(y: number, ops: Op[]): number {
  ops.push({ kind: 'rect', x: MARGIN, y: y - 4, w: CONTENT_W, h: 16, gray: 0.9 });
  const fila = y;
  ops.push({ kind: 'text', x: MARGIN + 6, y: fila, size: 7.5, bold: true, text: limpiar('Renglón'), gray: 0.2 });
  ops.push({ kind: 'text', x: 252, y: fila, size: 7.5, bold: true, text: limpiar('Tipo'), gray: 0.2 });
  const cant = limpiar('Cant. x un.');
  ops.push({ kind: 'text', x: 352 - textWidth(cant, 7.5, true), y: fila, size: 7.5, bold: true, text: cant, gray: 0.2 });
  ops.push({ kind: 'text', x: 358, y: fila, size: 7.5, bold: true, text: limpiar('Unidad'), gray: 0.2 });
  const unit = limpiar('P. unit.');
  ops.push({ kind: 'text', x: 470 - textWidth(unit, 7.5, true), y: fila, size: 7.5, bold: true, text: unit, gray: 0.2 });
  const imp = limpiar('Importe');
  ops.push({ kind: 'text', x: 549 - textWidth(imp, 7.5, true), y: fila, size: 7.5, bold: true, text: imp, gray: 0.2 });
  return y - 18;
}

function dibujarTotales(
  y: number,
  lineas: LineaResuelta[],
  precioUnitario: number,
  totalItem: number,
  cantidadItem: number,
  horasUnitarias: number,
  ops: Op[]
): number {
  let manoDeObra = 0;
  let materiales = 0;
  let otros = 0;
  for (const l of lineas) {
    if (l.tipo === 'Mano de obra') manoDeObra += l.importe;
    else if (l.tipo === 'Material') materiales += l.importe;
    else otros += l.importe;
  }

  ops.push({ kind: 'line', x1: MARGIN, y1: y + 8, x2: PAGE_W - MARGIN, y2: y + 8, width: 0.8, gray: 0.7 });
  y -= 4;

  const filas: { label: string; valor: number; bold?: boolean }[] = [
    {
      label: horasUnitarias > 0 ? `Mano de obra (${numero(horasUnitarias)} hs)` : 'Mano de obra',
      valor: manoDeObra,
    },
    { label: 'Materiales', valor: materiales },
  ];
  if (otros > 0) filas.push({ label: 'Otros', valor: otros });
  filas.push({ label: 'Precio unitario de oferta', valor: precioUnitario, bold: true });

  for (const fila of filas) {
    const bold = Boolean(fila.bold);
    // Un rubro en cero no se imprime, salvo que sea el precio unitario.
    if (!bold && Math.round(fila.valor * 100) === 0) continue;
    ops.push({ kind: 'text', x: MARGIN + 6, y, size: bold ? 9.5 : 9, bold, text: limpiar(fila.label) });
    const valor = pesos(fila.valor);
    ops.push({
      kind: 'text',
      x: 549 - textWidth(valor, bold ? 9.5 : 9, bold),
      y,
      size: bold ? 9.5 : 9,
      bold,
      text: valor,
    });
    y -= bold ? 16 : 13;
  }

  const detalle = limpiar(
    `Cantidad del pliego: ${numero(cantidadItem)} · Total del ítem: ${pesos(totalItem)}`
  );
  ops.push({ kind: 'text', x: MARGIN + 6, y: y - 2, size: 8, bold: false, text: detalle, gray: 0.4 });
  return y - 14;
}

function construirPaginas(tender: TenderProcess): Op[][] {
  const lineas = tender.lineasCosto ?? [];
  const items = tender.items.filter((it) => lineas.some((l) => l.idUnicoItem === it.idUnicoItem));
  const paginas: Op[][] = [];

  for (const item of items) {
    // La oferta básica primero y siempre; después cada alternativa, numerada.
    const ofertasDelItem = [
      { idOferta: '', rotulo: 'Oferta básica', margenPct: Number(item.margenPct) || 0 },
      ...(item.ofertasAlternativas ?? []).map((o, idx) => ({
        idOferta: o.idOferta,
        rotulo: `Oferta alternativa N° ${idx + 1}${o.etiqueta ? ` (${limpiar(o.etiqueta)})` : ''}`,
        margenPct: Number(o.margenPct) || 0,
      })),
    ].filter((of) =>
      lineas.some(
        (l) => l.idUnicoItem === item.idUnicoItem && (l.idOferta || '') === of.idOferta
      )
    );

    for (const oferta of ofertasDelItem) {
    const lineasItem = lineas.filter(
      (l) => l.idUnicoItem === item.idUnicoItem && (l.idOferta || '') === oferta.idOferta
    );
    const { lineas: resueltas, precioUnitario, totalItem, horasUnitarias } = repartirItem(
      lineasItem,
      item,
      oferta.margenPct
    );
    const cantidadItem = Number(item.cantidad) > 0 ? Number(item.cantidad) : 1;

    let ops: Op[] = [];
    let y = dibujarEncabezado(tender, ops);

    let continuacion = false;
    let indice = 0;
    let primera = true;

    while (primera || indice < resueltas.length) {
      primera = false;
      const titulo = continuacion
        ? `Ítem N° ${item.nroItem} · ${oferta.rotulo} (continuación)`
        : `Ítem N° ${item.nroItem} · ${oferta.rotulo}`;
      ops.push({ kind: 'text', x: MARGIN, y, size: 11, bold: true, text: limpiar(titulo) });
      y -= 14;
      if (!continuacion) {
        for (const linea of wrapText(limpiar(item.descripcion), 9, false, CONTENT_W).slice(0, 3)) {
          ops.push({ kind: 'text', x: MARGIN, y, size: 9, bold: false, text: linea, gray: 0.2 });
          y -= 11;
        }
        const unidad = limpiar(
          `Unidad de medida: ${item.unidadMedida} · Cantidad del pliego: ${numero(cantidadItem)} · Precios por unidad`
        );
        ops.push({ kind: 'text', x: MARGIN, y, size: 9, bold: false, text: unidad, gray: 0.4 });
        y -= 16;
      }
      y = dibujarCabeceraTabla(y, ops);

      let dibujadasEnEstaHoja = 0;
      while (indice < resueltas.length) {
        const l = resueltas[indice];
        const lineasDesc = wrapText(l.descripcion, 8, false, 195);
        const alto = Math.max(1, lineasDesc.length) * 10.5 + 4;
        if (dibujadasEnEstaHoja > 0 && y - alto < 150) break;

        let yTexto = y;
        for (const dl of lineasDesc) {
          ops.push({ kind: 'text', x: MARGIN + 6, y: yTexto, size: 8, bold: false, text: dl });
          yTexto -= 10.5;
        }
        ops.push({ kind: 'text', x: 252, y, size: 8, bold: false, text: l.tipo, gray: 0.3 });
        const cant = numero(l.cantidadUnitaria, 3);
        ops.push({ kind: 'text', x: 352 - textWidth(cant, 8, false), y, size: 8, bold: false, text: cant });
        ops.push({ kind: 'text', x: 358, y, size: 8, bold: false, text: l.unidad, gray: 0.3 });
        const unitario = pesos(l.precioUnitario);
        ops.push({ kind: 'text', x: 470 - textWidth(unitario, 8, false), y, size: 8, bold: false, text: unitario });
        const importe = pesos(l.importe);
        ops.push({ kind: 'text', x: 549 - textWidth(importe, 8, false), y, size: 8, bold: false, text: importe });
        y -= alto;
        ops.push({ kind: 'line', x1: MARGIN, y1: y + 6, x2: PAGE_W - MARGIN, y2: y + 6, width: 0.4, gray: 0.88 });
        indice += 1;
        dibujadasEnEstaHoja += 1;
      }

      const quedan = indice < resueltas.length;
      if (!quedan) {
        dibujarTotales(y, resueltas, precioUnitario, totalItem, cantidadItem, horasUnitarias, ops);
      }
      paginas.push(ops);
      if (quedan) {
        ops = [];
        y = dibujarEncabezado(tender, ops);
        continuacion = true;
      }
    }
    }
  }

  paginas.forEach((ops, idx) => dibujarPie(ops, idx + 1, paginas.length));
  return paginas;
}

function contenido(ops: Op[]): string {
  const partes: string[] = [];
  for (const op of ops) {
    if (op.kind === 'rect') {
      partes.push(`q ${op.gray} g ${op.x.toFixed(2)} ${op.y.toFixed(2)} ${op.w.toFixed(2)} ${op.h.toFixed(2)} re f Q`);
    } else if (op.kind === 'line') {
      const ancho = op.width ?? 0.5;
      const gray = op.gray ?? 0.7;
      partes.push(
        `q ${ancho} w ${gray} G ${op.x1.toFixed(2)} ${op.y1.toFixed(2)} m ${op.x2.toFixed(2)} ${op.y2.toFixed(2)} l S Q`
      );
    } else {
      const gray = op.gray ?? 0;
      partes.push(
        `BT ${gray} g /${op.bold ? 'F2' : 'F1'} ${op.size} Tf 1 0 0 1 ${op.x.toFixed(2)} ${op.y.toFixed(2)} Tm (${escaparPdf(op.text)}) Tj ET`
      );
    }
  }
  return partes.join('\n');
}

export function buildCotizacionPdf(tender: TenderProcess): Uint8Array {
  const paginas = construirPaginas(tender);
  if (paginas.length === 0) throw new Error('No hay ítems con renglones asignados');

  const offsets: number[] = [];
  let cursor = 0;
  const partes: string[] = [];

  function empujar(texto: string) {
    partes.push(texto);
    cursor += texto.length;
  }

  function escribirObjeto(numero: number, cuerpo: string) {
    offsets[numero] = cursor;
    empujar(`${numero} 0 obj\n${cuerpo}\nendobj\n`);
  }

  empujar('%PDF-1.4\n%\u00e2\u00e3\u00cf\u00d3\n');

  const totalPaginas = paginas.length;
  const pageObjNums: number[] = [];
  const contentObjNums: number[] = [];
  for (let i = 0; i < totalPaginas; i++) {
    pageObjNums.push(3 + i * 2);
    contentObjNums.push(4 + i * 2);
  }
  const fontRegular = 3 + totalPaginas * 2;
  const fontBold = fontRegular + 1;

  escribirObjeto(1, '<< /Type /Catalog /Pages 2 0 R >>');
  escribirObjeto(
    2,
    `<< /Type /Pages /Kids [${pageObjNums.map((n) => `${n} 0 R`).join(' ')}] /Count ${totalPaginas} >>`
  );

  paginas.forEach((ops, i) => {
    const stream = contenido(ops);
    escribirObjeto(
      pageObjNums[i],
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 ${fontRegular} 0 R /F2 ${fontBold} 0 R >> >> /Contents ${contentObjNums[i]} 0 R >>`
    );
    escribirObjeto(contentObjNums[i], `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
  });

  escribirObjeto(
    fontRegular,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'
  );
  escribirObjeto(
    fontBold,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'
  );

  const totalObjetos = fontBold;
  const inicioXref = cursor;
  let xref = `xref\n0 ${totalObjetos + 1}\n0000000000 65535 f \n`;
  for (let n = 1; n <= totalObjetos; n++) {
    xref += `${String(offsets[n] ?? 0).padStart(10, '0')} 00000 n \n`;
  }
  empujar(xref);
  empujar(`trailer\n<< /Size ${totalObjetos + 1} /Root 1 0 R >>\nstartxref\n${inicioXref}\n%%EOF\n`);

  const texto = partes.join('');
  const bytes = new Uint8Array(texto.length);
  for (let i = 0; i < texto.length; i++) bytes[i] = texto.charCodeAt(i) & 0xff;
  return bytes;
}

export function cotizacionPdfFileName(tender: TenderProcess): string {
  const proceso = String(tender.nroProceso || 'proceso').replace(/[^A-Za-z0-9-]+/g, '-');
  return `cotizacion-por-item-${proceso}.pdf`;
}

/** Dispara la descarga del PDF en el navegador. */
export function downloadCotizacionPdf(tender: TenderProcess): void {
  const bytes = buildCotizacionPdf(tender);
  const blob = new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = cotizacionPdfFileName(tender);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
