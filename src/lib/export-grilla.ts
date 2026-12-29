import type { TenderProcess } from '@/types/comprar';

/**
 * Grilla de precios para cargar en el portal de COMPR.AR.
 * Un renglón por fila, en el mismo orden que la grilla del portal (N° de renglón
 * de menor a mayor), con el precio unitario de la oferta básica y de cada
 * alternativa, y la marca cuando se cargó.
 */

export interface GrillaPrecios {
  headers: string[];
  rows: string[][];
}

/** Cantidad máxima de alternativas que tiene un renglón de este proceso. */
export function maxAlternativas(tender: TenderProcess): number {
  return tender.items.reduce(
    (acc, it) => Math.max(acc, (it.ofertasAlternativas ?? []).length),
    0
  );
}

/** Precio unitario de oferta de un renglón para una oferta ('' = básica). */
export function precioUnitarioDeOferta(
  tender: TenderProcess,
  idUnicoItem: string,
  idOferta: string
): number | null {
  const item = tender.items.find((it) => it.idUnicoItem === idUnicoItem);
  if (!item) return null;
  const lineas = (tender.lineasCosto ?? []).filter(
    (l) => l.idUnicoItem === idUnicoItem && (l.idOferta || '') === idOferta
  );
  if (lineas.length === 0) return null;
  const costo = lineas.reduce(
    (acc, l) => acc + (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0),
    0
  );
  const cantidad = item.cantidad > 0 ? item.cantidad : 1;
  const margen =
    idOferta === ''
      ? Number(item.margenPct) || 0
      : Number(item.ofertasAlternativas.find((o) => o.idOferta === idOferta)?.margenPct) || 0;
  return (costo / cantidad) * (1 + margen / 100);
}

function precioTexto(valor: number | null): string {
  if (valor === null) return '';
  return valor.toLocaleString('es-AR', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

export function buildGrillaPrecios(tender: TenderProcess): GrillaPrecios {
  const items = [...tender.items].sort((a, b) => a.nroItem - b.nroItem);
  const maxAlt = maxAlternativas(tender);

  const headers = [
    'Renglón',
    'Descripción del pliego',
    'Unidad',
    'Cantidad',
    'Precio básico',
    'Marca básica',
  ];
  for (let i = 1; i <= maxAlt; i++) {
    headers.push(`Alternativa ${i}`, `Marca alternativa ${i}`);
  }

  const rows = items.map((it) => {
    const alts = it.ofertasAlternativas ?? [];
    const fila: string[] = [
      String(it.nroItem),
      it.descripcion,
      it.unidadMedida,
      String(it.cantidad),
      precioTexto(precioUnitarioDeOferta(tender, it.idUnicoItem, '')),
      it.marcaProveedorOferta || '',
    ];
    for (let i = 0; i < maxAlt; i++) {
      const oferta = alts[i];
      fila.push(
        oferta ? precioTexto(precioUnitarioDeOferta(tender, it.idUnicoItem, oferta.idOferta)) : '',
        oferta
          ? oferta.marca ||
            (oferta.etiqueta && oferta.etiqueta !== `Alternativa ${i + 1}` ? oferta.etiqueta : '')
          : ''
      );
    }
    return fila;
  });

  return { headers, rows };
}

export function grillaFileName(tender: TenderProcess): string {
  const proceso = String(tender.nroProceso || 'proceso').replace(/[^A-Za-z0-9-]+/g, '-');
  return `grilla-precios-${proceso}.xlsx`;
}
