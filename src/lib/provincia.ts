/**
 * Provincia de entrega: normalización y marca NOA.
 *
 * La planilla trae la columna "Provincia / Localidad" con formatos distintos:
 *   "Santiago del Estero - Santiago del Estero", "Ciudad Autónoma de Buenos Aires",
 *   "CABA / Área Material", "Sin determinar" o vacío.
 * Para el filtro del panel usamos solo la provincia (lo que va antes del guion).
 */

export const PROVINCIAS_NOA = [
  'Tucumán',
  'Salta',
  'Santiago del Estero',
  'Catamarca',
  'Jujuy',
  'La Rioja',
];

export const SIN_DETERMINAR = 'Sin determinar';

function slug(value: string | undefined): string {
  return (value || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]/g, '');
}

const NOA_KEYS = new Set(PROVINCIAS_NOA.map((p) => slug(p)));

const CABA_KEYS = new Set([
  'caba',
  'ciudadautonomadebuenosaires',
  'capitalfederal',
  'ciudaddbsas',
]);

export function normalizarProvincia(raw: string | undefined): string {
  const txt = (raw || '').trim();
  if (!txt) return SIN_DETERMINAR;

  const base = txt
    .split(' - ')[0]
    .split(' – ')[0]
    .split(' / ')[0]
    .split(',')[0]
    .trim();

  const key = slug(base);
  if (!key || key === 'sindeterminar' || key === 'sd') return SIN_DETERMINAR;
  if (CABA_KEYS.has(key)) return 'CABA';
  return base;
}

export function esProvinciaNoa(raw: string | undefined): boolean {
  return NOA_KEYS.has(slug(normalizarProvincia(raw)));
}

/** Lee un Sí/No de la planilla ("Sí", "Si", "S", "X", "1"). */
export function parseFlagSiNo(raw: string | undefined): boolean {
  const key = slug(raw);
  return key === 'si' || key === 's' || key === 'x' || key === '1' || key === 'true' || key === 'noa';
}
