import { revalidateTag } from 'next/cache';
import { NextResponse } from 'next/server';
import { metric } from '@vercel/functions';
import { getCachedDashboardDataset, LICITACIONES_CACHE_TAG } from '@/lib/google-sheets';

/**
 * Webhook para que tu IA Agéntica invalide la caché de Vercel apenas termine de actualizar Google Sheets.
 * Ejemplo desde tu agente:
 *   POST https://tu-panel.vercel.app/api/revalidate
 *   Headers: { "Authorization": "Bearer TU_SYNC_WEBHOOK_SECRET" }
 */
export async function POST(request: Request) {
  const configuredSecret = (process.env.SYNC_WEBHOOK_SECRET || '').trim();

  if (configuredSecret) {
    const authHeader = request.headers.get('authorization') || '';
    const customHeader = request.headers.get('x-webhook-secret') || '';
    const bearerToken = authHeader.startsWith('Bearer ')
      ? authHeader.slice('Bearer '.length).trim()
      : '';

    if (bearerToken !== configuredSecret && customHeader !== configuredSecret) {
      metric('webhook.revalidated', 1, { outcome: 'unauthorized' });
      return NextResponse.json(
        { ok: false, error: 'Token de webhook inválido o ausente' },
        { status: 401 }
      );
    }
  }

  revalidateTag(LICITACIONES_CACHE_TAG);
  const fresh = await getCachedDashboardDataset();
  metric('webhook.revalidated', 1, { outcome: 'success' });

  return NextResponse.json({
    ok: true,
    revalidatedAt: fresh.syncedAtIso,
    totalProcesos: fresh.totalProcesos,
    totalRenglonesSheet: fresh.totalRenglonesSheet,
    sourceMode: fresh.sourceMode,
  });
}
