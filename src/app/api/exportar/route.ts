import { NextResponse } from 'next/server';
import { getRawSheetTab } from '@/lib/google-sheets';

export const dynamic = 'force-dynamic';

const NO_STORE = { 'Cache-Control': 'no-store' } as const;

function normalizeHeader(header: string): string {
  return (header || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

/**
 * Datos crudos de la planilla para armar el Excel en el navegador.
 * No genera el archivo: solo entrega las filas tal cual están en el Sheet.
 */
export async function GET(request: Request) {
  const { searchParams } = new URL(request.url);
  const tab = searchParams.get('tab') === 'items' ? 'Items' : 'Licitaciones';
  const proceso = (searchParams.get('proceso') || '').trim();

  try {
    const data = await getRawSheetTab(tab);

    if (tab === 'Items' && proceso) {
      let index = data.headers.findIndex((h) => normalizeHeader(h) === 'nproceso');
      if (index < 0) index = 0;
      const rows = data.rows.filter((row) => (row[index] ?? '').trim() === proceso);
      return NextResponse.json(
        { ok: true, headers: data.headers, rows },
        { headers: NO_STORE }
      );
    }

    return NextResponse.json(
      { ok: true, headers: data.headers, rows: data.rows },
      { headers: NO_STORE }
    );
  } catch (error) {
    console.error('[comprar-radar] No se pudo leer la planilla para exportar:', error);
    return NextResponse.json(
      { ok: false, error: 'No pudimos leer la planilla' },
      { status: 502, headers: NO_STORE }
    );
  }
}
