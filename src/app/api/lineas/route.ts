import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import { LICITACIONES_CACHE_TAG, saveCotizacionLineas } from '@/lib/google-sheets';
import type { CostLine } from '@/types/comprar';

/**
 * Guarda los renglones propios de costo de un proceso (pestaña Cotizacion_Lineas).
 * Cada renglón dice a qué ítem del pliego está asignado; vacío = sin asignar.
 */
export async function PUT(request: Request) {
  const startedAt = performance.now();
  try {
    const body = (await request.json()) as { nroProceso?: string; lineas?: CostLine[] };
    const nroProceso = String(body.nroProceso || '').trim();
    if (!nroProceso) {
      return NextResponse.json({ ok: false, error: 'Falta nroProceso' }, { status: 400 });
    }

    const lineas = Array.isArray(body.lineas) ? body.lineas : [];
    const result = await saveCotizacionLineas(nroProceso, lineas);
    revalidateTag(LICITACIONES_CACHE_TAG);
    metric('cotizacion.lineas', 1, { outcome: 'success' });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    metric('cotizacion.lineas', 1, { outcome: 'error' });
    const message = err instanceof Error ? err.message : 'Error guardando los renglones';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  } finally {
    metric('cotizacion.lineas.duration_ms', performance.now() - startedAt);
  }
}
