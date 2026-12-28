import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import { LICITACIONES_CACHE_TAG, saveSeleccionExport } from '@/lib/google-sheets';
import type { SeleccionTipo } from '@/lib/google-sheets';

interface SeleccionPayload {
  tipo: SeleccionTipo;
  claves: string[];
  marcado: boolean;
}

/**
 * Marca o destilda licitaciones / renglones para exportar a Excel.
 * La marca queda guardada en la pestaña Seleccion_Export de la planilla.
 */
export async function PATCH(request: Request) {
  const startedAt = performance.now();
  try {
    const body = (await request.json()) as SeleccionPayload;

    if (body.tipo !== 'licitacion' && body.tipo !== 'item') {
      return NextResponse.json({ ok: false, error: 'Tipo inválido' }, { status: 400 });
    }

    const claves = Array.isArray(body.claves)
      ? body.claves.map((c) => String(c || '').trim()).filter(Boolean)
      : [];

    if (claves.length === 0) {
      return NextResponse.json({ ok: false, error: 'Faltan claves' }, { status: 400 });
    }

    const result = await saveSeleccionExport(
      claves.map((clave) => ({ tipo: body.tipo, clave, marcado: Boolean(body.marcado) }))
    );

    revalidateTag(LICITACIONES_CACHE_TAG);
    metric('seleccion.updated', claves.length, { kind: body.tipo, outcome: 'success' });
    return NextResponse.json({ ok: true, ...result });
  } catch (err) {
    metric('seleccion.updated', 1, { kind: 'unknown', outcome: 'error' });
    const message = err instanceof Error ? err.message : 'No se pudo guardar la selección';
    console.error('[comprar-radar] No se pudo guardar la selección:', message);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  } finally {
    metric('seleccion.duration_ms', performance.now() - startedAt);
  }
}
