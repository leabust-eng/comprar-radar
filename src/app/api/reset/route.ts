import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import {
  LICITACIONES_CACHE_TAG,
  saveCotizacionItems,
  saveCotizacionLineas,
  saveOfertasAlternativas,
} from '@/lib/google-sheets';

/**
 * Borra toda la carga de cotización de UN proceso: costo propio, margen, marca,
 * renglones de costo (incluidos los importados del proveedor) y ofertas
 * alternativas. El proceso en sí no se toca: sigue abierto y vacío.
 *
 * El margen es un solo campo del ítem y lo comparten las pestañas 2 y 4, así que
 * se borra para las dos. Otros procesos no se tocan: los renglones de costo y las
 * ofertas se reemplazan por proceso, y los ítems se mandan explícitos desde el panel.
 */
export async function POST(request: Request) {
  const startedAt = performance.now();
  try {
    const body = (await request.json()) as { nroProceso?: string; ids?: string[] };
    const nroProceso = String(body.nroProceso || '').trim();
    const ids = Array.isArray(body.ids)
      ? body.ids.map((id) => String(id || '').trim()).filter(Boolean)
      : [];

    if (!nroProceso) {
      return NextResponse.json({ ok: false, error: 'Falta nroProceso' }, { status: 400 });
    }
    if (ids.length === 0) {
      return NextResponse.json({ ok: false, error: 'Falta la lista de ítems' }, { status: 400 });
    }
    if (ids.length > 1000) {
      return NextResponse.json(
        { ok: false, error: 'Son demasiados ítems en una sola operación (máximo 1000)' },
        { status: 400 }
      );
    }

    const items = await saveCotizacionItems(
      ids.map((idUnicoItem) => ({
        idUnicoItem,
        costoUnitarioPropio: 0,
        margenPct: 0,
        marcaProveedorOferta: '',
      }))
    );

    const lineas = await saveCotizacionLineas(nroProceso, []);
    const ofertas = await saveOfertasAlternativas(nroProceso, []);

    revalidateTag(LICITACIONES_CACHE_TAG);
    metric('cotizacion.reset', 1, { outcome: 'success' });

    return NextResponse.json({
      ok: true,
      items,
      lineas,
      ofertas,
      persistedToSheet: Boolean(items.persistedToSheet || lineas.persistedToSheet),
    });
  } catch (err) {
    metric('cotizacion.reset', 1, { outcome: 'error' });
    const message = err instanceof Error ? err.message : 'Error borrando la carga del proceso';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  } finally {
    metric('cotizacion.reset.duration_ms', performance.now() - startedAt);
  }
}
