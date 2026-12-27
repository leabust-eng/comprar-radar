import type {
  ParsedSibysAttribute,
  TipoCompraIA,
  UrgencyCategory,
} from '@/types/comprar';

const IGNORED_VALUES = new Set([
  'SIN VALOR',
  'NO CORRESPONDE',
  'NO APLICA',
  'SIN',
  'NO ESPECIFICADO POR FABRICANTE',
  'NO ESPECIFICADA X FABRICANTE',
]);

/**
 * Parsea la descripción semi-estructurada del catálogo SIBYS de COMPR.AR
 * Ejemplo: "PINTURAS; TIPO: LATEX, PRESENTACION: ENVASE X 20 L, PORCENTAJE DE PLOMO: 0 %"
 */
export function parseSibysDescription(raw: string): {
  familiaProducto: string;
  atributos: ParsedSibysAttribute[];
} {
  const clean = (raw || '').trim();
  if (!clean) {
    return { familiaProducto: 'ÍTEM SIN DESCRIPCIÓN', atributos: [] };
  }

  const semiIdx = clean.indexOf(';');
  if (semiIdx === -1) {
    return { familiaProducto: clean, atributos: [] };
  }

  const familiaProducto = clean.slice(0, semiIdx).trim();
  const attrString = clean.slice(semiIdx + 1).trim();
  const atributos: ParsedSibysAttribute[] = [];
  const seenKeys = new Set<string>();

  for (const segment of attrString.split(',')) {
    const colonIdx = segment.indexOf(':');
    if (colonIdx === -1) continue;
    const key = segment.slice(0, colonIdx).trim();
    const value = segment
      .slice(colonIdx + 1)
      .replace(/\s*Ver más$/i, '…')
      .trim();

    if (!key || !value || IGNORED_VALUES.has(value.toUpperCase())) continue;
    if (seenKeys.has(key.toUpperCase())) continue;
    seenKeys.add(key.toUpperCase());
    atributos.push({ key, value });
  }

  return { familiaProducto, atributos };
}

export function classifyObjetoGasto(
  objetoGasto: string
): 'Bienes de consumo' | 'Servicios no personales' | 'Bienes de uso / Obra' | 'Otro' {
  const trimmed = (objetoGasto || '').trim();
  if (trimmed.startsWith('2.')) return 'Bienes de consumo';
  if (trimmed.startsWith('3.')) return 'Servicios no personales';
  if (trimmed.startsWith('4.')) return 'Bienes de uso / Obra';
  return 'Otro';
}

/**
 * Clasificador heurístico/IA que corrige los "rubros sucios" de COMPR.AR
 * (por ejemplo, medicamentos, librería o limpieza publicados bajo FERRETERÍA).
 */
export function inferRubroAndRelevance(
  objeto: string,
  rubroComprar: string,
  sampleGastos: string[]
): {
  rubroRealIA: string;
  tipoCompraIA: TipoCompraIA;
  esRuidoCatalogacion: boolean;
  scoreRelevanciaIA: number;
} {
  const text = objeto.toUpperCase();
  const hasServices = sampleGastos.some((g) => g.startsWith('3.'));
  const hasObraOrCap = sampleGastos.some((g) => g.startsWith('4.2.'));

  let tipoCompraIA: TipoCompraIA = 'Materiales';
  if (hasServices && sampleGastos.length === 1) {
    tipoCompraIA = 'Servicios';
  } else if (hasServices || hasObraOrCap || /MÓDULOS|OBRA|INFRAESTRUCTURA|MANTENIMIENTO SERV/.test(text)) {
    tipoCompraIA = hasServices || hasObraOrCap ? 'Obra / Mixto' : 'Materiales';
  }

  // Detectar ruido evidente (Salud, Limpieza, Librería) cargado bajo Ferretería/Construcción
  if (
    /MEDIC|ANTICUERPO|ANTISUERO|HEMATIC|DESCARTABLES - INP|HOSPITAL MILITAR|INAME/.test(text)
  ) {
    return {
      rubroRealIA: 'Salud, Laboratorio y Farmacia (Ruido)',
      tipoCompraIA,
      esRuidoCatalogacion: true,
      scoreRelevanciaIA: 12,
    };
  }

  if (/LIMPIEZA/.test(text)) {
    return {
      rubroRealIA: 'Limpieza e Higiene Institucional (Ruido)',
      tipoCompraIA,
      esRuidoCatalogacion: true,
      scoreRelevanciaIA: 22,
    };
  }

  if (/LIBRERIA|LIBRERÍA|PAPELER/.test(text)) {
    return {
      rubroRealIA: 'Librería e Insumos de Oficina (Ruido)',
      tipoCompraIA,
      esRuidoCatalogacion: true,
      scoreRelevanciaIA: 18,
    };
  }

  if (/DATACENTER|NETWORKING|SERVIDOR|TECNOLÓGICA|TECNOLOGICA/.test(text)) {
    return {
      rubroRealIA: 'IT, Redes y Herramientas Técnicas',
      tipoCompraIA: hasServices ? 'Obra / Mixto' : tipoCompraIA,
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 78,
    };
  }

  if (/REPUESTOS|TRACTORES|MOTO GUADAÑA|CAMION/.test(text)) {
    return {
      rubroRealIA: 'Repuestos Automotor y Maquinaria',
      tipoCompraIA: 'Materiales',
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 74,
    };
  }

  if (/PINTUR/.test(text)) {
    return {
      rubroRealIA: 'Pinturería e Impermeabilización',
      tipoCompraIA: 'Materiales',
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 96,
    };
  }

  if (/ELÉCTRIC|ELECTRIC|DISYUNTOR|TERMOMAGN|CABLE/.test(text)) {
    return {
      rubroRealIA: 'Electricidad, Tableros e Iluminación',
      tipoCompraIA: 'Materiales',
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 95,
    };
  }

  if (/SANITARIO/.test(text)) {
    return {
      rubroRealIA: 'Sanitarios, Plomería y Termofusión',
      tipoCompraIA: 'Materiales',
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 94,
    };
  }

  if (/MÓDULOS HABITACIONALES|OBRA/.test(text)) {
    return {
      rubroRealIA: 'Obra Civil y Módulos Habitacionales',
      tipoCompraIA: 'Obra / Mixto',
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 93,
    };
  }

  if (/HERRAMIENTA|CARPINTER/.test(text)) {
    return {
      rubroRealIA: 'Herramientas, Taller y Carpintería',
      tipoCompraIA: 'Materiales',
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 92,
    };
  }

  if (/PROTECCIÓN PERSONAL|SEGURIDAD|SEÑALAMIENTO/.test(text)) {
    return {
      rubroRealIA: 'EPP, Seguridad Industrial y Vial',
      tipoCompraIA: 'Materiales',
      esRuidoCatalogacion: false,
      scoreRelevanciaIA: 86,
    };
  }

  return {
    rubroRealIA: rubroComprar.includes('CONSTRUCCIÓN')
      ? 'Construcción y Ferretería General'
      : 'Ferretería y Mantenimiento Edilicio',
    tipoCompraIA,
    esRuidoCatalogacion: false,
    scoreRelevanciaIA: 95,
  };
}

/**
 * Parsea fecha DD/MM/YYYY y hora HH:MM de Argentina (-03:00) y detecta anomalías como 19/06/3015.
 */
export function evaluateOpeningUrgency(
  fechaDDMMYYYY: string,
  horaHHMM: string,
  referenceNowMs: number = Date.now()
): {
  timestampMs: number | null;
  categoria: UrgencyCategory;
  etiqueta: string;
} {
  const parts = (fechaDDMMYYYY || '').trim().split('/');
  if (parts.length !== 3) {
    return { timestampMs: null, categoria: 'ANOMALIA', etiqueta: 'Fecha inválida' };
  }

  const day = Number(parts[0]);
  const month = Number(parts[1]);
  const year = Number(parts[2]);

  if (!day || !month || !year) {
    return { timestampMs: null, categoria: 'ANOMALIA', etiqueta: 'Fecha sin formato' };
  }

  if (year > 2100 || year < 2020) {
    return {
      timestampMs: Date.UTC(year, month - 1, day),
      categoria: 'ANOMALIA',
      etiqueta: `Fecha anómala (${year})`,
    };
  }

  const [hh = '09', mm = '00'] = (horaHHMM || '09:00').trim().split(':');
  const iso = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}T${hh.padStart(2, '0')}:${mm.padStart(2, '0')}:00-03:00`;
  const ts = Date.parse(iso);

  if (Number.isNaN(ts)) {
    return { timestampMs: null, categoria: 'ANOMALIA', etiqueta: 'Fecha inválida' };
  }

  const diffHours = (ts - referenceNowMs) / (1000 * 60 * 60);

  if (diffHours < 0) {
    const daysAgo = Math.abs(Math.round(diffHours / 24));
    return {
      timestampMs: ts,
      categoria: 'VENCIDO',
      etiqueta: daysAgo === 0 ? 'Abrió hoy' : `Abrió hace ${daysAgo}d`,
    };
  }

  if (diffHours <= 48) {
    return {
      timestampMs: ts,
      categoria: 'URGENTE',
      etiqueta: diffHours < 24 ? `Cierra en ${Math.max(1, Math.round(diffHours))} hs` : 'Cierra en < 48 hs',
    };
  }

  const diffDays = Math.ceil(diffHours / 24);
  if (diffDays <= 7) {
    return {
      timestampMs: ts,
      categoria: 'SEMANA',
      etiqueta: `Abre en ${diffDays} días`,
    };
  }

  return {
    timestampMs: ts,
    categoria: 'FUTURO',
    etiqueta: `Abre en ${diffDays} días`,
  };
}

/**
 * Categorías de rubro de la empresa (columna "Rubro" de la planilla).
 * Cuando la planilla trae una de estas categorías, manda sobre la heurística:
 * los cinco rubros son relevantes y cualquier otra cosa es ruido.
 */
export type RubroEmpresa =
  | 'Servicios y materiales para construcción'
  | 'Materiales eléctricos'
  | 'Ferretería'
  | 'Pintura'
  | 'Plomería / sanitarios'
  | 'No aplica';

interface RubroEmpresaInfo {
  rubroRealIA: string;
  esRuidoCatalogacion: boolean;
  scoreRelevanciaIA: number;
}

const RUBROS_EMPRESA: Record<RubroEmpresa, RubroEmpresaInfo> = {
  'Servicios y materiales para construcción': {
    rubroRealIA: 'Servicios y materiales para construcción',
    esRuidoCatalogacion: false,
    scoreRelevanciaIA: 100,
  },
  'Materiales eléctricos': {
    rubroRealIA: 'Materiales eléctricos',
    esRuidoCatalogacion: false,
    scoreRelevanciaIA: 100,
  },
  Ferretería: {
    rubroRealIA: 'Ferretería',
    esRuidoCatalogacion: false,
    scoreRelevanciaIA: 100,
  },
  Pintura: {
    rubroRealIA: 'Pintura',
    esRuidoCatalogacion: false,
    scoreRelevanciaIA: 100,
  },
  'Plomería / sanitarios': {
    rubroRealIA: 'Plomería / sanitarios',
    esRuidoCatalogacion: false,
    scoreRelevanciaIA: 100,
  },
  'No aplica': {
    rubroRealIA: 'No aplica (fuera de rubro)',
    esRuidoCatalogacion: true,
    scoreRelevanciaIA: 10,
  },
};

export function normalizarRubro(valor: string): string {
  return (valor || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

const RUBRO_EMPRESA_POR_CLAVE: Record<string, RubroEmpresa> = {};
for (const clave of Object.keys(RUBROS_EMPRESA) as RubroEmpresa[]) {
  RUBRO_EMPRESA_POR_CLAVE[normalizarRubro(clave)] = clave;
}

/**
 * Clasifica el valor de la columna "Rubro" de la planilla.
 * - Vacío o "SIN RUBRO": devuelve null para que el llamador use la heurística.
 * - Una de las cinco categorías de la empresa: relevante, sin ruido.
 * - "No aplica" o cualquier otro texto: ruido.
 */
export function classifyRubroEmpresa(valor: string): RubroEmpresaInfo | null {
  const clave = normalizarRubro(valor);
  if (!clave || clave === 'sinrubro') return null;
  const rubro = RUBRO_EMPRESA_POR_CLAVE[clave];
  if (rubro) return RUBROS_EMPRESA[rubro];
  return {
    rubroRealIA: (valor || '').trim(),
    esRuidoCatalogacion: true,
    scoreRelevanciaIA: 10,
  };
}
