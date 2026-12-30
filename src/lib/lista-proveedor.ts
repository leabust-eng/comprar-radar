import type { CostLine, TenderProcess } from '@/types/comprar';

/**
 * Circuito con el proveedor de la pestaña 4.
 *
 * Salida: lista con código, detalle, cantidad y unidad, sin ningún precio.
 * Entrada: el mismo archivo vuelto con el costo del proveedor. El match es por
 * código de renglón (idUnicoItem), no por posición ni por descripción, así que
 * el proveedor puede reordenar o agregar filas sin romper nada.
 */

/** Marca de los renglones de costo que carga el importador, para poder actualizarlos. */
export const DESCRIPCION_PRECIO_PROVEEDOR = 'Precio proveedor';

export interface ListaProveedor {
  headers: string[];
  rows: string[][];
}

export function buildListaProveedor(
  tender: TenderProcess,
  soloEstos?: TenderProcess['items']
): ListaProveedor {
  const base = soloEstos && soloEstos.length > 0 ? soloEstos : tender.items;
  const items = [...base].sort((a, b) => a.nroItem - b.nroItem);
  return {
    // Las dos últimas columnas van vacías a propósito: las completa el proveedor.
    headers: [
      'Código',
      'Código SIBYS',
      'Código de gasto',
      'Detalle',
      'Cantidad',
      'Unidad',
      'Precio unitario',
      'Plazo de entrega',
    ],
    rows: items.map((it) => [
      it.idUnicoItem,
      it.codigoSibys || '',
      it.objetoGasto || '',
      it.descripcion,
      String(it.cantidad),
      it.unidadMedida,
      '',
      '',
    ]),
  };
}

export function listaProveedorFileName(tender: TenderProcess): string {
  const proceso = String(tender.nroProceso || 'proceso').replace(/[^A-Za-z0-9-]+/g, '-');
  return `lista-proveedor-${proceso}.xlsx`;
}

/* ------------------------------------------------------------------ */
/* Lectura del archivo que vuelve                                      */
/* ------------------------------------------------------------------ */

export interface PrecioProveedor {
  codigo: string;
  codigoSibys: string;
  precio: number;
  fila: number;
}

export interface FilaArchivo {
  codigo: string;
  /** Código SIBYS del producto, si el archivo trae esa columna. */
  codigoSibys: string;
  detalle: string;
  cantidad: string;
  precio: number | null;
  fila: number;
}

export interface LecturaLista {
  ok: boolean;
  error?: string;
  precios: PrecioProveedor[];
  /** Códigos que vinieron en el archivo pero sin un precio legible. */
  sinPrecio: string[];
  /** Todas las filas con código, para la tabla de revisión. */
  filas: FilaArchivo[];
}

function normalizar(valor: string): string {
  return (valor ?? '')
    .toString()
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function esColumnaCodigo(celda: string): boolean {
  const t = normalizar(celda);
  return /^(codigo|cod|cod\.|codigo articulo|codigo de articulo|articulo|sku|codigo item|codigo del item|codigo renglon)$/.test(
    t
  ) || /codigo/.test(t);
}

function esColumnaPrecio(celda: string): boolean {
  const t = normalizar(celda);
  return /precio|costo|unitario|importe|valor/.test(t) && !/cantidad|cant\b/.test(t);
}

/** "1.234,56" / "$ 1.234,56" / "1234.56" / "1234" -> número. */
export function parsePrecio(texto: string): number | null {
  let t = (texto ?? '').toString().replace(/[$\s\u00a0]/g, '');
  if (!t) return null;
  const negativo = /^\(.*\)$/.test(t);
  t = t.replace(/[()]/g, '');

  const tieneComa = t.includes(',');
  const tienePunto = t.includes('.');

  if (tieneComa && tienePunto) {
    t = t.lastIndexOf(',') > t.lastIndexOf('.') ? t.replace(/\./g, '').replace(',', '.') : t.replace(/,/g, '');
  } else if (tieneComa) {
    t = t.replace(',', '.');
  } else if (tienePunto) {
    const partes = t.split('.');
    // "1.234" sin decimales se lee como miles; "1234.5" o "1234.56" como decimal.
    if (partes.length > 2 || (partes[1]?.length ?? 0) === 3) t = t.replace(/\./g, '');
  }

  const n = Number(t);
  if (!Number.isFinite(n)) return null;
  return negativo ? -n : n;
}

/**
 * Busca en la planilla la columna de código y la de precio. La fila de
 * encabezados puede estar en cualquier lado de las primeras 15 filas.
 */
export function leerPreciosProveedor(rows: string[][]): LecturaLista {
  const vacio: LecturaLista = { ok: false, precios: [], sinPrecio: [], filas: [] };
  if (!rows || rows.length === 0) {
    return { ...vacio, error: 'El archivo está vacío.' };
  }

  let headerRow = -1;
  let codeCol = -1;
  let priceCol = -1;

  const limite = Math.min(rows.length, 15);
  for (let r = 0; r < limite && headerRow < 0; r++) {
    const fila = rows[r] ?? [];
    const idxCodigo = fila.findIndex((c) => esColumnaCodigo(c));
    const idxPrecio = fila.findIndex((c) => esColumnaPrecio(c));
    if (idxCodigo >= 0 && idxPrecio >= 0) {
      headerRow = r;
      codeCol = idxCodigo;
      priceCol = idxPrecio;
    }
  }

  if (headerRow < 0) {
    return {
      ...vacio,
      error:
        'No encontré las columnas. El archivo tiene que tener una columna de código (Código) y otra de precio (Precio o Costo).',
    };
  }

  const encabezado = rows[headerRow] ?? [];
  const sibysCol = encabezado.findIndex((c) => /sibys/.test(normalizar(c)));
  const detalleCol = encabezado.findIndex((c) => /detalle|descrip|especific|producto|articulo/.test(normalizar(c)));
  const cantidadCol = encabezado.findIndex((c) => /cantidad|cant\.?$/.test(normalizar(c)));

  const precios: PrecioProveedor[] = [];
  const sinPrecio: string[] = [];
  const filas: FilaArchivo[] = [];

  for (let r = headerRow + 1; r < rows.length; r++) {
    const fila = rows[r] ?? [];
    const codigo = (fila[codeCol] ?? '').toString().trim();
    if (!codigo) continue;
    const precio = parsePrecio(fila[priceCol] ?? '');
    filas.push({
      codigo,
      codigoSibys: sibysCol >= 0 ? String(fila[sibysCol] ?? '').trim() : '',
      detalle: detalleCol >= 0 ? String(fila[detalleCol] ?? '').trim() : '',
      cantidad: cantidadCol >= 0 ? String(fila[cantidadCol] ?? '').trim() : '',
      precio,
      fila: r + 1,
    });
    if (precio === null) {
      sinPrecio.push(codigo);
      continue;
    }
    precios.push({
      codigo,
      codigoSibys: sibysCol >= 0 ? String(fila[sibysCol] ?? '').trim() : '',
      precio,
      fila: r + 1,
    });
  }

  if (precios.length === 0 && sinPrecio.length === 0) {
    return { ...vacio, error: 'El archivo no tiene renglones con código y precio.' };
  }

  return { ok: true, precios, sinPrecio, filas };
}

/* ------------------------------------------------------------------ */
/* Carga de los precios en los renglones del proceso                   */
/* ------------------------------------------------------------------ */

export interface ResultadoImportacion {
  lineas: CostLine[];
  aplicados: number;
  noEncontrados: string[];
  /** Códigos SIBYS que aparecen en más de un renglón: no se adivina, quedan sin asignar. */
  ambiguos: string[];
  /** Renglones que ya tenían otros renglones de costo además del proveedor. */
  conOtrosRenglones: number;
}

/** Índice de códigos SIBYS: solo sirve para asignar cuando el código es único. */
function indiceSibys(tender: TenderProcess): Map<string, TenderProcess['items']> {
  const mapa = new Map<string, TenderProcess['items']>();
  for (const it of tender.items) {
    const clave = normalizar(it.codigoSibys || '');
    if (!clave) continue;
    const lista = mapa.get(clave);
    if (lista) lista.push(it);
    else mapa.set(clave, [it]);
  }
  return mapa;
}

function idLineaProveedor(idUnicoItem: string): string {
  return `PROV-${idUnicoItem}`;
}

/**
 * Convierte cada precio del proveedor en un renglón de costo del ítem que le
 * corresponde. La cantidad del renglón es la cantidad del pliego, así el costo
 * unitario del ítem queda igual al precio que mandó el proveedor.
 */
export function aplicarPreciosProveedor(
  tender: TenderProcess,
  precios: PrecioProveedor[],
  lineasActuales: CostLine[]
): ResultadoImportacion {
  const porId = new Map(tender.items.map((it) => [normalizar(it.idUnicoItem), it]));
  const porRenglon = new Map(tender.items.map((it) => [`r${it.nroItem}`, it]));
  const porSibys = indiceSibys(tender);
  const lineas = [...lineasActuales];
  const noEncontrados: string[] = [];
  const ambiguos: string[] = [];
  const tocados = new Set<string>();
  let aplicados = 0;
  let conOtrosRenglones = 0;

  for (const p of precios) {
    const clave = normalizar(p.codigo);
    let item = porId.get(clave);
    if (!item) {
      const sufijo = clave.match(/-r(\d+)$/)?.[1];
      if (sufijo) item = porRenglon.get(`r${sufijo}`);
    }
    if (!item) {
      // Si el código interno no vino, se intenta por SIBYS, pero solo si es único.
      const sibys = porSibys.get(normalizar(p.codigoSibys || ''));
      if (sibys && sibys.length === 1) item = sibys[0];
      else if (sibys && sibys.length > 1) {
        ambiguos.push(p.codigoSibys);
        continue;
      }
    }
    if (!item) {
      noEncontrados.push(p.codigo);
      continue;
    }
    if (tocados.has(item.idUnicoItem)) continue;
    tocados.add(item.idUnicoItem);

    const idLinea = idLineaProveedor(item.idUnicoItem);
    const indice = lineas.findIndex((l) => l.idLinea === idLinea);
    const nueva: CostLine = {
      idLinea,
      nroProceso: tender.nroProceso,
      descripcion: DESCRIPCION_PRECIO_PROVEEDOR,
      tipo: 'Material',
      unidad: item.unidadMedida || 'un',
      cantidad: item.cantidad > 0 ? item.cantidad : 1,
      costoUnitario: p.precio,
      idUnicoItem: item.idUnicoItem,
      idOferta: '',
    };

    if (indice >= 0) lineas[indice] = nueva;
    else lineas.push(nueva);

    aplicados++;
    const otros = lineas.filter(
      (l) => l.idUnicoItem === item.idUnicoItem && l.idLinea !== idLinea
    );
    if (otros.length > 0) conOtrosRenglones++;
  }

  return { lineas, aplicados, noEncontrados, ambiguos, conOtrosRenglones };
}

/* ------------------------------------------------------------------ */
/* Tabla de revisión de lo que entró                                   */
/* ------------------------------------------------------------------ */

export type EstadoRevision = 'con-precio' | 'sin-precio' | 'ajeno' | 'ambiguo';

export interface FilaRevision {
  codigo: string;
  detalle: string;
  cantidad: string;
  costoUnitario: number | null;
  estado: EstadoRevision;
}

/** Clasifica cada fila del archivo: con precio, sin precio o código de otro proceso. */
export function revisarImportacion(
  tender: TenderProcess,
  filas: FilaArchivo[]
): FilaRevision[] {
  const porId = new Map(tender.items.map((it) => [normalizar(it.idUnicoItem), it]));
  const porRenglon = new Map(tender.items.map((it) => [`r${it.nroItem}`, it]));
  const porSibys = indiceSibys(tender);

  return filas.map((f) => {
    const clave = normalizar(f.codigo);
    let item = porId.get(clave);
    if (!item) {
      const sufijo = clave.match(/-r(\d+)$/)?.[1];
      if (sufijo) item = porRenglon.get(`r${sufijo}`);
    }
    let ambiguo = false;
    if (!item) {
      const sibys = porSibys.get(normalizar(f.codigoSibys || ''));
      if (sibys && sibys.length === 1) item = sibys[0];
      else if (sibys && sibys.length > 1) ambiguo = true;
    }
    const estado: EstadoRevision = ambiguo
      ? 'ambiguo'
      : !item
        ? 'ajeno'
        : f.precio === null
          ? 'sin-precio'
          : 'con-precio';
    return {
      codigo: f.codigo || f.codigoSibys,
      detalle: item
        ? item.descripcion
        : ambiguo
          ? `${f.detalle || 'Producto'} · SIBYS repetido en varios renglones`
          : f.detalle || '(no está en este proceso)',
      cantidad: item ? String(item.cantidad) : f.cantidad,
      costoUnitario: item ? f.precio : null,
      estado,
    };
  });
}
