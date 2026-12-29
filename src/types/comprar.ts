export type UrgencyCategory = 'URGENTE' | 'SEMANA' | 'FUTURO' | 'VENCIDO' | 'ANOMALIA';

export type InternalPipelineStatus =
  | 'Nuevo'
  | 'En análisis'
  | 'A cotizar'
  | 'Presentada'
  | 'Descartada';

/**
 * Estado interno tal como está guardado en Gestion_Interna.
 * '' = el proceso todavía no tiene estado guardado: no se asume ninguno.
 */
export type EstadoInterno = InternalPipelineStatus | '';

export type TipoCompraIA = 'Materiales' | 'Servicios' | 'Obra / Mixto';

export interface ParsedSibysAttribute {
  key: string;
  value: string;
}

export interface TenderItem {
  idUnicoItem: string; // e.g. "84/3-1777-LPR26-R14"
  nroProceso: string;
  objetoCorto: string;
  nroItem: number;
  descripcion: string;
  familiaProducto: string;
  atributos: ParsedSibysAttribute[];
  unidadMedida: string;
  cantidad: number;
  precioEstimadoUnitario: number | null;
  subtotalEstimado: number | null;
  rubroItem: string;
  codigoSibys: string;
  objetoGasto: string; // e.g. "2.5.5", "3.4.6", "4.2.1"
  incisoTipo: 'Bienes de consumo' | 'Servicios no personales' | 'Bienes de uso / Obra' | 'Otro';
  observacionPliegoPdf?: string;
  permiteParcialRenglon?: string;
  exigeMuestra?: boolean;
  esClonSIBYS?: boolean;
  // Variables operativas de cotización humana (pestaña Cotizacion_Items)
  costoUnitarioPropio: number;
  margenPct: number;
  marcaProveedorOferta?: string;
  /** Ofertas alternativas del renglón (pestaña Cotizacion_Ofertas). */
  ofertasAlternativas: OfertaAlternativa[];
}

/**
 * Naturaleza de un renglón propio de costo (los que carga Lean, no los del pliego).
 */
export type TipoLineaCosto = 'Mano de obra' | 'Material' | 'Otro';

/**
 * Renglón propio de costo, cargado a mano y repartido entre los ítems del pliego.
 * Lo que queda con idUnicoItem vacío no está en ningún ítem: no se cobra.
 */
export interface CostLine {
  idLinea: string;
  nroProceso: string;
  descripcion: string;
  tipo: TipoLineaCosto;
  unidad: string;
  cantidad: number;
  costoUnitario: number;
  /** idUnicoItem del ítem del pliego al que está asignado. '' = sin asignar. */
  idUnicoItem: string;
  /** '' = oferta básica. Si no, el idOferta de una alternativa del ítem. */
  idOferta: string;
}

/**
 * Oferta alternativa de un renglón del pliego, como las de COMPR.AR.
 * La básica no vive acá: es la del renglón (costo unitario propio + margen).
 */
export interface OfertaAlternativa {
  idOferta: string;
  idUnicoItem: string;
  etiqueta: string;
  margenPct: number;
  /** Marca o proveedor de la oferta alternativa, si se cargó. */
  marca?: string;
}

export interface TenderCircularOrDoc {
  idDoc: string;
  nroProceso: string;
  tipoDoc: 'PBCP' | 'PET' | 'Anexo' | 'Circular' | 'Acta';
  titulo: string;
  resumenIA: string;
  fechaPublicacion: string;
  urlDescarga?: string;
}

export interface TenderProcess {
  // 1. Identificación y Encuadre (COMPR.AR)
  nroProceso: string;
  nombreDescriptivo?: string;
  objeto: string;
  expediente: string;
  tipoProceso: string; // Licitación Pública | Licitación Privada | Contratación Directa
  modalidad: string; // Sin modalidad | Orden de Compra Abierta (OCA) | Llave en mano | Compulsa abreviada
  alcance: string; // Nacional | Internacional
  etapa: string; // Única | Múltiple
  encuadreLegal: string;
  causalContratacion?: string;
  estadoComprar: string;
  linkPliego: string;

  // 2. Organismo Comprador y Destino
  organismo: string;
  unidadEjecutora: string;
  nroSolicitudContratacion?: string;
  provinciaLocalidadEntrega: string;
  provincia: string; // Provincia normalizada para el filtro (o "Sin determinar")
  esNOA: boolean; // La planilla lo marca o la provincia de entrega es del NOA
  domicilioEntrega: string;
  contactoUoc?: string;

  // 3. Cronograma Oficial
  fechaPublicacion: string;
  finRecepcionConsultas: string;
  fechaApertura: string; // DD/MM/YYYY
  horaApertura: string; // HH:MM
  aperturaTimestampMs: number | null;
  visitaObraMuestras: string;
  urgenciaCategoria: UrgencyCategory;
  urgenciaEtiqueta: string;

  // 4. Condiciones Comerciales y Financieras
  monedaCotizacion: string;
  reglaCotizacionRenglon: string;
  admiteAlternativas: string;
  presupuestoOficialPdf: string;
  plazoMantenimientoOferta: string;
  plazoEntregaDuracion: string;
  opcionProrroga: string;
  formaPlazoPago: string;
  anticipoFinanciero: string;

  // 5. Garantías y Requisitos Mínimos
  garantiaMantenimientoOferta: string;
  garantiaCumplimientoContrato: string;
  formasGarantiaAdmitidas: string;
  requisitosAdministrativos: string[];
  requisitosEconomicos: string[];
  requisitosTecnicos: string[];

  // 6. Clasificación e Inteligencia Agéntica
  rubroComprar: string;
  rubroRealIA: string;
  tipoCompraIA: TipoCompraIA;
  esRuidoCatalogacion: boolean;
  scoreRelevanciaIA: number;
  resumenEjecutivoIA: string;
  alertasRiesgoIA: string[];
  cantidadRenglones: number;
  cantidadCirculares: number;

  // 7. Gestión Interna Humana (pestaña Gestion_Interna)
  estadoInterno: EstadoInterno;
  responsable: string;
  notasEquipo: string;

  // Relaciones 1:N
  items: TenderItem[];
  documentos: TenderCircularOrDoc[];

  /** Renglones propios de costo (pestaña Cotizacion_Lineas), repartidos entre los ítems. */
  lineasCosto: CostLine[];
}

/**
 * Filas que el cliente marcó para bajar a Excel (pestaña Seleccion_Export).
 * La marca vive en la planilla, así no se pierde al recargar ni al cambiar de equipo.
 */
export interface SeleccionExport {
  /** N° de proceso marcados. */
  licitaciones: string[];
  /** idUnicoItem marcados, con el formato "84/3-1777-LPR26-R14". */
  items: string[];
}

export interface DashboardDataset {
  sourceMode: 'service-account' | 'public-sheet-csv' | 'seed-demo' | 'unavailable';
  sheetIdConfigured: boolean;
  writeEnabled: boolean;
  syncedAtIso: string;
  totalProcesos: number;
  totalRenglonesSheet: number;
  tenders: TenderProcess[];
  seleccionExport: SeleccionExport;
  warnings: string[];
  /** true cuando no se pudo leer la planilla: el panel no muestra datos de ejemplo. */
  readError?: boolean;
}
