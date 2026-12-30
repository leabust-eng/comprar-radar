import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import {
  LICITACIONES_CACHE_TAG,
  saveCotizacionItem,
  saveCotizacionItems,
  saveGestionInterna,
} from '@/lib/google-sheets';
import type { EstadoInterno } from '@/types/comprar';

type PatchPayload =
  | {
      kind: 'proceso';
      nroProceso: string;
      estadoInterno: EstadoInterno;
      responsable: string;
      notasEquipo: string;
    }
  | {
      kind: 'item';
      idUnicoItem: string;
      costoUnitarioPropio: number;
      margenPct: number;
      marcaProveedorOferta?: string;
    }
  | {
      kind: 'items';
      items: {
        idUnicoItem: string;
        costoUnitarioPropio: number;
        margenPct: number;
        marcaProveedorOferta?: string;
      }[];
    };

export async function PATCH(request: Request) {
  const startedAt = performance.now();
  try {
    const body = (await request.json()) as PatchPayload;

    if (body.kind === 'proceso') {
      if (!body.nroProceso) {
        return NextResponse.json({ ok: false, error: 'Falta nroProceso' }, { status: 400 });
      }
      const result = await saveGestionInterna({
        nroProceso: body.nroProceso,
        estadoInterno: body.estadoInterno,
        responsable: body.responsable || '',
        notasEquipo: body.notasEquipo || '',
      });
      revalidateTag(LICITACIONES_CACHE_TAG);
      metric('gestion.updated', 1, { kind: 'proceso', outcome: 'success' });
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.kind === 'item') {
      if (!body.idUnicoItem) {
        return NextResponse.json({ ok: false, error: 'Falta idUnicoItem' }, { status: 400 });
      }
      const result = await saveCotizacionItem({
        idUnicoItem: body.idUnicoItem,
        costoUnitarioPropio: Number(body.costoUnitarioPropio) || 0,
        margenPct: Number(body.margenPct) || 0,
        marcaProveedorOferta: body.marcaProveedorOferta,
      });
      revalidateTag(LICITACIONES_CACHE_TAG);
      metric('gestion.updated', 1, { kind: 'item', outcome: 'success' });
      return NextResponse.json({ ok: true, ...result });
    }

    if (body.kind === 'items') {
      const items = Array.isArray(body.items) ? body.items : [];
      if (items.length === 0) {
        return NextResponse.json(
          { ok: false, error: 'No hay renglones para guardar' },
          { status: 400 }
        );
      }
      if (items.length > 1000) {
        return NextResponse.json(
          { ok: false, error: 'Son demasiados renglones en una sola operación (máximo 1000)' },
          { status: 400 }
        );
      }
      const result = await saveCotizacionItems(
        items.map((it) => ({
          idUnicoItem: String(it.idUnicoItem || '').trim(),
          costoUnitarioPropio: Number(it.costoUnitarioPropio) || 0,
          margenPct: Number(it.margenPct) || 0,
          marcaProveedorOferta: it.marcaProveedorOferta,
        }))
      );
      revalidateTag(LICITACIONES_CACHE_TAG);
      metric('gestion.updated', items.length, { kind: 'items', outcome: 'success' });
      return NextResponse.json({ ok: true, ...result });
    }

    return NextResponse.json({ ok: false, error: 'Tipo de operación inválido' }, { status: 400 });
  } catch (err) {
    metric('gestion.updated', 1, { kind: 'unknown', outcome: 'error' });
    const message = err instanceof Error ? err.message : 'Error guardando cambios';
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  } finally {
    metric('gestion.duration_ms', performance.now() - startedAt);
  }
}
