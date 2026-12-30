import crypto from 'node:crypto';
import { unstable_cache } from 'next/cache';
import { metric } from '@vercel/functions';
import type { RawSheetItemRow, RawSheetProcessRow } from '@/data/seed-comprar';
import {
  classifyObjetoGasto,
  classifyRubroEmpresa,
  evaluateOpeningUrgency,
  inferRubroAndRelevance,
  parseSibysDescription,
} from '@/lib/sibys-parser';
import { esProvinciaNoa, normalizarProvincia, parseFlagSiNo } from '@/lib/provincia';
import type {
  CostLine,
  DashboardDataset,
  OfertaAlternativa,
  EstadoInterno,
  SeleccionExport,
  TenderCircularOrDoc,
  TenderItem,
  TenderProcess,
  TipoLineaCosto,
} from '@/types/comprar';

export const LICITACIONES_CACHE_TAG = 'licitaciones';

// Planilla COMPR.AR por defecto (lectura pública por enlace).
// La variable de entorno GOOGLE_SHEETS_ID, si existe, siempre tiene prioridad.
export const DEFAULT_SHEET_ID = '1zifI8jiBpoX6sV69UODXRPrev5Fg0ElsAJRG14YXOOU';

// Overlay en memoria para desarrollo / modo solo-lectura cuando aún no se configuró Service Account de escritura
const memoryGestionOverlay = new Map<
  string,
  { estadoInterno: EstadoInterno; responsable: string; notasEquipo: string }
>();

const memoryQuoteOverlay = new Map<
  string,
  { costoUnitarioPropio: number; margenPct: number; marcaProveedorOferta?: string }
>();

// Overlay en memoria de las marcas para exportar (modo demo / lectura pública)
const memorySeleccionOverlay = new Map<string, boolean>();

/** Pestaña donde queda guardado qué filas marcó el cliente para bajar a Excel. */
const SELECCION_TAB_DEFAULT = 'Seleccion_Export';
const SELECCION_HEADERS = ['tipo', 'clave', 'marcado', 'actualizado_at'];

export type SeleccionTipo = 'licitacion' | 'item';

/** Pestaña con los renglones propios de costo, repartidos entre los ítems del pliego. */
const LINEAS_TAB_DEFAULT = 'Cotizacion_Lineas';
const LINEAS_HEADERS = [
  'nro_proceso',
  'id_linea',
  'descripcion',
  'tipo',
  'unidad',
  'cantidad',
  'costo_unitario',
  'id_unico_item',
  'actualizado_at',
  'id_oferta',
];

/** Pestaña con las ofertas alternativas de cada renglón del pliego. */
const OFERTAS_TAB_DEFAULT = 'Cotizacion_Ofertas';
const OFERTAS_HEADERS = [
  'nro_proceso',
  'id_unico_item',
  'id_oferta',
  'etiqueta',
  'margen_pct',
  'actualizado_at',
  'marca',
];

const memoryOfertasOverlay = new Map<string, OfertaAlternativa[]>();

function ofertasTabName(): string {
  return process.env.SHEET_TAB_OFERTAS || OFERTAS_TAB_DEFAULT;
}

// Overlay en memoria de los renglones de costo (modo lectura pública / demo)
const memoryLineasOverlay = new Map<string, CostLine[]>();

function lineasTabName(): string {
  return process.env.SHEET_TAB_LINEAS || LINEAS_TAB_DEFAULT;
}

function normalizarTipoLinea(raw: string): TipoLineaCosto {
  const valor = String(raw || '')
    .trim()
    .toLowerCase();
  if (valor.startsWith('mano') || valor === 'mo' || valor === 'horas') return 'Mano de obra';
  if (valor.startsWith('material') || valor === 'mat') return 'Material';
  if (!valor) return 'Material';
  return 'Otro';
}

function seleccionTabName(): string {
  return process.env.SHEET_TAB_SELECCION || SELECCION_TAB_DEFAULT;
}

function seleccionKey(tipo: string, clave: string): string {
  return `${tipo}|${clave}`;
}

/** "SI", "Sí", "TRUE", "1" o "X" cuentan como marcado. */
function esMarcado(raw: unknown): boolean {
  const valor = String(raw ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
  return valor === 'si' || valor === 'true' || valor === '1' || valor === 'x';
}

function normalizeHeaderKey(header: string): string {
  return (header || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]/g, '');
}

function parseLocalizedNumber(raw: unknown): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  if (typeof raw !== 'string') return 0;
  const cleaned = raw.trim().replace(/\s/g, '');
  if (!cleaned) return 0;

  // Maneja tanto "1,500.00" (EN) como "1.500,00" (AR)
  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  let normalized = cleaned;

  if (lastComma > lastDot) {
    normalized = cleaned.replace(/\./g, '').replace(',', '.');
  } else if (lastDot > lastComma) {
    normalized = cleaned.replace(/,/g, '');
  }

  const parsed = Number(normalized.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(parsed) ? parsed : 0;
}

/**
 * Parser CSV RFC-4180 completo (soporta comillas escapadas y saltos de línea dentro de celdas).
 */
function parseCsvToMatrix(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentCell = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const ch = csvText[i];
    const next = csvText[i + 1];

    if (inQuotes) {
      if (ch === '"' && next === '"') {
        currentCell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        currentCell += ch;
      }
    } else {
      if (ch === '"') {
        inQuotes = true;
      } else if (ch === ',') {
        currentRow.push(currentCell);
        currentCell = '';
      } else if (ch === '\r' && next === '\n') {
        currentRow.push(currentCell);
        rows.push(currentRow);
        currentRow = [];
        currentCell = '';
        i++;
      } else if (ch === '\n') {
        currentRow.push(currentCell);
        rows.push(currentRow);
        currentRow = [];
        currentCell = '';
      } else {
        currentCell += ch;
      }
    }
  }

  if (currentCell.length > 0 || currentRow.length > 0) {
    currentRow.push(currentCell);
    rows.push(currentRow);
  }

  return rows;
}

function matrixToObjects(matrix: string[][]): Record<string, string>[] {
  if (!matrix || matrix.length < 2) return [];
  const headers = matrix[0].map(normalizeHeaderKey);
  const out: Record<string, string>[] = [];

  for (let r = 1; r < matrix.length; r++) {
    const row = matrix[r];
    if (!row || row.every((cell) => !String(cell || '').trim())) continue;
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (key) obj[key] = String(row[c] ?? '').trim();
    }
    out.push(obj);
  }

  return out;
}

function pickField(row: Record<string, string>, candidates: string[], fallback = ''): string {
  for (const candidate of candidates) {
    const val = row[candidate];
    if (val !== undefined && val !== '') return val;
  }
  return fallback;
}

/**
 * Autenticación JWT liviana con Node Web/Crypto nativo para Google Service Account.
 */
async function getServiceAccountAccessToken(
  clientEmail: string,
  privateKeyRaw: string,
  scopes: string[]
): Promise<string> {
  const privateKey = privateKeyRaw.replace(/\\n/g, '\n');
  const nowSec = Math.floor(Date.now() / 1000);

  const header = Buffer.from(JSON.stringify({ alg: 'RS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      iss: clientEmail,
      scope: scopes.join(' '),
      aud: 'https://oauth2.googleapis.com/token',
      iat: nowSec,
      exp: nowSec + 3600,
    })
  ).toString('base64url');

  const unsignedToken = `${header}.${payload}`;
  const signer = crypto.createSign('RSA-SHA256');
  signer.update(unsignedToken);
  const signature = signer.sign(privateKey, 'base64url');
  const assertion = `${unsignedToken}.${signature}`;

  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion,
    }),
    cache: 'no-store',
  });

  if (!res.ok) {
    const errBody = await res.text();
    throw new Error(`Error OAuth Google Service Account (${res.status}): ${errBody}`);
  }

  const data = (await res.json()) as { access_token: string };
  return data.access_token;
}

async function fetchTabViaRestApi(
  sheetId: string,
  tabName: string,
  accessToken: string
): Promise<string[][]> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}/values/${encodeURIComponent(tabName)}?majorDimension=ROWS`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${accessToken}` },
    cache: 'no-store',
  });

  if (res.status === 400 || res.status === 404) {
    // Pestaña opcional aún no creada en el Google Sheet
    return [];
  }
  if (!res.ok) {
    throw new Error(`Error leyendo pestaña "${tabName}" (${res.status})`);
  }

  const json = (await res.json()) as { values?: string[][] };
  return json.values ?? [];
}

async function fetchPublicTabCsv(sheetId: string, tabName: string): Promise<string[][]> {
  const url = `https://docs.google.com/spreadsheets/d/${encodeURIComponent(
    sheetId
  )}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(tabName)}`;

  const res = await fetch(url, { cache: 'no-store' });
  if (!res.ok) {
    throw new Error(`No se pudo leer la hoja pública "${tabName}" (${res.status})`);
  }
  const text = await res.text();
  if (text.trim().startsWith('<!DOCTYPE html') || text.includes('accounts.google.com')) {
    throw new Error(
      'La planilla de Google Sheets es privada. Compartila con "Cualquier persona con el enlace (Lector)" o configurá GOOGLE_SERVICE_ACCOUNT_EMAIL y GOOGLE_PRIVATE_KEY.'
    );
  }
  return parseCsvToMatrix(text);
}

function mapRawToProcesses(
  rawProcesses: RawSheetProcessRow[],
  rawItems: RawSheetItemRow[],
  gestionMap: Map<string, { estadoInterno: EstadoInterno; responsable: string; notasEquipo: string }>,
  quoteMap: Map<string, { costoUnitarioPropio: number; margenPct: number; marcaProveedorOferta?: string }>,
  circularesMap: Map<string, TenderCircularOrDoc[]>,
  lineasMap: Map<string, CostLine[]> = new Map(),
  ofertasMap: Map<string, OfertaAlternativa[]> = new Map()
): TenderProcess[] {
  // Agrupar ítems por N° proceso en O(N)
  const itemsByProcess = new Map<string, RawSheetItemRow[]>();
  for (const row of rawItems) {
    const list = itemsByProcess.get(row.nroProceso);
    if (list) {
      list.push(row);
    } else {
      itemsByProcess.set(row.nroProceso, [row]);
    }
  }

  const nowMs = Date.now();

  const processes: TenderProcess[] = rawProcesses.map((proc) => {
    const procRawItems = itemsByProcess.get(proc.nroProceso) ?? [];

    // Detectar códigos SIBYS repetidos en el mismo proceso (clones sin color/destino en tabla HTML)
    const sibysFreq = new Map<string, number>();
    for (const it of procRawItems) {
      if (it.codigoSibys) {
        sibysFreq.set(it.codigoSibys, (sibysFreq.get(it.codigoSibys) ?? 0) + 1);
      }
    }

    const mappedItems: TenderItem[] = procRawItems.map((it) => {
      const idUnicoItem = `${proc.nroProceso}-R${it.nroItem}`;
      const { familiaProducto, atributos } = parseSibysDescription(it.descripcion);
      const savedQuote =
        memoryQuoteOverlay.get(idUnicoItem) ?? quoteMap.get(idUnicoItem);

      return {
        idUnicoItem,
        nroProceso: proc.nroProceso,
        objetoCorto: it.objetoCorto || proc.objeto,
        nroItem: it.nroItem,
        descripcion: it.descripcion,
        familiaProducto,
        atributos,
        unidadMedida: it.unidadMedida || 'UNIDAD',
        cantidad: it.cantidad,
        precioEstimadoUnitario: it.precioEstimadoUnitario ?? null,
        subtotalEstimado: it.subtotalEstimado ?? null,
        rubroItem: it.rubroItem || proc.rubro,
        codigoSibys: it.codigoSibys,
        objetoGasto: it.objetoGasto,
        incisoTipo: classifyObjetoGasto(it.objetoGasto),
        observacionPliegoPdf: it.observacionPliegoPdf,
        esClonSIBYS: (sibysFreq.get(it.codigoSibys) ?? 0) > 1,
        costoUnitarioPropio: savedQuote?.costoUnitarioPropio ?? it.costoUnitarioPropio ?? 0,
        margenPct: savedQuote?.margenPct ?? it.margenPct ?? 22,
        marcaProveedorOferta: savedQuote?.marcaProveedorOferta,
        ofertasAlternativas: ofertasMap.get(idUnicoItem) ?? [],
      };
    });

    const sampleGastos = mappedItems.map((i) => i.objetoGasto).filter(Boolean);
    const heuristicaIA = inferRubroAndRelevance(
      proc.objeto,
      proc.rubroComprar || proc.rubro,
      sampleGastos
    );
    // Si la planilla trae una categoría de rubro de la empresa, manda sobre la heurística.
    const rubroEmpresa = classifyRubroEmpresa(proc.rubro);
    const aiInfo = rubroEmpresa
      ? {
          rubroRealIA: rubroEmpresa.rubroRealIA,
          tipoCompraIA: heuristicaIA.tipoCompraIA,
          esRuidoCatalogacion: rubroEmpresa.esRuidoCatalogacion,
          scoreRelevanciaIA: rubroEmpresa.scoreRelevanciaIA,
        }
      : heuristicaIA;
    const opening = evaluateOpeningUrgency(proc.fechaApertura, proc.horaApertura, nowMs);

    const savedGestion =
      memoryGestionOverlay.get(proc.nroProceso) ?? gestionMap.get(proc.nroProceso);

    const alertas: string[] = [];
    if (proc.alertasIA) {
      alertas.push(...proc.alertasIA.split('|').map((s) => s.trim()).filter(Boolean));
    }
    const clonesCount = mappedItems.filter((i) => i.esClonSIBYS).length;
    if (clonesCount > 0 && !alertas.some((a) => a.toLowerCase().includes('sibys'))) {
      alertas.push(
        `${clonesCount} renglones comparten el mismo código SIBYS: revisar color/destino por renglón en el Pliego Particular PDF.`
      );
    }
    if (aiInfo.esRuidoCatalogacion && !alertas.some((a) => a.toLowerCase().includes('rubro sucio'))) {
      alertas.push(
        `Rubro sucio en COMPR.AR: publicado bajo "${proc.rubroComprar || proc.rubro}", pero la planilla lo clasificó como "${aiInfo.rubroRealIA}".`
      );
    }
    if (opening.categoria === 'ANOMALIA' && !alertas.some((a) => a.toLowerCase().includes('anomal'))) {
      alertas.push(
        `Fecha de apertura anómala (${proc.fechaApertura}) detectada en COMPR.AR.`
      );
    }

    const isOCA =
      /\bOCA\b|ORDEN DE COMPRA ABIERTA/i.test(proc.objeto) ||
      /OCA/i.test(proc.modalidad || '');

    const docs = circularesMap.get(proc.nroProceso) ?? [
      {
        idDoc: `${proc.nroProceso}-PBCP`,
        nroProceso: proc.nroProceso,
        tipoDoc: 'PBCP',
        titulo: 'Vista Previa del Pliego Ciudadano y Cláusulas Particulares',
        resumenIA:
          proc.resumenIA ||
          'Documento oficial público en COMPR.AR con cronograma, requisitos SIPRO, garantías y anexos técnicos.',
        fechaPublicacion: proc.fechaPublicacion || 'Publicado en COMPR.AR',
        urlDescarga: proc.linkPliego,
      },
    ];

    return {
      nroProceso: proc.nroProceso,
      objeto: proc.objeto,
      expediente: proc.expediente,
      tipoProceso: proc.tipoProceso,
      modalidad:
        proc.modalidad ||
        (isOCA
          ? 'Orden de Compra Abierta (OCA)'
          : proc.tipoProceso === 'Contratación Directa'
            ? 'Compulsa abreviada por monto'
            : 'Sin modalidad'),
      alcance: proc.alcance || 'Nacional',
      etapa: proc.etapa || 'Etapa Única',
      encuadreLegal:
        proc.encuadreLegal || 'Decreto Delegado N° 1023/01 y Decreto Reglamentario N° 1030/16',
      estadoComprar: proc.estado || 'Publicado',
      linkPliego: proc.linkPliego,

      organismo: proc.organismo,
      unidadEjecutora: proc.unidadEjecutora,
      provinciaLocalidadEntrega:
        proc.provinciaLocalidad || 'Ver domicilio de UOC en Cláusulas Particulares',
      provincia: normalizarProvincia(proc.provinciaLocalidad),
      // La columna "NOA" de la planilla manda; si viene vacía se deduce de la provincia de entrega.
      esNOA: Boolean(proc.esNOA) || esProvinciaNoa(proc.provinciaLocalidad),
      domicilioEntrega: proc.domicilioEntrega || proc.unidadEjecutora,

      fechaPublicacion: proc.fechaPublicacion || 'Publicado en portal COMPR.AR',
      finRecepcionConsultas:
        proc.finConsultas || 'Hasta 3 días hábiles previos al Acto de Apertura',
      fechaApertura: proc.fechaApertura,
      horaApertura: proc.horaApertura,
      aperturaTimestampMs: opening.timestampMs,
      visitaObraMuestras:
        proc.visitaObraMuestras || 'Verificar exigencia de muestras/visita en PBCP',
      urgenciaCategoria: opening.categoria,
      urgenciaEtiqueta: opening.etiqueta,

      monedaCotizacion: proc.moneda || 'ARS (Pesos Argentinos)',
      reglaCotizacionRenglon:
        proc.reglaCotizacion || 'Admite cotización parcial por renglón (salvo indicación PBCP)',
      admiteAlternativas: proc.admiteAlternativas || 'Según Pliego Particular',
      presupuestoOficialPdf:
        proc.presupuestoOficialPdf || 'No expuesto en tabla HTML (revisar PDF adjunto)',
      plazoMantenimientoOferta:
        proc.mantenimientoOferta || '60 días corridos con renovación automática (Art. 54 Dec. 1030/16)',
      plazoEntregaDuracion:
        proc.plazoEntrega ||
        (isOCA
          ? 'A requerimiento durante vigencia de Orden de Compra Abierta'
          : '15 a 30 días hábiles desde perfeccionamiento OC'),
      opcionProrroga: proc.opcionProrroga || (isOCA ? 'Admite prórroga según pliego' : 'No especificada'),
      formaPlazoPago:
        proc.formaPago || '30 días corridos desde Conformidad de Recepción vía eSIDIF / CUT',
      anticipoFinanciero: proc.anticipoFinanciero || 'Sin anticipo financiero',

      garantiaMantenimientoOferta:
        proc.garantiaOferta || '5% del monto total ofertado (exento si oferta < 1.000 módulos)',
      garantiaCumplimientoContrato:
        proc.garantiaCumplimiento || '10% del valor total de la adjudicación',
      formasGarantiaAdmitidas:
        proc.formasGarantia || 'Póliza Electrónica de Caución (SSN), Seguro de Caución o Pagaré a la vista (según tope en módulos)',
      requisitosAdministrativos: proc.requisitosAdmin
        ? proc.requisitosAdmin.split('|').map((s) => s.trim())
        : [
            'Inscripción activa y actualizada en SIPRO (COMPR.AR)',
            'Inexistencia de deuda líquida y exigible en ARCA / AFIP',
            'Declaración Jurada de Intereses (Decreto N° 202/2017)',
            'Alta de Beneficiario de Pago en eSIDIF',
          ],
      requisitosEconomicos: proc.requisitosEcon
        ? proc.requisitosEcon.split('|').map((s) => s.trim())
        : ['Estados contables vigentes cargados en SIPRO (si corresponde por monto)'],
      requisitosTecnicos: proc.requisitosTec
        ? proc.requisitosTec.split('|').map((s) => s.trim())
        : [
            'Especificar marca y modelo ofertado en cada renglón',
            'Cumplimiento de normas IRAM / Sello de Seguridad aplicable al rubro',
          ],

      rubroComprar: proc.rubroComprar || proc.rubro,
      rubroRealIA: aiInfo.rubroRealIA,
      tipoCompraIA: aiInfo.tipoCompraIA,
      esRuidoCatalogacion: aiInfo.esRuidoCatalogacion,
      scoreRelevanciaIA: aiInfo.scoreRelevanciaIA,
      resumenEjecutivoIA:
        proc.resumenIA ||
        `${proc.tipoProceso} convocada por ${proc.organismo} (${proc.unidadEjecutora}) para ${proc.objeto.toLowerCase()}.`,
      alertasRiesgoIA: alertas,
      cantidadRenglones: proc.totalRenglonesReportado ?? mappedItems.length,
      cantidadCirculares: docs.filter((d) => d.tipoDoc === 'Circular').length,

      // Sin estado guardado no se inventa ninguno: el proceso arranca sin estado.
      estadoInterno: savedGestion?.estadoInterno ?? '',
      responsable: savedGestion?.responsable ?? '',
      notasEquipo: savedGestion?.notasEquipo ?? '',

      items: mappedItems,
      documentos: docs,
      lineasCosto: lineasMap.get(proc.nroProceso) ?? [],
    };
  });

  // Ordenar: aperturas válidas más próximas arriba, anomalías al final
  return processes.toSorted((a, b) => {
    if (a.urgenciaCategoria === 'ANOMALIA' && b.urgenciaCategoria !== 'ANOMALIA') return 1;
    if (b.urgenciaCategoria === 'ANOMALIA' && a.urgenciaCategoria !== 'ANOMALIA') return -1;
    return (a.aperturaTimestampMs ?? Infinity) - (b.aperturaTimestampMs ?? Infinity);
  });
}

function parseProcessRowsFromObjects(objs: Record<string, string>[]): RawSheetProcessRow[] {
  return objs
    .map((r): RawSheetProcessRow | null => {
      const nroProceso = pickField(r, ['nproceso', 'nroproceso', 'numeroproceso', 'proceso']);
      if (!nroProceso) return null;
      const linkVal = pickField(r, ['linkalpliego', 'linkpliego', 'urlpliego', 'link']);
      return {
        nroProceso,
        objeto: pickField(r, ['objeto', 'objetodelacontratacion']),
        organismo: pickField(r, ['organismo', 'organismocontratante']),
        unidadEjecutora: pickField(r, ['unidadejecutora', 'uoc', 'unidadoperativa']),
        rubro: pickField(r, ['rubro'], 'SIN RUBRO'),
        rubroComprar: pickField(r, ['rubrocompar', 'rubrocomprar']),
        tipoProceso: pickField(r, ['tipodeproceso', 'tipoproceso', 'procedimiento'], 'Proceso COMPR.AR'),
        fechaApertura: pickField(r, ['fechadeapertura', 'fechaapertura']),
        horaApertura: pickField(r, ['horadeapertura', 'horaapertura'], '10:00'),
        expediente: pickField(r, ['expediente', 'nroexpediente']),
        estado: pickField(r, ['estado'], 'Publicado'),
        linkPliego: linkVal.startsWith('http') ? linkVal : 'https://comprar.gob.ar/',
        modalidad: pickField(r, ['modalidad']),
        alcance: pickField(r, ['alcance']),
        etapa: pickField(r, ['etapa']),
        encuadreLegal: pickField(r, ['encuadrelegal', 'encuadre']),
        provinciaLocalidad: pickField(r, ['provincialocalidad', 'localidad', 'lugardeentrega', 'lugarentrega']),
        esNOA: parseFlagSiNo(pickField(r, ['noa', 'esnoa', 'regionnoa'])),
        domicilioEntrega: pickField(r, ['domicilioentrega', 'direccionentrega']),
        fechaPublicacion: pickField(r, ['fechapublicacion', 'fechadepublicacion']),
        finConsultas: pickField(r, ['finconsultas', 'fechafinconsultas']),
        visitaObraMuestras: pickField(r, ['visitaobramuestras', 'visitaobra', 'visitadeobra', 'muestras']),
        moneda: pickField(r, ['moneda', 'monedacotizacion']),
        reglaCotizacion: pickField(r, ['tipocotizacion', 'reglacotizacion']),
        admiteAlternativas: pickField(r, ['admitealternativas', 'alternativas']),
        presupuestoOficialPdf: pickField(r, ['presupuestooficial', 'presupuestopdf', 'montoestimado']),
        mantenimientoOferta: pickField(r, ['mantenimientooferta', 'plazomantenimientooferta']),
        plazoEntrega: pickField(r, ['plazoentrega', 'plazodeentrega']),
        opcionProrroga: pickField(r, ['prorroga', 'opcionprorroga']),
        formaPago: pickField(r, ['formapago', 'formadepago', 'plazopago']),
        anticipoFinanciero: pickField(r, ['anticipo', 'anticipofinanciero']),
        garantiaOferta: pickField(r, ['garantiaoferta', 'garantiamantenimiento']),
        garantiaCumplimiento: pickField(r, ['garantiacumplimiento']),
        formasGarantia: pickField(r, ['formasgarantia']),
        requisitosAdmin: pickField(r, ['requisitosadministrativos', 'requisitosadmin']),
        requisitosEcon: pickField(r, ['requisitoseconomicos', 'requisitosecon']),
        requisitosTec: pickField(r, ['requisitostecnicos', 'requisitostec']),
        resumenIA: pickField(r, ['resumenia', 'resumenejecutivoia']),
        alertasIA: pickField(r, ['alertasia', 'alertasriesgoia']),
      };
    })
    .filter((x): x is RawSheetProcessRow => x !== null);
}

function parseItemRowsFromObjects(objs: Record<string, string>[]): RawSheetItemRow[] {
  return objs
    .map((r): RawSheetItemRow | null => {
      const nroProceso = pickField(r, ['nproceso', 'nroproceso', 'proceso']);
      if (!nroProceso) return null;
      const nroItem = Math.max(1, Math.round(parseLocalizedNumber(pickField(r, ['ndeitem', 'nroitem', 'renglon', 'item'], '1'))));
      const precioRaw = pickField(r, ['precioestimadounitario', 'preciounitario']);
      const subtotalRaw = pickField(r, ['subtotalovalorestimado', 'subtotalestimado']);
      return {
        nroProceso,
        objetoCorto: pickField(r, ['objetodelprocesocorto', 'objetocorto']),
        nroItem,
        descripcion: pickField(r, ['descripciondelitem', 'descripcion']),
        unidadMedida: pickField(r, ['unidaddemedida', 'unidad'], 'UNIDAD'),
        cantidad: parseLocalizedNumber(pickField(r, ['cantidad'], '1')),
        precioEstimadoUnitario: precioRaw ? parseLocalizedNumber(precioRaw) : null,
        subtotalEstimado: subtotalRaw ? parseLocalizedNumber(subtotalRaw) : null,
        rubroItem: pickField(r, ['rubrodelitem', 'rubro']),
        codigoSibys: pickField(r, ['codigodelitem', 'codigosibys', 'codigo']),
        objetoGasto: pickField(r, ['objetodelgasto', 'inciso']),
        observacionPliegoPdf: pickField(r, ['observacionparticularpliego', 'observacionpliego', 'observaciones']),
      };
    })
    .filter((x): x is RawSheetItemRow => x !== null);
}

/**
 * Renglones propios de costo tal como vienen de la pestaña Cotizacion_Lineas.
 */
function parseLineaRowsFromObjects(objs: Record<string, string>[]): CostLine[] {
  const out: CostLine[] = [];
  for (const r of objs) {
    const nroProceso = pickField(r, ['nroproceso', 'nproceso', 'proceso']);
    const descripcion = pickField(r, ['descripcion', 'detalle', 'concepto']);
    if (!nroProceso || !descripcion) continue;
    const idLinea = pickField(r, ['idlinea', 'id']);
    out.push({
      idLinea: idLinea || `${nroProceso}-L${out.length + 1}`,
      nroProceso,
      descripcion,
      tipo: normalizarTipoLinea(pickField(r, ['tipo'], 'Material')),
      unidad: pickField(r, ['unidad'], 'un'),
      cantidad: parseLocalizedNumber(pickField(r, ['cantidad'], '0')),
      costoUnitario: parseLocalizedNumber(pickField(r, ['costounitario'], '0')),
      idUnicoItem: pickField(r, ['idunicoitem', 'iditem', 'renglonasignado']),
      idOferta: pickField(r, ['idoferta', 'oferta'], ''),
    });
  }
  return out;
}

/** Ofertas alternativas tal como vienen de la pestaña Cotizacion_Ofertas. */
function parseOfertasFromObjects(objs: Record<string, string>[]): OfertaAlternativa[] {
  const out: OfertaAlternativa[] = [];
  for (const r of objs) {
    const idUnicoItem = pickField(r, ['idunicoitem', 'iditem', 'renglon']);
    const idOferta = pickField(r, ['idoferta', 'oferta']);
    if (!idUnicoItem || !idOferta) continue;
    out.push({
      idOferta,
      idUnicoItem,
      etiqueta: pickField(r, ['etiqueta', 'nombre'], `Alternativa ${idOferta}`),
      margenPct: parseLocalizedNumber(pickField(r, ['margenpct', 'margen'], '22')),
      marca: pickField(r, ['marca', 'proveedor']),
    });
  }
  return out;
}

/**
 * Estado de "no se pudo leer la planilla": sin datos de ejemplo.
 * El panel muestra un aviso neutro con botón para reintentar.
 */
function datasetNoDisponible(opts: {
  sheetIdConfigured: boolean;
  writeEnabled: boolean;
}): DashboardDataset {
  return {
    sourceMode: 'unavailable',
    sheetIdConfigured: opts.sheetIdConfigured,
    writeEnabled: opts.writeEnabled,
    syncedAtIso: new Date().toISOString(),
    totalProcesos: 0,
    totalRenglonesSheet: 0,
    tenders: [],
    seleccionExport: { licitaciones: [], items: [] },
    warnings: [],
    readError: true,
  };
}

async function loadDatasetUncached(): Promise<DashboardDataset> {
  const startedAt = performance.now();
  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();

  const tabLicitaciones = process.env.SHEET_TAB_LICITACIONES || 'Licitaciones';
  const tabItems = process.env.SHEET_TAB_ITEMS || 'Items';
  const tabCirculares = process.env.SHEET_TAB_CIRCULARES || 'Anexos_y_Circulares';
  const tabGestion = process.env.SHEET_TAB_GESTION || 'Gestion_Interna';
  const tabCotizaciones = process.env.SHEET_TAB_COTIZACIONES || 'Cotizacion_Items';
  const tabLineas = lineasTabName();
  const tabOfertas = ofertasTabName();

  const warnings: string[] = [];

  if (!sheetId) {
    metric('sheets.sync', 1, { mode: 'sin_planilla', outcome: 'error' });
    console.error('[comprar-radar] No hay planilla configurada para leer.');
    return datasetNoDisponible({ sheetIdConfigured: false, writeEnabled: false });
  }

  try {
    if (saEmail && saKey) {
      const token = await getServiceAccountAccessToken(saEmail, saKey, [
        'https://www.googleapis.com/auth/spreadsheets',
      ]);

      const [
        licMatrix,
        itemsMatrix,
        circMatrix,
        gestMatrix,
        cotMatrix,
        lineasMatrix,
        ofertasMatrix,
        seleccionExport,
      ] = await Promise.all([
          fetchTabViaRestApi(sheetId, tabLicitaciones, token),
          fetchTabViaRestApi(sheetId, tabItems, token),
          fetchTabViaRestApi(sheetId, tabCirculares, token),
          fetchTabViaRestApi(sheetId, tabGestion, token),
          fetchTabViaRestApi(sheetId, tabCotizaciones, token),
          fetchTabViaRestApi(sheetId, tabLineas, token),
          fetchTabViaRestApi(sheetId, tabOfertas, token),
          readSeleccionTab(sheetId, token),
        ]);

      const rawProcs = parseProcessRowsFromObjects(matrixToObjects(licMatrix));
      const rawItems = parseItemRowsFromObjects(matrixToObjects(itemsMatrix));

      const gestionMap = new Map<
        string,
        { estadoInterno: EstadoInterno; responsable: string; notasEquipo: string }
      >();
      for (const g of matrixToObjects(gestMatrix)) {
        const id = pickField(g, ['nroproceso', 'nproceso']);
        if (!id) continue;
        gestionMap.set(id, {
          estadoInterno: pickField(g, ['estadopipeline', 'estado'], '') as EstadoInterno,
          responsable: pickField(g, ['responsable'], ''),
          notasEquipo: pickField(g, ['notasequipo', 'notas']),
        });
      }

      const quoteMap = new Map<
        string,
        { costoUnitarioPropio: number; margenPct: number; marcaProveedorOferta?: string }
      >();
      for (const c of matrixToObjects(cotMatrix)) {
        const id = pickField(c, ['idunicoitem', 'iditem']);
        if (!id) continue;
        quoteMap.set(id, {
          costoUnitarioPropio: parseLocalizedNumber(pickField(c, ['costounitariopropio', 'costounitario'], '0')),
          margenPct: parseLocalizedNumber(pickField(c, ['margenpct', 'margen'], '22')),
          marcaProveedorOferta: pickField(c, ['marcaproveedoroferta', 'proveedormarcaoferta', 'marca']),
        });
      }

      const circMap = new Map<string, TenderCircularOrDoc[]>();
      for (const d of matrixToObjects(circMatrix)) {
        const procId = pickField(d, ['nroproceso', 'nproceso']);
        if (!procId) continue;
        const doc: TenderCircularOrDoc = {
          idDoc: pickField(d, ['iddoc'], `${procId}-${Math.random().toString(36).slice(2, 6)}`),
          nroProceso: procId,
          tipoDoc: (pickField(d, ['tipodoc'], 'Anexo') as TenderCircularOrDoc['tipoDoc']),
          titulo: pickField(d, ['titulo', 'tituloyresumenia'], 'Documento del Pliego'),
          resumenIA: pickField(d, ['resumenia', 'tituloyresumenia']),
          fechaPublicacion: pickField(d, ['fechapublicacion']),
          urlDescarga: pickField(d, ['urldescarga', 'url']),
        };
        const list = circMap.get(procId) ?? [];
        list.push(doc);
        circMap.set(procId, list);
      }

      const lineasMap = new Map<string, CostLine[]>();
      for (const linea of parseLineaRowsFromObjects(matrixToObjects(lineasMatrix))) {
        const list = lineasMap.get(linea.nroProceso) ?? [];
        list.push(linea);
        lineasMap.set(linea.nroProceso, list);
      }
      for (const [proceso, lineas] of memoryLineasOverlay) {
        if (!lineasMap.has(proceso)) lineasMap.set(proceso, lineas);
      }

      const ofertasMap = new Map<string, OfertaAlternativa[]>();
      for (const oferta of parseOfertasFromObjects(matrixToObjects(ofertasMatrix))) {
        const list = ofertasMap.get(oferta.idUnicoItem) ?? [];
        list.push(oferta);
        ofertasMap.set(oferta.idUnicoItem, list);
      }
      for (const [idItem, ofertas] of memoryOfertasOverlay) {
        if (!ofertasMap.has(idItem)) ofertasMap.set(idItem, ofertas);
      }

      const tenders = mapRawToProcesses(
        rawProcs,
        rawItems,
        gestionMap,
        quoteMap,
        circMap,
        lineasMap,
        ofertasMap
      );
      metric('sheets.sync', 1, { mode: 'service_account', outcome: 'success' });
      metric('sheets.sync.duration_ms', performance.now() - startedAt, { mode: 'service_account' });
      metric('sheets.tenders_count', tenders.length);

      return {
        sourceMode: 'service-account',
        sheetIdConfigured: true,
        writeEnabled: true,
        syncedAtIso: new Date().toISOString(),
        totalProcesos: tenders.length,
        totalRenglonesSheet: rawItems.length,
        tenders,
        seleccionExport,
        warnings,
        readError: false,
      };
    }

    // Modo B: Lectura pública directa vía CSV export (sin Service Account)
    const [licMatrix, itemsMatrix] = await Promise.all([
      fetchPublicTabCsv(sheetId, tabLicitaciones),
      fetchPublicTabCsv(sheetId, tabItems),
    ]);

    const rawProcs = parseProcessRowsFromObjects(matrixToObjects(licMatrix));
    const rawItems = parseItemRowsFromObjects(matrixToObjects(itemsMatrix));
    const lineasMap = new Map<string, CostLine[]>();
    for (const [proceso, lineas] of memoryLineasOverlay) lineasMap.set(proceso, lineas);
    const ofertasMapCsv = new Map<string, OfertaAlternativa[]>();
    for (const [idItem, ofertas] of memoryOfertasOverlay) ofertasMapCsv.set(idItem, ofertas);
    const tenders = mapRawToProcesses(
      rawProcs,
      rawItems,
      new Map(),
      new Map(),
      new Map(),
      lineasMap,
      ofertasMapCsv
    );

    metric('sheets.sync', 1, { mode: 'public_csv', outcome: 'success' });
    metric('sheets.sync.duration_ms', performance.now() - startedAt, { mode: 'public_csv' });

    return {
      sourceMode: 'public-sheet-csv',
      sheetIdConfigured: true,
      writeEnabled: false,
      syncedAtIso: new Date().toISOString(),
      totalProcesos: tenders.length,
      totalRenglonesSheet: rawItems.length,
      tenders,
      seleccionExport: { licitaciones: [], items: [] },
      warnings: [
        'Conectado a Google Sheets en modo Lectura Pública. Para guardar estados y cotizaciones de vuelta en el Sheet, agregá GOOGLE_SERVICE_ACCOUNT_EMAIL y GOOGLE_PRIVATE_KEY.',
      ],
      readError: false,
    };
  } catch (err) {
    metric('sheets.sync', 1, { mode: 'fallback_error', outcome: 'error' });
    const message = err instanceof Error ? err.message : 'Error desconocido conectando Google Sheets';
    // El detalle queda solo en el log del servidor: la pantalla muestra un aviso neutro.
    console.error('[comprar-radar] No se pudo leer la planilla:', message);
    return datasetNoDisponible({ sheetIdConfigured: true, writeEnabled: false });
  }
}

export interface RawSheetTab {
  headers: string[];
  rows: string[][];
}

/**
 * Pestaña cruda (encabezados originales de la planilla + todas sus filas).
 * Se usa para exportar a Excel sin perder ninguna columna.
 */
export async function getRawSheetTab(tabName: 'Licitaciones' | 'Items'): Promise<RawSheetTab> {
  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  if (!sheetId) throw new Error('No hay planilla configurada');

  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();
  const tab =
    tabName === 'Items'
      ? process.env.SHEET_TAB_ITEMS || 'Items'
      : process.env.SHEET_TAB_LICITACIONES || 'Licitaciones';

  let matrix: string[][] = [];
  if (saEmail && saKey) {
    const token = await getServiceAccountAccessToken(saEmail, saKey, [
      'https://www.googleapis.com/auth/spreadsheets',
    ]);
    matrix = await fetchTabViaRestApi(sheetId, tab, token);
  } else {
    matrix = await fetchPublicTabCsv(sheetId, tab);
  }

  const headers = (matrix[0] ?? []).map((h) => String(h ?? '').trim());
  const rows = matrix
    .slice(1)
    .filter((row) => row.some((cell) => String(cell ?? '').trim() !== ''))
    .map((row) => headers.map((_, i) => String(row[i] ?? '')));

  return { headers, rows };
}

const ttlSeconds = Math.max(30, Number(process.env.SHEETS_CACHE_TTL_SECONDS || '300'));

export const getCachedDashboardDataset = unstable_cache(
  async () => loadDatasetUncached(),
  ['comprar-dashboard-dataset'],
  {
    revalidate: ttlSeconds,
    tags: [LICITACIONES_CACHE_TAG],
  }
);

/**
 * Guarda cambios de gestión interna (Estado, Responsable, Notas) en Google Sheets (pestaña Gestion_Interna)
 * o en el overlay en memoria cuando se usa el modo demo.
 */
export async function saveGestionInterna(payload: {
  nroProceso: string;
  estadoInterno: EstadoInterno;
  responsable: string;
  notasEquipo: string;
}): Promise<{ persistedToSheet: boolean }> {
  memoryGestionOverlay.set(payload.nroProceso, {
    estadoInterno: payload.estadoInterno,
    responsable: payload.responsable,
    notasEquipo: payload.notasEquipo,
  });

  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();
  const tabGestion = process.env.SHEET_TAB_GESTION || 'Gestion_Interna';

  if (!sheetId || !saEmail || !saKey) {
    return { persistedToSheet: false };
  }

  const token = await getServiceAccountAccessToken(saEmail, saKey, [
    'https://www.googleapis.com/auth/spreadsheets',
  ]);

  const existing = await fetchTabViaRestApi(sheetId, tabGestion, token);
  const nowIso = new Date().toISOString();
  const rowValues = [
    payload.nroProceso,
    payload.estadoInterno,
    payload.responsable,
    payload.notasEquipo,
    nowIso,
  ];

  if (existing.length === 0) {
    // Inicializar encabezados + fila si la pestaña está vacía
    const initUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}/values/${encodeURIComponent(`${tabGestion}!A1:E2`)}?valueInputOption=USER_ENTERED`;
    const res = await fetch(initUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        values: [
          ['nro_proceso', 'estado_pipeline', 'responsable', 'notas_equipo', 'updated_at'],
          rowValues,
        ],
      }),
    });
    if (!res.ok) throw new Error(`No se pudo escribir en pestaña ${tabGestion} (${res.status})`);
    return { persistedToSheet: true };
  }

  const rowIdx = existing.findIndex(
    (r, idx) => idx > 0 && String(r[0] || '').trim() === payload.nroProceso
  );

  if (rowIdx > 0) {
    const sheetRowNumber = rowIdx + 1;
    const updateUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}/values/${encodeURIComponent(
      `${tabGestion}!A${sheetRowNumber}:E${sheetRowNumber}`
    )}?valueInputOption=USER_ENTERED`;
    const res = await fetch(updateUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: [rowValues] }),
    });
    if (!res.ok) throw new Error(`Error actualizando fila en ${tabGestion} (${res.status})`);
  } else {
    const appendUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}/values/${encodeURIComponent(`${tabGestion}!A:E`)}:append?valueInputOption=USER_ENTERED`;
    const res = await fetch(appendUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: [rowValues] }),
    });
    if (!res.ok) throw new Error(`Error agregando fila en ${tabGestion} (${res.status})`);
  }

  return { persistedToSheet: true };
}

/**
 * Guarda costos unitarios y márgenes por renglón en la pestaña Cotizacion_Items de Google Sheets.
 */
export async function saveCotizacionItem(payload: {
  idUnicoItem: string;
  costoUnitarioPropio: number;
  margenPct: number;
  marcaProveedorOferta?: string;
}): Promise<{ persistedToSheet: boolean }> {
  memoryQuoteOverlay.set(payload.idUnicoItem, {
    costoUnitarioPropio: payload.costoUnitarioPropio,
    margenPct: payload.margenPct,
    marcaProveedorOferta: payload.marcaProveedorOferta,
  });

  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();
  const tabCotizaciones = process.env.SHEET_TAB_COTIZACIONES || 'Cotizacion_Items';

  if (!sheetId || !saEmail || !saKey) {
    return { persistedToSheet: false };
  }

  const token = await getServiceAccountAccessToken(saEmail, saKey, [
    'https://www.googleapis.com/auth/spreadsheets',
  ]);

  const existing = await fetchTabViaRestApi(sheetId, tabCotizaciones, token);
  const precioOferta = Math.round(payload.costoUnitarioPropio * (1 + payload.margenPct / 100));
  const rowValues = [
    payload.idUnicoItem,
    payload.costoUnitarioPropio,
    payload.margenPct,
    precioOferta,
    payload.marcaProveedorOferta || '',
    new Date().toISOString(),
  ];

  const rowIdx = existing.findIndex(
    (r, idx) => idx > 0 && String(r[0] || '').trim() === payload.idUnicoItem
  );

  if (rowIdx > 0) {
    const sheetRowNumber = rowIdx + 1;
    const updateUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}/values/${encodeURIComponent(
      `${tabCotizaciones}!A${sheetRowNumber}:F${sheetRowNumber}`
    )}?valueInputOption=USER_ENTERED`;
    const res = await fetch(updateUrl, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: [rowValues] }),
    });
    if (!res.ok) throw new Error(`Error actualizando ${tabCotizaciones} (${res.status})`);
  } else {
    const appendUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}/values/${encodeURIComponent(`${tabCotizaciones}!A:F`)}:append?valueInputOption=USER_ENTERED`;
    const res = await fetch(appendUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: [rowValues] }),
    });
    if (!res.ok) throw new Error(`Error agregando en ${tabCotizaciones} (${res.status})`);
  }

  return { persistedToSheet: true };
}





/**
 * Guarda de una sola vez el costo y el margen de muchos renglones del mismo proceso.
 * Lee la pestaña una vez y manda un solo batchUpdate con las filas que ya existen;
 * las que faltan van en un append. Sirve para el margen general del proceso.
 */
export async function saveCotizacionItems(
  payloads: {
    idUnicoItem: string;
    costoUnitarioPropio: number;
    margenPct: number;
    marcaProveedorOferta?: string;
  }[]
): Promise<{ persistedToSheet: boolean; updated: number; appended: number }> {
  for (const p of payloads) {
    memoryQuoteOverlay.set(p.idUnicoItem, {
      costoUnitarioPropio: p.costoUnitarioPropio,
      margenPct: p.margenPct,
      marcaProveedorOferta: p.marcaProveedorOferta,
    });
  }

  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();
  const tabCotizaciones = process.env.SHEET_TAB_COTIZACIONES || 'Cotizacion_Items';

  if (!sheetId || !saEmail || !saKey) {
    return { persistedToSheet: false, updated: 0, appended: 0 };
  }

  const token = await getServiceAccountAccessToken(saEmail, saKey, [
    'https://www.googleapis.com/auth/spreadsheets',
  ]);

  const existing = await fetchTabViaRestApi(sheetId, tabCotizaciones, token);
  const rowByItem = new Map<string, number>();
  existing.forEach((row, idx) => {
    const key = String(row[0] || '').trim();
    if (idx > 0 && key && !rowByItem.has(key)) rowByItem.set(key, idx + 1);
  });

  const stamp = new Date().toISOString();
  const updates: { range: string; values: (string | number)[][] }[] = [];
  const appends: (string | number)[][] = [];

  for (const p of payloads) {
    const rowValues: (string | number)[] = [
      p.idUnicoItem,
      p.costoUnitarioPropio,
      p.margenPct,
      Math.round(p.costoUnitarioPropio * (1 + p.margenPct / 100)),
      p.marcaProveedorOferta || '',
      stamp,
    ];
    const sheetRowNumber = rowByItem.get(p.idUnicoItem);
    if (sheetRowNumber) {
      updates.push({
        range: `${tabCotizaciones}!A${sheetRowNumber}:F${sheetRowNumber}`,
        values: [rowValues],
      });
    } else {
      appends.push(rowValues);
    }
  }

  if (updates.length > 0) {
    const res = await fetch(
      `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
        sheetId
      )}/values:batchUpdate`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ valueInputOption: 'USER_ENTERED', data: updates }),
      }
    );
    if (!res.ok) throw new Error(`Error actualizando ${tabCotizaciones} (${res.status})`);
  }

  if (appends.length > 0) {
    const appendUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
      sheetId
    )}/values/${encodeURIComponent(`${tabCotizaciones}!A:F`)}:append?valueInputOption=USER_ENTERED`;
    const res = await fetch(appendUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ values: appends }),
    });
    if (!res.ok) throw new Error(`Error agregando en ${tabCotizaciones} (${res.status})`);
  }

  return { persistedToSheet: true, updated: updates.length, appended: appends.length };
}

/**
 * Crea la pestaña si todavía no existe. Si ya está, Google devuelve 400 y seguimos.
 */
async function ensureSheetTab(
  sheetId: string,
  tabName: string,
  accessToken: string
): Promise<void> {
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}:batchUpdate`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ requests: [{ addSheet: { properties: { title: tabName } } }] }),
    cache: 'no-store',
  });
  if (!res.ok && res.status !== 400) {
    throw new Error(`No se pudo preparar la pestaña ${tabName} (${res.status})`);
  }
}

/**
 * Lee la pestaña de selección: qué licitaciones y qué renglones marcó el cliente.
 */
async function readSeleccionTab(sheetId: string, accessToken: string): Promise<SeleccionExport> {
  const matrix = await fetchTabViaRestApi(sheetId, seleccionTabName(), accessToken);
  const licitaciones: string[] = [];
  const items: string[] = [];

  for (let i = 1; i < matrix.length; i++) {
    const row = matrix[i] ?? [];
    const tipo = String(row[0] ?? '').trim().toLowerCase();
    const clave = String(row[1] ?? '').trim();
    if (!clave || !esMarcado(row[2])) continue;
    if (tipo === 'licitacion') licitaciones.push(clave);
    else if (tipo === 'item') items.push(clave);
  }

  return { licitaciones, items };
}

/**
 * Guarda (o destilda) las marcas del cliente en la pestaña Seleccion_Export.
 * Cada clave queda con una fila propia: marcado = SI / NO.
 */
export async function saveSeleccionExport(
  cambios: { tipo: SeleccionTipo; clave: string; marcado: boolean }[]
): Promise<{ persistedToSheet: boolean }> {
  for (const cambio of cambios) {
    memorySeleccionOverlay.set(seleccionKey(cambio.tipo, cambio.clave), cambio.marcado);
  }

  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();

  if (!sheetId || !saEmail || !saKey) {
    return { persistedToSheet: false };
  }

  const token = await getServiceAccountAccessToken(saEmail, saKey, [
    'https://www.googleapis.com/auth/spreadsheets',
  ]);

  const tab = seleccionTabName();
  await ensureSheetTab(sheetId, tab, token);

  const existing = await fetchTabViaRestApi(sheetId, tab, token);
  const filas = new Map<string, string[]>();

  for (let i = 1; i < existing.length; i++) {
    const row = existing[i] ?? [];
    const tipo = String(row[0] ?? '').trim().toLowerCase();
    const clave = String(row[1] ?? '').trim();
    if (!tipo || !clave) continue;
    filas.set(seleccionKey(tipo, clave), [tipo, clave, String(row[2] ?? ''), String(row[3] ?? '')]);
  }

  const ahoraIso = new Date().toISOString();
  for (const cambio of cambios) {
    const clave = String(cambio.clave || '').trim();
    if (!clave) continue;
    const tipo = cambio.tipo;
    filas.set(seleccionKey(tipo, clave), [tipo, clave, cambio.marcado ? 'SI' : 'NO', ahoraIso]);
  }

  const values = [SELECCION_HEADERS, ...Array.from(filas.values())];
  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}/values/${encodeURIComponent(`${tab}!A1:D${values.length}`)}?valueInputOption=USER_ENTERED`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ values }),
  });
  if (!res.ok) {
    throw new Error(`No se pudo guardar la selección en ${tab} (${res.status})`);
  }

  return { persistedToSheet: true };
}

/**
 * Guarda los renglones propios de costo de un proceso en la pestaña Cotizacion_Lineas.
 * Reescribe la pestaña completa: es chica y así no quedan filas huérfanas.
 */
export async function saveCotizacionLineas(
  nroProceso: string,
  lineas: CostLine[]
): Promise<{ persistedToSheet: boolean }> {
  const proceso = String(nroProceso || '').trim();
  if (!proceso) throw new Error('Falta nroProceso');

  const limpias: CostLine[] = lineas
    .filter((l) => String(l.descripcion || '').trim() !== '')
    .map((l, idx) => ({
      idLinea: String(l.idLinea || '').trim() || `${proceso}-L${idx + 1}`,
      nroProceso: proceso,
      descripcion: String(l.descripcion || '').trim(),
      tipo: normalizarTipoLinea(l.tipo),
      unidad: String(l.unidad || 'un').trim() || 'un',
      cantidad: Number(l.cantidad) || 0,
      costoUnitario: Number(l.costoUnitario) || 0,
      idUnicoItem: String(l.idUnicoItem || '').trim(),
      idOferta: String(l.idOferta || '').trim(),
    }));

  memoryLineasOverlay.set(proceso, limpias);

  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();

  if (!sheetId || !saEmail || !saKey) {
    return { persistedToSheet: false };
  }

  const token = await getServiceAccountAccessToken(saEmail, saKey, [
    'https://www.googleapis.com/auth/spreadsheets',
  ]);

  const tab = lineasTabName();
  await ensureSheetTab(sheetId, tab, token);

  const existing = await fetchTabViaRestApi(sheetId, tab, token);
  const filas: (string | number)[][] = [];
  const ahoraIso = new Date().toISOString();

  for (let i = 1; i < existing.length; i++) {
    const row = existing[i] ?? [];
    const proc = String(row[0] ?? '').trim();
    const desc = String(row[2] ?? '').trim();
    if (!proc || !desc) continue;
    if (proc === proceso) continue; // se reemplaza por lo que manda el panel
    filas.push([
      proc,
      String(row[1] ?? ''),
      desc,
      String(row[3] ?? ''),
      String(row[4] ?? ''),
      String(row[5] ?? ''),
      String(row[6] ?? ''),
      String(row[7] ?? ''),
      String(row[8] ?? ''),
      String(row[9] ?? ''),
    ]);
  }

  for (const l of limpias) {
    filas.push([
      l.nroProceso,
      l.idLinea,
      l.descripcion,
      l.tipo,
      l.unidad,
      String(l.cantidad),
      String(l.costoUnitario),
      l.idUnicoItem,
      ahoraIso,
      l.idOferta,
    ]);
  }

  const values = [LINEAS_HEADERS, ...filas];

  // Limpiar el cuerpo antes de escribir: si se borraron renglones, las filas
  // viejas tienen que desaparecer de la planilla, no quedar abajo.
  const clearUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}/values/${encodeURIComponent(`${tab}!A2:J`)}:clear`;
  const clearRes = await fetch(clearUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  if (!clearRes.ok) {
    throw new Error(`No se pudo limpiar ${tab} antes de guardar (${clearRes.status})`);
  }

  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}/values/${encodeURIComponent(
    `${tab}!A1:J${Math.max(values.length, 1)}`
  )}?valueInputOption=USER_ENTERED`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ values }),
  });
  if (!res.ok) {
    throw new Error(`No se pudo guardar los renglones en ${tab} (${res.status})`);
  }

  return { persistedToSheet: true };
}

/**
 * Guarda las ofertas alternativas de los renglones de un proceso
 * en la pestaña Cotizacion_Ofertas. La oferta básica no va acá: es la del renglón.
 */
export async function saveOfertasAlternativas(
  nroProceso: string,
  ofertas: OfertaAlternativa[]
): Promise<{ persistedToSheet: boolean }> {
  const proceso = String(nroProceso || '').trim();
  if (!proceso) throw new Error('Falta nroProceso');

  const limpias: OfertaAlternativa[] = ofertas
    .filter((o) => String(o.idUnicoItem || '').trim() && String(o.idOferta || '').trim())
    .map((o) => ({
      idOferta: String(o.idOferta).trim(),
      idUnicoItem: String(o.idUnicoItem).trim(),
      etiqueta: String(o.etiqueta || '').trim() || `Alternativa ${o.idOferta}`,
      margenPct: Number(o.margenPct) || 0,
      marca: String(o.marca || '').trim(),
    }));

  // Overlay: se reemplazan las de este proceso
  const idsDelProceso = new Set<string>([
    ...limpias.map((o) => o.idUnicoItem),
    ...Array.from(memoryOfertasOverlay.keys()).filter((k) => k.startsWith(proceso)),
  ]);
  for (const idItem of idsDelProceso) memoryOfertasOverlay.delete(idItem);
  for (const oferta of limpias) {
    const list = memoryOfertasOverlay.get(oferta.idUnicoItem) ?? [];
    list.push(oferta);
    memoryOfertasOverlay.set(oferta.idUnicoItem, list);
  }

  const sheetId = (process.env.GOOGLE_SHEETS_ID || DEFAULT_SHEET_ID).trim();
  const saEmail = (process.env.GOOGLE_SERVICE_ACCOUNT_EMAIL || '').trim();
  const saKey = (process.env.GOOGLE_PRIVATE_KEY || '').trim();

  if (!sheetId || !saEmail || !saKey) {
    return { persistedToSheet: false };
  }

  const token = await getServiceAccountAccessToken(saEmail, saKey, [
    'https://www.googleapis.com/auth/spreadsheets',
  ]);

  const tab = ofertasTabName();
  await ensureSheetTab(sheetId, tab, token);

  const existing = await fetchTabViaRestApi(sheetId, tab, token);
  const filas: (string | number)[][] = [];
  const ahoraIso = new Date().toISOString();

  for (let i = 1; i < existing.length; i++) {
    const row = existing[i] ?? [];
    const proc = String(row[0] ?? '').trim();
    const idItem = String(row[1] ?? '').trim();
    if (!proc || !idItem) continue;
    if (proc === proceso) continue; // se reemplaza por lo que manda el panel
    filas.push([
      proc,
      idItem,
      String(row[2] ?? ''),
      String(row[3] ?? ''),
      String(row[4] ?? ''),
      String(row[5] ?? ''),
      String(row[6] ?? ''),
    ]);
  }

  for (const o of limpias) {
    filas.push([
      proceso,
      o.idUnicoItem,
      o.idOferta,
      o.etiqueta,
      o.margenPct,
      ahoraIso,
      o.marca || '',
    ]);
  }

  const values = [OFERTAS_HEADERS, ...filas];

  const clearUrl = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}/values/${encodeURIComponent(`${tab}!A2:G`)}:clear`;
  const clearRes = await fetch(clearUrl, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({}),
  });
  if (!clearRes.ok) {
    throw new Error(`No se pudo limpiar ${tab} antes de guardar (${clearRes.status})`);
  }

  const url = `https://sheets.googleapis.com/v4/spreadsheets/${encodeURIComponent(
    sheetId
  )}/values/${encodeURIComponent(
    `${tab}!A1:G${Math.max(values.length, 1)}`
  )}?valueInputOption=USER_ENTERED`;
  const res = await fetch(url, {
    method: 'PUT',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ values }),
  });
  if (!res.ok) {
    throw new Error(`No se pudo guardar las ofertas en ${tab} (${res.status})`);
  }

  return { persistedToSheet: true };
}
