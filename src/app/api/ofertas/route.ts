import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import { LICITACIONES_CACHE_TAG, saveOfertasAlternativas } from '@/lib/google-sheets';
import type { OfertaAlternativa } from '@/types/comprar';

/**
 * Guarda las ofertas alternativas de los renglones de un proceso.
 * La oferta básica no se guarda acá: sigue siendo la del renglón.
 */
export async function PUT(request: Request) {
  const startedAt = performance.now();
  try {
    const body = (await request.json()) as {
      nroProceso?: string;
      ofertas?: OfertaAlternativa[];
    };
    const nroProceso = String(body.nroProceso || '').trim();
    if (!nroProceso) {
      return NextResponse.json({ ok: false, error: 'Falta nroProceso' }, { status: 400 });
    }

    const ofertas = Array.isArray(body.ofertas) ? body.ofertas : [];
    const result = await saveOfertasAlternativas(nroProceso, ofertas);
    revalidateTag(LICITACIONES_CACHE_TAG);
    metric('cotizacion.ofertas', 1, { outcome: 'success' });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    metric('cotizacion.ofertas', 1, { outcome: 'error' });
    const message = err instanceof Error ? err.message : 'Error guardando las ofertas';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  } finally {
    metric('cotizacion.ofertas.duration_ms', performance.now() - startedAt);
  }
}
