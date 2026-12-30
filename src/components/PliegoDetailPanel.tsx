'use client';

import { useState } from 'react';
import {
  AlertTriangle,
  Building2,
  CalendarClock,
  CheckCircle2,
  Copy,
  Download,
  ExternalLink,
  FileDown,
  FileSpreadsheet,
  FileText,
  Layers,
  MapPin,
  Percent,
  Plus,
  Save,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  UserCheck,
} from 'lucide-react';
import type {
  CostLine,
  EstadoInterno,
  OfertaAlternativa,
  TenderItem,
  TenderProcess,
  TipoLineaCosto,
} from '@/types/comprar';
import { buildItemsExport, downloadXlsx, itemsFileName } from '@/lib/excel-export';
import { buildGrillaPrecios, grillaFileName } from '@/lib/export-grilla';
import {
  aplicarPreciosProveedor,
  buildListaProveedor,
  leerPreciosProveedor,
  listaProveedorFileName,
  revisarImportacion,
  type FilaRevision,
} from '@/lib/lista-proveedor';
import { readTableFile } from '@/lib/xlsx-read';
import { downloadCotizacionPdf } from '@/lib/pdf-cotizacion';

interface PliegoDetailPanelProps {
  tender: TenderProcess;
  /** idUnicoItem marcados para bajar a Excel (se guardan en la planilla). */
  itemsMarcados: Set<string>;
  onToggleItem: (idUnicoItem: string, marcado: boolean) => void;
  onMarcarItems: (ids: string[], marcado: boolean) => void;
  onUpdateProceso: (
    nroProceso: string,
    patch: {
      estadoInterno: EstadoInterno;
      responsable: string;
      notasEquipo: string;
    }
  ) => Promise<void>;
  onUpdateItemQuote: (
    nroProceso: string,
    idUnicoItem: string,
    patch: { costoUnitarioPropio: number; margenPct: number; marcaProveedorOferta?: string }
  ) => Promise<void>;
  /** Guarda los renglones propios de costo repartidos entre los ítems del pliego. */
  onSaveLineas: (nroProceso: string, lineas: CostLine[]) => Promise<void>;
  /** Aplica el mismo margen a los renglones del proceso que todavía no tienen margen. */
  onAplicarMargenGeneral: (
    nroProceso: string,
    items: { idUnicoItem: string; costoUnitarioPropio: number; marcaProveedorOferta?: string }[],
    margenPct: number
  ) => Promise<void>;
  /** Guarda las ofertas alternativas de los renglones del proceso. */
  onSaveOfertas: (nroProceso: string, ofertas: OfertaAlternativa[]) => Promise<void>;
  /** Borra toda la carga del proceso: costos, renglones, ofertas y márgenes. */
  onBorrarTodo: (nroProceso: string, ids: string[]) => Promise<void>;
}

const PIPELINE_OPTIONS: Exclude<EstadoInterno, ''>[] = [
  'Nuevo',
  'En análisis',
  'A cotizar',
  'Presentada',
  'Descartada',
];

/** Importes siempre con dos decimales: coma decimal y punto de miles. */
function formatARS(value: number): string {
  const n = Number.isFinite(value) ? value : 0;
  return (
    '$ ' +
    n.toLocaleString('es-AR', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })
  );
}

export function PliegoDetailPanel({
  tender,
  itemsMarcados,
  onToggleItem,
  onMarcarItems,
  onUpdateProceso,
  onUpdateItemQuote,
  onAplicarMargenGeneral,
  onSaveLineas,
  onSaveOfertas,
  onBorrarTodo,
}: PliegoDetailPanelProps) {
  const [subTab, setSubTab] = useState<
    'variables' | 'renglones' | 'requisitos' | 'cotizacion'
  >('variables');
  const [itemFilter, setItemFilter] = useState('');
  const [responsableDraft, setResponsableDraft] = useState(tender.responsable);
  const [notasDraft, setNotasDraft] = useState(tender.notasEquipo);
  const [savingMeta, setSavingMeta] = useState(false);
  const [copiedId, setCopiedId] = useState(false);
  const [exportandoExcel, setExportandoExcel] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportListo, setExportListo] = useState(false);

  // Renglones propios de costo repartidos entre los ítems del pliego (Cotizacion_Lineas)
  const [lineas, setLineas] = useState<CostLine[]>(tender.lineasCosto ?? []);
  const [guardandoLineas, setGuardandoLineas] = useState(false);
  const [lineasMsg, setLineasMsg] = useState<string | null>(null);
  const [pdfError, setPdfError] = useState<string | null>(null);
  const [pdfListo, setPdfListo] = useState(false);

  // Margen general del proceso (pestaña 4): se aplica a los renglones sin margen
  const [margenGeneral, setMargenGeneral] = useState('');
  const [aplicandoMargenGeneral, setAplicandoMargenGeneral] = useState(false);
  const [margenGeneralMsg, setMargenGeneralMsg] = useState<string | null>(null);

  // Circuito con el proveedor: lista sin precios de salida, precios de vuelta
  const [importandoPrecios, setImportandoPrecios] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);
  /** Tabla de lo que entró del archivo del proveedor, queda hasta cerrarla. */
  const [revisionImport, setRevisionImport] = useState<FilaRevision[] | null>(null);
  const [filtroRevision, setFiltroRevision] = useState<
    'todos' | 'con-precio' | 'sin-precio' | 'ajeno' | 'ambiguo'
  >('todos');
  /** Ítems marcados para la lista del proveedor (uno por ítem, no por renglón de costo). */
  const [marcadosProveedor, setMarcadosProveedor] = useState<Set<string>>(new Set());

  // Borrar toda la carga del proceso
  const [borrando, setBorrando] = useState(false);
  const [borradoMsg, setBorradoMsg] = useState<string | null>(null);

  // Ofertas alternativas por renglón (Cotizacion_Ofertas) y cuál se está viendo
  const [ofertas, setOfertas] = useState<OfertaAlternativa[]>(
    () => tender.items.flatMap((it) => it.ofertasAlternativas ?? [])
  );
  const [ofertaActiva, setOfertaActiva] = useState<Record<string, string>>({});

  // Sincronizar borradores locales cuando cambia el proceso seleccionado
  const [prevId, setPrevId] = useState(tender.nroProceso);
  if (prevId !== tender.nroProceso) {
    setPrevId(tender.nroProceso);
    setResponsableDraft(tender.responsable);
    setNotasDraft(tender.notasEquipo);
    setItemFilter('');
    setLineas(tender.lineasCosto ?? []);
    setOfertas(tender.items.flatMap((it) => it.ofertasAlternativas ?? []));
    setOfertaActiva({});
    setLineasMsg(null);
    setPdfError(null);
    setPdfListo(false);
    setMargenGeneral('');
    setMargenGeneralMsg(null);
    setImportMsg(null);
    setRevisionImport(null);
    setFiltroRevision('todos');
    setMarcadosProveedor(new Set());
    setBorradoMsg(null);
  }

  const lineasSinAsignar = lineas.filter(
    (l) => !l.idUnicoItem || !tender.items.some((it) => it.idUnicoItem === l.idUnicoItem)
  );
  const itemsConLineas = tender.items.filter((it) =>
    lineas.some((l) => l.idUnicoItem === it.idUnicoItem)
  );
  const etiquetaPorOferta = new Map(ofertas.map((o) => [o.idOferta, o.etiqueta]));
  const totalSinAsignar = lineasSinAsignar.reduce(
    (acc, l) => acc + (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0),
    0
  );

  async function persistirLineas(next: CostLine[]) {
    setLineas(next);
    setGuardandoLineas(true);
    setLineasMsg(null);
    try {
      await onSaveLineas(tender.nroProceso, next);
    } catch {
      setLineasMsg('No pudimos guardar los renglones en la planilla.');
    } finally {
      setGuardandoLineas(false);
    }
  }

  function agregarLinea(idUnicoItem = '', idOferta = '') {
    const nueva: CostLine = {
      idLinea: `${tender.nroProceso}-L${Date.now().toString(36)}${Math.random()
        .toString(36)
        .slice(2, 5)}`,
      nroProceso: tender.nroProceso,
      descripcion: '',
      tipo: 'Material',
      unidad: 'un',
      cantidad: 1,
      costoUnitario: 0,
      idUnicoItem,
      idOferta,
    };
    setLineas((prev) => [...prev, nueva]);
  }

  function cambiarLinea(idLinea: string, patch: Partial<CostLine>) {
    setLineas((prev) => prev.map((l) => (l.idLinea === idLinea ? { ...l, ...patch } : l)));
  }

  /** Edita y guarda: se usa al salir del campo, cuando el dato ya está completo. */
  function editarLinea(idLinea: string, patch: Partial<CostLine>) {
    const next = lineas.map((l) => (l.idLinea === idLinea ? { ...l, ...patch } : l));
    void persistirLineas(next);
  }

  function asignarLinea(idLinea: string, idUnicoItem: string) {
    const next = lineas.map((l) => (l.idLinea === idLinea ? { ...l, idUnicoItem } : l));
    void persistirLineas(next);
  }

  function borrarLinea(idLinea: string) {
    const next = lineas.filter((l) => l.idLinea !== idLinea);
    void persistirLineas(next);
  }

  async function persistirOfertas(next: OfertaAlternativa[]) {
    setOfertas(next);
    try {
      await onSaveOfertas(tender.nroProceso, next);
    } catch {
      setLineasMsg('No pudimos guardar las ofertas alternativas.');
    }
  }

  function agregarOferta(item: TenderItem) {
    const delItem = ofertas.filter((o) => o.idUnicoItem === item.idUnicoItem);
    const idOferta = `A${delItem.length + 1}-${Date.now().toString(36).slice(-4)}`;
    const nueva: OfertaAlternativa = {
      idOferta,
      idUnicoItem: item.idUnicoItem,
      etiqueta: `Alternativa ${delItem.length + 1}`,
      margenPct: item.margenPct,
    };
    setOfertaActiva((prev) => ({ ...prev, [item.idUnicoItem]: idOferta }));
    void persistirOfertas([...ofertas, nueva]);
  }

  function borrarOferta(item: TenderItem, idOferta: string) {
    setOfertaActiva((prev) => ({ ...prev, [item.idUnicoItem]: '' }));
    void persistirOfertas(ofertas.filter((o) => o.idOferta !== idOferta));
    const quedan = lineas.filter((l) => l.idOferta !== idOferta);
    if (quedan.length !== lineas.length) void persistirLineas(quedan);
  }

  function cambiarMarcaOferta(idOferta: string, marca: string) {
    const next = ofertas.map((o) => (o.idOferta === idOferta ? { ...o, marca } : o));
    void persistirOfertas(next);
  }

  function cambiarMargenOferta(idOferta: string, margenPct: number) {
    const next = ofertas.map((o) => (o.idOferta === idOferta ? { ...o, margenPct } : o));
    void persistirOfertas(next);
  }

  const grilla = buildGrillaPrecios({
    ...tender,
    lineasCosto: lineas,
    items: tender.items.map((it) => ({
      ...it,
      ofertasAlternativas: ofertas.filter((o) => o.idUnicoItem === it.idUnicoItem),
    })),
  });

  function descargarGrilla() {
    downloadXlsx(grillaFileName(tender), { name: 'Grilla', columns: grilla.headers.map((h) => ({ header: h, width: 18 })), rows: grilla.rows });
  }

  /** Lista para mandarle al proveedor: código, detalle y cantidad, sin precios. */
  function descargarListaProveedor() {
    const lista = buildListaProveedor(tender, itemsParaListaProveedor);
    downloadXlsx(listaProveedorFileName(tender), {
      name: 'Lista proveedor',
      columns: lista.headers.map((h, i) => ({ header: h, width: i === 1 ? 60 : 20 })),
      rows: lista.rows,
    });
  }

  function alternarMarcadoProveedor(idUnicoItem: string, marcado: boolean) {
    setMarcadosProveedor((prev) => {
      const next = new Set(prev);
      if (marcado) next.add(idUnicoItem);
      else next.delete(idUnicoItem);
      return next;
    });
  }

  function marcarTodosProveedor(marcado: boolean) {
    setMarcadosProveedor(
      marcado ? new Set(tender.items.map((it) => it.idUnicoItem)) : new Set<string>()
    );
  }

  /** Lee el archivo que vuelve del proveedor y carga el costo en cada renglón. */
  async function importarPreciosProveedor(file: File) {
    setImportMsg(null);
    setImportandoPrecios(true);
    try {
      const filas = await readTableFile(file);
      const lectura = leerPreciosProveedor(filas);
      if (!lectura.ok) {
        setImportMsg(lectura.error || 'No pudimos leer el archivo.');
        return;
      }

      setRevisionImport(revisarImportacion(tender, lectura.filas));
      setFiltroRevision('todos');

      const resultado = aplicarPreciosProveedor(tender, lectura.precios, lineas);
      if (resultado.aplicados === 0) {
        setImportMsg(
          'Ningún código del archivo coincide con los renglones de este proceso. Revisá que sea la lista de este proceso.'
        );
        return;
      }

      await persistirLineas(resultado.lineas);

      const partes: string[] = [
        `${resultado.aplicados} ${
          resultado.aplicados === 1 ? 'renglón cargado' : 'renglones cargados'
        } con el costo del proveedor`,
      ];
      if (lectura.sinPrecio.length > 0) {
        partes.push(`${lectura.sinPrecio.length} sin precio en el archivo`);
      }
      if (resultado.noEncontrados.length > 0) {
        const muestra = resultado.noEncontrados.slice(0, 3).join(', ');
        partes.push(
          `${resultado.noEncontrados.length} con código que no está en este proceso (${muestra}${
            resultado.noEncontrados.length > 3 ? '...' : ''
          })`
        );
      }
      if (resultado.ambiguos.length > 0) {
        partes.push(
          `${resultado.ambiguos.length} con código SIBYS repetido en varios renglones: no se asignaron (${resultado.ambiguos
            .slice(0, 3)
            .join(', ')}${resultado.ambiguos.length > 3 ? '...' : ''})`
        );
      }
      if (resultado.conOtrosRenglones > 0) {
        partes.push(
          `${resultado.conOtrosRenglones} ya tenían otros renglones de costo y se les sumó el del proveedor`
        );
      }
      setImportMsg(partes.join(' · '));
    } catch {
      setImportMsg(
        'No pudimos leer el archivo. Tiene que ser el Excel de la lista del proveedor (.xlsx) o un .csv.'
      );
    } finally {
      setImportandoPrecios(false);
    }
  }

  function generarPdf() {
    setPdfError(null);
    if (itemsConLineas.length === 0) {
      setPdfError('Asigná al menos un renglón a un ítem del pliego para generar el PDF.');
      return;
    }
    try {
      downloadCotizacionPdf({
        ...tender,
        lineasCosto: lineas,
        items: tender.items.map((it) => ({
          ...it,
          ofertasAlternativas: ofertas.filter((o) => o.idUnicoItem === it.idUnicoItem),
        })),
      });
      setPdfListo(true);
      setTimeout(() => setPdfListo(false), 4000);
    } catch {
      setPdfError('No pudimos armar el PDF. Probá de nuevo.');
    }
  }

  const totalOfertaSimulada = tender.items.reduce((acc, it) => {
    const unit = it.costoUnitarioPropio * (1 + it.margenPct / 100);
    return acc + unit * it.cantidad;
  }, 0);

  const filteredItems = itemFilter.trim()
    ? tender.items.filter((it) =>
        `${it.nroItem} ${it.descripcion} ${it.codigoSibys} ${it.objetoGasto} ${it.observacionPliegoPdf || ''}`
          .toLowerCase()
          .includes(itemFilter.toLowerCase())
      )
    : tender.items;

  // Renglones de esta licitación marcados para el Excel (viven en la planilla).
  const marcadosDeEsteProceso = tender.items.filter((it) => itemsMarcados.has(it.idUnicoItem));
  const todosLosVisiblesMarcados =
    filteredItems.length > 0 && filteredItems.every((it) => itemsMarcados.has(it.idUnicoItem));

  // Lista del proveedor: un renglón por ítem del pliego. Si no hay nada marcado, va todo.
  const itemsParaListaProveedor = marcadosProveedor.size
    ? tender.items.filter((it) => marcadosProveedor.has(it.idUnicoItem))
    : tender.items;
  const todosMarcadosProveedor =
    tender.items.length > 0 && tender.items.every((it) => marcadosProveedor.has(it.idUnicoItem));

  function marcarTodosLosVisibles() {
    const ids = filteredItems.map((it) => it.idUnicoItem);
    if (ids.length === 0) return;
    onMarcarItems(ids, !todosLosVisiblesMarcados);
  }

  // Elegir un estado guarda al instante, sin pasar por el botón Guardar.
  // Manda el responsable y la nota que ya estaban guardados: lo escrito sin guardar no se pisa.
  async function handleChangeEstado(nextStatus: EstadoInterno) {
    setSavingMeta(true);
    try {
      await onUpdateProceso(tender.nroProceso, {
        estadoInterno: nextStatus,
        responsable: tender.responsable,
        notasEquipo: tender.notasEquipo,
      });
    } finally {
      setSavingMeta(false);
    }
  }

  // El responsable también se guarda solo, al salir del campo.
  async function handleResponsableBlur() {
    const limpio = responsableDraft.trim();
    if (limpio === tender.responsable) return;
    setSavingMeta(true);
    try {
      await onUpdateProceso(tender.nroProceso, {
        estadoInterno: tender.estadoInterno,
        responsable: limpio,
        notasEquipo: tender.notasEquipo,
      });
    } finally {
      setSavingMeta(false);
    }
  }

  // La nota se escribe a mano: se guarda solo con el botón.
  async function handleSaveNota() {
    setSavingMeta(true);
    try {
      await onUpdateProceso(tender.nroProceso, {
        estadoInterno: tender.estadoInterno,
        responsable: responsableDraft.trim(),
        notasEquipo: notasDraft,
      });
    } finally {
      setSavingMeta(false);
    }
  }

  async function handleExportItemsExcel() {
    if (exportandoExcel) return;
    if (marcadosDeEsteProceso.length === 0) {
      setExportError('Marcá al menos un renglón para bajar el Excel.');
      return;
    }
    setExportandoExcel(true);
    setExportError(null);
    try {
      const res = await fetch(
        `/api/exportar?tab=items&proceso=${encodeURIComponent(tender.nroProceso)}`
      );
      const json = (await res.json()) as {
        ok: boolean;
        headers?: string[];
        rows?: string[][];
      };
      if (!json.ok || !json.headers || !json.rows) {
        setExportError('No pudimos leer la planilla. Probá de nuevo en un minuto.');
        return;
      }
      const sheet = buildItemsExport(
        { headers: json.headers, rows: json.rows },
        tender,
        marcadosDeEsteProceso.map((it) => it.nroItem)
      );
      downloadXlsx(itemsFileName(tender.nroProceso), sheet);
      setExportListo(true);
      setTimeout(() => setExportListo(false), 4000);
    } catch {
      setExportError('No pudimos generar el Excel. Probá de nuevo en un minuto.');
    } finally {
      setExportandoExcel(false);
    }
  }

  /** Margen general: un solo margen para los renglones que todavía no tienen margen. */
  async function aplicarMargenGeneral() {
    const valor = Number(String(margenGeneral).replace(',', '.'));
    if (!Number.isFinite(valor) || valor <= 0) {
      setMargenGeneralMsg('Poné un margen mayor a 0.');
      return;
    }
    const sinMargen = tender.items.filter((it) => (Number(it.margenPct) || 0) === 0);
    if (sinMargen.length === 0) {
      setMargenGeneralMsg('Todos los renglones ya tienen margen cargado: no toqué ninguno.');
      return;
    }
    setAplicandoMargenGeneral(true);
    setMargenGeneralMsg(null);
    try {
      await onAplicarMargenGeneral(
        tender.nroProceso,
        sinMargen.map((it) => ({
          idUnicoItem: it.idUnicoItem,
          costoUnitarioPropio: Number(it.costoUnitarioPropio) || 0,
          marcaProveedorOferta: it.marcaProveedorOferta,
        })),
        valor
      );
      const quedaron = tender.items.length - sinMargen.length;
      setMargenGeneralMsg(
        `Margen ${valor}% aplicado a ${sinMargen.length} ${
          sinMargen.length === 1 ? 'renglón' : 'renglones'
        }.` + (quedaron > 0 ? ` ${quedaron} ya tenían margen y quedaron igual.` : '')
      );
    } catch {
      setMargenGeneralMsg('No pudimos guardar el margen general. Probá de nuevo.');
    } finally {
      setAplicandoMargenGeneral(false);
    }
  }

  /** Borra toda la carga de cotización del proceso, con conteo y confirmación previa. */
  async function borrarTodaLaCarga() {
    const itemsConCarga = tender.items.filter(
      (it) =>
        (Number(it.costoUnitarioPropio) || 0) !== 0 ||
        (Number(it.margenPct) || 0) !== 0 ||
        String(it.marcaProveedorOferta || '').trim() !== ''
    ).length;
    const totalOfertas = ofertas.length;

    const detalle = [
      `${itemsConCarga} ${itemsConCarga === 1 ? 'ítem' : 'ítems'} con costo, margen o marca`,
      `${lineas.length} ${lineas.length === 1 ? 'renglón de costo' : 'renglones de costo'}`,
      `${totalOfertas} ${totalOfertas === 1 ? 'oferta alternativa' : 'ofertas alternativas'}`,
    ].join('\n· ');

    const aviso =
      `Se va a borrar toda la carga de este proceso:\n· ${detalle}\n\n` +
      'El margen es el mismo en las dos pestañas (2 y 4), así que también se borra en la otra.\n' +
      'El proceso no se toca: queda abierto y vacío, listo para cargar de nuevo.\n\n¿Borrar?';

    if (typeof window !== 'undefined' && !window.confirm(aviso)) return;

    setBorrando(true);
    setBorradoMsg(null);
    try {
      await onBorrarTodo(
        tender.nroProceso,
        tender.items.map((it) => it.idUnicoItem)
      );
      setLineas([]);
      setOfertas([]);
      setOfertaActiva({});
      setImportMsg(null);
      setRevisionImport(null);
      setMargenGeneralMsg(null);
      setMarcadosProveedor(new Set());
      setBorradoMsg('Listo: la carga del proceso quedó vacía. El proceso sigue abierto.');
    } catch {
      setBorradoMsg('No pudimos borrar la carga. Probá de nuevo.');
    } finally {
      setBorrando(false);
    }
  }

  function copyProcessId() {
    navigator.clipboard.writeText(tender.nroProceso);
    setCopiedId(true);
    setTimeout(() => setCopiedId(false), 1500);
  }

  return (
    <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl shadow-xs overflow-hidden">
      {/* CABECERA DEL PLIEGO */}
      <div className="p-4 sm:p-5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/60 dark:bg-slate-900/50 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={copyProcessId}
              title="Copiar N° de proceso"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 font-mono text-xs font-bold cursor-pointer hover:opacity-90"
            >
              <span>{tender.nroProceso}</span>
              <Copy className="w-3 h-3" />
            </button>
            {copiedId ? (
              <span className="text-xs text-emerald-600 dark:text-emerald-400 font-medium">
                Copiado
              </span>
            ) : null}
            <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
              {tender.tipoProceso}
            </span>
            <span className="px-2 py-0.5 rounded-md text-xs font-medium bg-indigo-50 text-indigo-700 dark:bg-indigo-950/70 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800">
              {tender.modalidad}
            </span>
            {tender.esNOA ? (
              <span
                title="Proceso del NOA (Tucumán, Salta, Santiago del Estero, Catamarca, Jujuy o La Rioja)"
                className="px-2 py-0.5 rounded-md text-xs font-bold bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300 border border-amber-200 dark:border-amber-900"
              >
                NOA
              </span>
            ) : null}

            {lineasSinAsignar.length > 0 ? (
              <button
                type="button"
                onClick={() => setSubTab('cotizacion')}
                title="Renglones propios que no están en ningún ítem del pliego: no se cobran"
                className="px-2 py-0.5 rounded-md text-xs font-bold bg-rose-100 text-rose-800 dark:bg-rose-950/70 dark:text-rose-300 border border-rose-300 dark:border-rose-900 inline-flex items-center gap-1 cursor-pointer"
              >
                <AlertTriangle className="w-3.5 h-3.5" />
                <span>
                  {lineasSinAsignar.length} renglón{lineasSinAsignar.length === 1 ? '' : 'es'} sin
                  asignar
                </span>
              </button>
            ) : null}
          </div>

          <a
            href={tender.linkPliego}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-semibold transition"
          >
            <span>Abrir Pliego en COMPR.AR</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </a>
        </div>

        <div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white leading-snug">
            {tender.objeto}
          </h2>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-1.5 text-xs text-slate-600 dark:text-slate-400">
            <span className="inline-flex items-center gap-1">
              <Building2 className="w-3.5 h-3.5 text-slate-400" />
              {tender.organismo}
            </span>
            <span>UOC: {tender.unidadEjecutora}</span>
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3.5 h-3.5 text-slate-400" />
              <span className="font-medium text-slate-700 dark:text-slate-300">
                {tender.provincia}
              </span>
            </span>
          </div>
        </div>

        {/* BARRA DE GESTIÓN INTERNA BIDIRECCIONAL */}
        <div className="pt-2 border-t border-slate-200/80 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
          <div className="sm:col-span-4">
            <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Estado Interno (Gestion_Interna)
            </label>
            <select
              value={tender.estadoInterno}
              onChange={(e) => handleChangeEstado(e.target.value as EstadoInterno)}
              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-semibold"
            >
              <option value="">Sin estado</option>
              {PIPELINE_OPTIONS.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
          </div>

          <div className="sm:col-span-3">
            <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
              Responsable
            </label>
            <div className="relative">
              <input
                type="text"
                value={responsableDraft}
                onChange={(e) => setResponsableDraft(e.target.value)}
                onBlur={handleResponsableBlur}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') e.currentTarget.blur();
                }}
                placeholder="Ej: Martín G."
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
          </div>

          <div className="sm:col-span-5 flex gap-1.5">
            <div className="flex-1">
              <label className="block text-xs text-slate-500 dark:text-slate-400 mb-1">
                Nota rápida del equipo
              </label>
              <input
                type="text"
                value={notasDraft}
                onChange={(e) => setNotasDraft(e.target.value)}
                placeholder="Ej: Pedir cotización flete..."
                className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
            <button
              type="button"
              onClick={() => handleSaveNota()}
              disabled={savingMeta}
              className="px-2.5 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium hover:opacity-90 disabled:opacity-50 inline-flex items-center gap-1 cursor-pointer shrink-0"
              title="Guardar en Google Sheet (Gestion_Interna)"
            >
              <Save className="w-3.5 h-3.5" />
              <span>{savingMeta ? '...' : 'Guardar'}</span>
            </button>
          </div>
        </div>
      </div>

      {/* PESTAÑAS INTERNAS DE LA FICHA 360° */}
      <div className="px-4 pt-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => setSubTab('variables')}
          className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition cursor-pointer ${
            subTab === 'variables'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400 bg-[rgba(245,158,11,0.20)] ring-1 ring-[rgba(245,158,11,0.55)] shadow-[0_1px_2px_rgba(2,6,23,0.55)]'
              : 'border-transparent bg-[#22345a] ring-1 ring-[#46628f] text-[#dbe4f0] shadow-[0_1px_2px_rgba(2,6,23,0.55)] hover:bg-[#2f4a76] hover:ring-[#7ea3d8] hover:text-white'
          }`}
        >
          1. Variables &amp; Cronograma
        </button>
        <button
          type="button"
          onClick={() => setSubTab('renglones')}
          className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition cursor-pointer ${
            subTab === 'renglones'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400 bg-[rgba(245,158,11,0.20)] ring-1 ring-[rgba(245,158,11,0.55)] shadow-[0_1px_2px_rgba(2,6,23,0.55)]'
              : 'border-transparent bg-[#22345a] ring-1 ring-[#46628f] text-[#dbe4f0] shadow-[0_1px_2px_rgba(2,6,23,0.55)] hover:bg-[#2f4a76] hover:ring-[#7ea3d8] hover:text-white'
          }`}
        >
          2. Renglones &amp; Cotizador ({tender.items.length}/{tender.cantidadRenglones})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('requisitos')}
          className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition cursor-pointer ${
            subTab === 'requisitos'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400 bg-[rgba(245,158,11,0.20)] ring-1 ring-[rgba(245,158,11,0.55)] shadow-[0_1px_2px_rgba(2,6,23,0.55)]'
              : 'border-transparent bg-[#22345a] ring-1 ring-[#46628f] text-[#dbe4f0] shadow-[0_1px_2px_rgba(2,6,23,0.55)] hover:bg-[#2f4a76] hover:ring-[#7ea3d8] hover:text-white'
          }`}
        >
          3. Garantías &amp; Documentos ({tender.documentos.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab('cotizacion')}
          className={`px-3 py-2 text-xs font-semibold rounded-t-lg border-b-2 transition cursor-pointer inline-flex items-center gap-1.5 ${
            subTab === 'cotizacion'
              ? 'border-blue-600 text-blue-600 dark:text-blue-400 dark:border-blue-400 bg-[rgba(245,158,11,0.20)] ring-1 ring-[rgba(245,158,11,0.55)] shadow-[0_1px_2px_rgba(2,6,23,0.55)]'
              : 'border-transparent bg-[#22345a] ring-1 ring-[#46628f] text-[#dbe4f0] shadow-[0_1px_2px_rgba(2,6,23,0.55)] hover:bg-[#2f4a76] hover:ring-[#7ea3d8] hover:text-white'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>
            4. Cotización por ítem ({itemsConLineas.length}/{tender.items.length})
          </span>
          {lineasSinAsignar.length > 0 ? (
            <span className="px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold tabular-nums">
              {lineasSinAsignar.length}
            </span>
          ) : null}
        </button>
      </div>

      {/* CONTENIDO DE CADA PESTAÑA */}
      <div className="p-4 sm:p-5 space-y-4">
        {subTab === 'variables' ? (
          <div className="space-y-4">
            {/* ALERTAS DE LA IA AGÉNTICA */}
            {tender.alertasRiesgoIA.length > 0 ? (
              <div className="p-3.5 rounded-xl border border-amber-300/80 dark:border-amber-800 bg-amber-50/80 dark:bg-amber-950/30 space-y-1.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="w-4 h-4 shrink-0" />
                  <span>Diagnóstico &amp; Alertas de la IA Agéntica</span>
                </div>
                <ul className="list-disc pl-5 text-xs text-amber-900 dark:text-amber-200 space-y-1">
                  {tender.alertasRiesgoIA.map((alerta, i) => (
                    <li key={i}>{alerta}</li>
                  ))}
                </ul>
              </div>
            ) : null}

            {/* CLASIFICACIÓN IA VS COMPR.AR */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 grid grid-cols-1 sm:grid-cols-3 gap-3 text-xs">
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">
                  Rubro publicado en COMPR.AR
                </span>
                <span className="font-semibold mt-0.5 block">{tender.rubroComprar}</span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 flex items-center gap-1">
                  <Sparkles className="w-3.5 h-3.5 text-blue-500" />
                  Rubro Real clasificado por IA
                </span>
                <span
                  className={`font-bold mt-0.5 block ${
                    tender.esRuidoCatalogacion
                      ? 'text-amber-600 dark:text-amber-400'
                      : 'text-emerald-600 dark:text-emerald-400'
                  }`}
                >
                  {tender.rubroRealIA} ({tender.scoreRelevanciaIA}% match)
                </span>
              </div>
              <div>
                <span className="text-slate-500 dark:text-slate-400 block">
                  Naturaleza de la Contratación
                </span>
                <span className="font-semibold mt-0.5 block">
                  {tender.tipoCompraIA} &middot; {tender.cantidadRenglones} renglones
                </span>
              </div>
            </div>

            {/* CRONOGRAMA DE 4 HITOS COMPR.AR */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                <CalendarClock className="w-3.5 h-3.5" />
                Cronograma Oficial del Procedimiento
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">1. Publicación / Estado</div>
                  <div className="font-semibold mt-0.5">
                    {tender.fechaPublicacion} ({tender.estadoComprar})
                  </div>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">
                    2. Fin Recepción de Consultas
                  </div>
                  <div className="font-semibold mt-0.5">{tender.finRecepcionConsultas}</div>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <div className="text-slate-500 dark:text-slate-400">
                    3. Visita de Obra / Muestras
                  </div>
                  <div className="font-semibold mt-0.5">{tender.visitaObraMuestras}</div>
                </div>
                <div className="p-3 rounded-lg border border-blue-200 dark:border-blue-900 bg-blue-50/50 dark:bg-blue-950/30">
                  <div className="text-blue-700 dark:text-blue-300 font-medium">
                    4. Acto de Apertura de Ofertas
                  </div>
                  <div className="font-bold text-sm mt-0.5 text-blue-900 dark:text-blue-100">
                    {tender.fechaApertura} a las {tender.horaApertura} hs ({tender.urgenciaEtiqueta})
                  </div>
                </div>
              </div>
            </div>

            {/* TODAS LAS VARIABLES COMERCIALES, LEGALES Y DE ENTREGA */}
            <div className="space-y-2">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Variables Comerciales, Encuadre Legal y Logística
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 text-xs">
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400 block">
                    N° de Expediente Electrónico (GDE)
                  </span>
                  <span className="font-mono font-semibold mt-0.5 block break-all">
                    {tender.expediente}
                  </span>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400 block">
                    Alcance, Etapa &amp; Encuadre Legal
                  </span>
                  <span className="font-semibold mt-0.5 block">
                    {tender.alcance} &middot; {tender.etapa}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400 mt-0.5 block">
                    {tender.encuadreLegal}
                  </span>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400 block">
                    Moneda &amp; Presupuesto Oficial (Pliego PDF)
                  </span>
                  <span className="font-bold mt-0.5 block text-slate-900 dark:text-white">
                    {tender.presupuestoOficialPdf}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400 mt-0.5 block">
                    Moneda: {tender.monedaCotizacion}
                  </span>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400 block">
                    Regla de Cotización &amp; Alternativas
                  </span>
                  <span className="font-semibold mt-0.5 block">
                    {tender.reglaCotizacionRenglon}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400 mt-0.5 block">
                    Alternativas: {tender.admiteAlternativas}
                  </span>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400 block">
                    Forma de Pago &amp; Anticipo Financiero
                  </span>
                  <span className="font-semibold mt-0.5 block">{tender.formaPlazoPago}</span>
                  <span className="text-slate-500 dark:text-slate-400 mt-0.5 block">
                    Anticipo: {tender.anticipoFinanciero}
                  </span>
                </div>
                <div className="p-3 rounded-lg border border-slate-200 dark:border-slate-800">
                  <span className="text-slate-500 dark:text-slate-400 block">
                    Mantenimiento de Oferta &amp; Prórroga
                  </span>
                  <span className="font-semibold mt-0.5 block">
                    {tender.plazoMantenimientoOferta}
                  </span>
                  <span className="text-slate-500 dark:text-slate-400 mt-0.5 block">
                    Prórroga: {tender.opcionProrroga}
                  </span>
                </div>
                <div className="sm:col-span-2 p-3 rounded-lg border border-slate-200 dark:border-slate-800 flex items-start gap-2">
                  <MapPin className="w-4 h-4 text-blue-500 shrink-0 mt-0.5" />
                  <div>
                    <span className="text-slate-500 dark:text-slate-400 block">
                      Lugar y Plazo de Entrega / Prestación del Servicio
                    </span>
                    <span className="font-semibold mt-0.5 block">
                      {tender.provinciaLocalidadEntrega} — {tender.domicilioEntrega}
                    </span>
                    <span className="text-slate-500 dark:text-slate-400 mt-0.5 block">
                      Plazo exigido: {tender.plazoEntregaDuracion}
                    </span>
                  </div>
                </div>
              </div>
            </div>
          </div>
        ) : null}

        {subTab === 'renglones' ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950/60 text-xs">
              <div className="flex-1 min-w-[200px]">
                <input
                  type="text"
                  value={itemFilter}
                  onChange={(e) => setItemFilter(e.target.value)}
                  placeholder="Filtrar renglones por nombre, medida, código SIBYS..."
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center gap-3">
                <label className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={todosLosVisiblesMarcados}
                    onChange={marcarTodosLosVisibles}
                    className="accent-blue-600 cursor-pointer"
                  />
                  <span>{todosLosVisiblesMarcados ? 'Desmarcar todos' : 'Marcar todos'}</span>
                </label>
                {marcadosDeEsteProceso.length > 0 ? (
                  <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white font-bold tabular-nums">
                    {marcadosDeEsteProceso.length} marcado{marcadosDeEsteProceso.length === 1 ? '' : 's'}
                  </span>
                ) : null}
                <div className="text-right">
                  <span className="text-slate-500 dark:text-slate-400 block">
                    Total Simulador Oferta
                  </span>
                  <span className="font-mono font-bold text-sm text-emerald-600 dark:text-emerald-400">
                    {formatARS(totalOfertaSimulada)}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={handleExportItemsExcel}
                  disabled={exportandoExcel}
                  title="Descargar en Excel los renglones marcados de esta licitación, con todas las columnas de la planilla"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-[#217346] dark:border-[#217346] bg-[#217346] dark:bg-[#217346] hover:bg-[#185c37] dark:hover:bg-[#185c37] font-medium text-white cursor-pointer disabled:opacity-60"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    {exportandoExcel
                      ? 'Generando...'
                      : marcadosDeEsteProceso.length > 0
                        ? `Descargar Excel (${marcadosDeEsteProceso.length})`
                        : 'Descargar Excel'}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={borrarTodaLaCarga}
                  disabled={borrando}
                  title="Borra toda la carga de este proceso: costos, márgenes, renglones de costo y ofertas. El proceso no se toca."
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{borrando ? 'Borrando...' : 'Borrar todo'}</span>
                </button>
              </div>
            </div>

            {exportError ? (
              <div className="px-3 py-2 rounded-lg border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 text-rose-700 dark:text-rose-300">
                {exportError}
              </div>
            ) : null}

            {exportListo ? (
              <div className="px-3 py-2 rounded-lg border border-emerald-200 dark:border-emerald-900 bg-emerald-50 dark:bg-emerald-950/40 text-emerald-700 dark:text-emerald-300">
                Excel descargado con {marcadosDeEsteProceso.length}{' '}
                {marcadosDeEsteProceso.length === 1 ? 'renglón' : 'renglones'} de esta
                licitación.
              </div>
            ) : null}

            {filteredItems.length === 0 ? (
              <div className="p-6 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-800 text-xs text-slate-500 space-y-1">
                <p className="font-semibold text-slate-700 dark:text-slate-300">
                  {tender.items.length === 0
                    ? `Este proceso reporta ${tender.cantidadRenglones} renglones en COMPR.AR.`
                    : 'No hay renglones que coincidan con el filtro.'}
                </p>
                {tender.items.length === 0 ? (
                  <p>
                    Al conectar tu <code>GOOGLE_SHEETS_ID</code> en Vercel, se cargarán
                    automáticamente los {tender.cantidadRenglones} renglones completos desde la
                    pestaña <strong>Items</strong>.
                  </p>
                ) : null}
              </div>
            ) : (
              <div className="space-y-2.5 max-h-[620px] overflow-y-auto pr-1">
                {filteredItems.map((it) => (
                  <ItemQuoteCard
                    key={it.idUnicoItem}
                    item={it}
                    marcado={itemsMarcados.has(it.idUnicoItem)}
                    onToggleMarcado={(marcado) => onToggleItem(it.idUnicoItem, marcado)}
                    onSaveQuote={(patch) =>
                      onUpdateItemQuote(tender.nroProceso, it.idUnicoItem, patch)
                    }
                  />
                ))}
              </div>
            )}
          </div>
        ) : null}

        {subTab === 'requisitos' ? (
          <div className="space-y-3 text-xs">
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="font-bold flex items-center gap-1.5 text-slate-900 dark:text-white">
                <ShieldCheck className="w-4 h-4 text-blue-600" />
                <span>Régimen de Garantías Exigidas</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800">
                  <span className="text-slate-500 block">Mantenimiento de Oferta</span>
                  <span className="font-semibold mt-0.5 block">
                    {tender.garantiaMantenimientoOferta}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200/70 dark:border-slate-800">
                  <span className="text-slate-500 block">Cumplimiento de Contrato</span>
                  <span className="font-semibold mt-0.5 block">
                    {tender.garantiaCumplimientoContrato}
                  </span>
                </div>
              </div>
              <p className="text-slate-600 dark:text-slate-400">
                <strong>Formas admitidas:</strong> {tender.formasGarantiaAdmitidas}
              </p>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="font-bold flex items-center gap-1.5">
                  <UserCheck className="w-4 h-4 text-emerald-600" />
                  <span>Requisitos Administrativos &amp; Económicos</span>
                </div>
                <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                  {tender.requisitosAdministrativos.map((req, idx) => (
                    <li key={idx}>{req}</li>
                  ))}
                  {tender.requisitosEconomicos.map((req, idx) => (
                    <li key={`ec-${idx}`}>{req}</li>
                  ))}
                </ul>
              </div>

              <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-1.5">
                <div className="font-bold flex items-center gap-1.5">
                  <CheckCircle2 className="w-4 h-4 text-indigo-600" />
                  <span>Requisitos Técnicos del Pliego</span>
                </div>
                <ul className="list-disc pl-4 space-y-1 text-slate-600 dark:text-slate-400">
                  {tender.requisitosTecnicos.map((req, idx) => (
                    <li key={idx}>{req}</li>
                  ))}
                </ul>
              </div>
            </div>

            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="font-bold flex items-center gap-1.5">
                <FileText className="w-4 h-4 text-slate-600" />
                <span>Pliegos, Anexos y Circulares ({tender.documentos.length})</span>
              </div>
              <div className="divide-y divide-slate-200 dark:divide-slate-800">
                {tender.documentos.map((doc) => (
                  <div
                    key={doc.idDoc}
                    className="py-2 first:pt-0 last:pb-0 flex items-start justify-between gap-3"
                  >
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 font-mono font-semibold">
                          {doc.tipoDoc}
                        </span>
                        <span className="font-semibold">{doc.titulo}</span>
                      </div>
                      <p className="text-slate-500 dark:text-slate-400 mt-0.5">{doc.resumenIA}</p>
                    </div>
                    {doc.urlDescarga ? (
                      <a
                        href={doc.urlDescarga}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-blue-600 dark:text-blue-400 font-medium hover:underline shrink-0 inline-flex items-center gap-1"
                      >
                        <span>Ver</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : null}
                  </div>
                ))}
              </div>
            </div>
          </div>
        ) : null}

        {subTab === 'cotizacion' ? (
          <div className="space-y-3 text-xs">
            {/* MARGEN GENERAL DE TODO EL PROCESO */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                  <Percent className="w-4 h-4 text-indigo-600" />
                  <span>Margen general del proceso</span>
                </span>
                <input
                  type="text"
                  inputMode="decimal"
                  value={margenGeneral}
                  onChange={(e) => setMargenGeneral(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') void aplicarMargenGeneral();
                  }}
                  placeholder="Ej: 25"
                  aria-label="Margen general del proceso"
                  className="w-20 px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                />
                <span className="text-slate-500 dark:text-slate-400">%</span>
                <button
                  type="button"
                  onClick={aplicarMargenGeneral}
                  disabled={aplicandoMargenGeneral}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold cursor-pointer disabled:opacity-60"
                >
                  <Percent className="w-3.5 h-3.5" />
                  <span>
                    {aplicandoMargenGeneral ? 'Aplicando...' : 'Aplicar a todos los renglones'}
                  </span>
                </button>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                Aplica el mismo margen a los renglones que todavía no tienen margen. Los que ya
                ajustaste a mano quedan como están.
              </p>
              {margenGeneralMsg ? (
                <p className="text-emerald-700 dark:text-emerald-400">{margenGeneralMsg}</p>
              ) : null}
            </div>

            {/* BORRAR TODA LA CARGA DEL PROCESO */}
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={borrarTodaLaCarga}
                disabled={borrando}
                title="Borra toda la carga de este proceso: renglones de costo, costos importados, ofertas y márgenes. El proceso no se toca."
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-rose-300 dark:border-rose-800 text-rose-700 dark:text-rose-300 font-semibold hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{borrando ? 'Borrando...' : 'Borrar todo'}</span>
              </button>
              <span className="text-slate-500 dark:text-slate-400">
                Limpia la carga de este proceso (margen incluido, que es el mismo en las dos
                pestañas). El proceso queda abierto y vacío.
              </span>
            </div>
            {borradoMsg ? (
              <p className="text-emerald-700 dark:text-emerald-400">{borradoMsg}</p>
            ) : null}
            {/* AVISO ROJO: RENGLONES QUE NO ESTÁN EN NINGÚN ÍTEM */}
            {lineasSinAsignar.length > 0 ? (
              <div className="p-3.5 rounded-xl border border-rose-300 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/40 space-y-2">
                <div className="flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600 dark:text-rose-400 shrink-0 mt-0.5" />
                  <div className="space-y-0.5">
                    <p className="font-bold text-rose-800 dark:text-rose-200">
                      {lineasSinAsignar.length}{' '}
                      {lineasSinAsignar.length === 1
                        ? 'renglón sin asignar'
                        : 'renglones sin asignar'}{' '}
                      &middot; {formatARS(totalSinAsignar)}
                    </p>
                    <p className="text-rose-700 dark:text-rose-300">
                      Lo que queda afuera de todo ítem no se cobra: lo pagás vos.
                    </p>
                  </div>
                </div>
                <div className="space-y-1.5">
                  {lineasSinAsignar.map((l) => (
                    <div
                      key={l.idLinea}
                      className="flex flex-wrap items-center gap-2 bg-white/80 dark:bg-slate-950/60 rounded-lg px-2 py-1.5 border border-rose-200/80 dark:border-rose-900/60"
                    >
                      <span className="font-semibold text-rose-900 dark:text-rose-100 flex-1 min-w-[140px]">
                        {l.descripcion || '(sin descripción)'}
                      </span>
                      <span className="font-mono text-rose-700 dark:text-rose-300">
                        {formatARS((Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0))}
                      </span>
                      <select
                        value={l.idUnicoItem}
                        onChange={(e) => asignarLinea(l.idLinea, e.target.value)}
                        className="px-2 py-1 rounded border border-rose-300 dark:border-rose-800 bg-white dark:bg-slate-950 font-semibold text-rose-800 dark:text-rose-200 max-w-[240px]"
                      >
                        <option value="">Asignar a un ítem…</option>
                        {tender.items.map((it) => (
                          <option key={it.idUnicoItem} value={it.idUnicoItem}>
                            Ítem #{it.nroItem} &middot; {it.descripcion.slice(0, 40)}
                          </option>
                        ))}
                      </select>
                    </div>
                  ))}
                </div>
              </div>
            ) : (
              <div className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900 bg-emerald-50/70 dark:bg-emerald-950/30 text-emerald-800 dark:text-emerald-300 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  {lineas.length === 0
                    ? 'Todavía no cargaste renglones propios. Empezá por "Agregar renglón".'
                    : 'Todos los renglones están adentro de un ítem del pliego.'}
                </span>
              </div>
            )}

            {/* MIS RENGLONES DE COSTO */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                  <FileSpreadsheet className="w-4 h-4 text-blue-600" />
                  <span>Mis renglones de costo</span>
                  <span className="font-normal text-slate-500 dark:text-slate-400">
                    ({lineas.length}) {guardandoLineas ? '· guardando…' : ''}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => agregarLinea('')}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-semibold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Agregar renglón</span>
                </button>
              </div>

              <p className="text-slate-500 dark:text-slate-400">
                Los importes van con coma decimal (ej: <span className="font-mono">62.016,67</span>).
                Las cantidades también aceptan coma (ej: <span className="font-mono">0,5</span>).
              </p>

              {lineas.length === 0 ? (
                <p className="text-slate-500 dark:text-slate-400 py-1">
                  Cargá tus horas y materiales como los tenés en tu sistema. Después los repartís
                  entre los ítems del pliego.
                </p>
              ) : (
                <div className="space-y-1.5">
                  <div className="hidden sm:grid grid-cols-12 gap-1.5 px-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    <span className="col-span-4">Descripción</span>
                    <span className="col-span-2">Tipo</span>
                    <span className="col-span-1 text-right">Cant.</span>
                    <span className="col-span-1">Unidad</span>
                    <span className="col-span-1 text-right">Unitario</span>
                    <span className="col-span-2 text-right">Subtotal</span>
                    <span className="col-span-1" />
                  </div>
                  {lineas.map((l) => (
                    <LineaCostoRow
                      key={l.idLinea}
                      linea={l}
                      items={tender.items}
                      etiquetaOferta={
                        l.idOferta
                          ? etiquetaPorOferta.get(l.idOferta) || 'Alternativa'
                          : 'Básica'
                      }
                      onCambiar={cambiarLinea}
                      onEditar={editarLinea}
                      onBorrar={borrarLinea}
                    />
                  ))}
                </div>
              )}

              {lineasMsg ? (
                <p className="text-rose-700 dark:text-rose-300">{lineasMsg}</p>
              ) : null}
            </div>

            {/* ÍTEMS DEL PLIEGO CON SUS RENGLONES ADENTRO */}
            <div className="space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-bold text-slate-900 dark:text-white flex items-center gap-1.5">
                  <Layers className="w-4 h-4 text-indigo-600" />
                  <span>Ítems del pliego ({tender.items.length})</span>
                </h3>
                <span className="text-slate-500 dark:text-slate-400">
                  {itemsConLineas.length} de {tender.items.length} con renglones asignados
                </span>
              </div>

              {tender.items.length === 0 ? (
                <div className="p-6 text-center rounded-xl border border-dashed border-slate-300 dark:border-slate-800 text-slate-500">
                  Este proceso no tiene ítems cargados en la pestaña <strong>Items</strong>.
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[620px] overflow-y-auto pr-1">
                  {tender.items.map((it) => (
                    <ItemEstructuraCard
                      key={it.idUnicoItem}
                      item={it}
                      lineas={lineas.filter((l) => l.idUnicoItem === it.idUnicoItem)}
                      ofertas={ofertas.filter((o) => o.idUnicoItem === it.idUnicoItem)}
                      ofertaActiva={ofertaActiva[it.idUnicoItem] ?? ''}
                      onCambiarOfertaActiva={(idOferta) =>
                        setOfertaActiva((prev) => ({ ...prev, [it.idUnicoItem]: idOferta }))
                      }
                      onAgregarOferta={() => agregarOferta(it)}
                      onBorrarOferta={(idOferta) => borrarOferta(it, idOferta)}
                      onMargenOferta={cambiarMargenOferta}
                      onMarcaOferta={cambiarMarcaOferta}
                      onCambiar={cambiarLinea}
                      onEditar={editarLinea}
                      onBorrar={borrarLinea}
                      onAgregar={(idOferta) => agregarLinea(it.idUnicoItem, idOferta)}
                      onMargen={(margenPct) =>
                        onUpdateItemQuote(tender.nroProceso, it.idUnicoItem, {
                          costoUnitarioPropio: it.costoUnitarioPropio,
                          margenPct,
                          marcaProveedorOferta: it.marcaProveedorOferta,
                        })
                      }
                      onMarca={(marca) =>
                        onUpdateItemQuote(tender.nroProceso, it.idUnicoItem, {
                          costoUnitarioPropio: it.costoUnitarioPropio,
                          margenPct: it.margenPct,
                          marcaProveedorOferta: marca,
                        })
                      }
                      marcadoProveedor={marcadosProveedor.has(it.idUnicoItem)}
                      onToggleMarcadoProveedor={(marcado) =>
                        alternarMarcadoProveedor(it.idUnicoItem, marcado)
                      }
                    />
                  ))}
                </div>
              )}
            </div>

            {/* TOTALES Y PDF */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 space-y-2">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Costo de los ítems</span>
                  <span className="font-mono font-bold">
                    {formatARS(
                      itemsConLineas.reduce(
                        (acc, it) =>
                          acc +
                          lineas
                            .filter((l) => l.idUnicoItem === it.idUnicoItem)
                            .reduce(
                              (a, l) => a + (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0),
                              0
                            ),
                        0
                      )
                    )}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Sin asignar (no se cobra)</span>
                  <span
                    className={`font-mono font-bold ${
                      totalSinAsignar > 0 ? 'text-rose-600 dark:text-rose-400' : ''
                    }`}
                  >
                    {formatARS(totalSinAsignar)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 dark:text-slate-400 block">Ítems cotizados</span>
                  <span className="font-mono font-bold">
                    {itemsConLineas.length} / {tender.items.length}
                  </span>
                </div>
                <div className="flex items-end justify-end">
                  <button
                    type="button"
                    onClick={generarPdf}
                    title="Una hoja por ítem, con horas y materiales. Sin margen."
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 font-semibold hover:opacity-90 cursor-pointer"
                  >
                    <FileDown className="w-3.5 h-3.5" />
                    <span>PDF por ítem</span>
                  </button>
                </div>
              </div>
              {pdfError ? (
                <p className="text-rose-700 dark:text-rose-300">{pdfError}</p>
              ) : null}
              {pdfListo ? (
                <p className="text-emerald-700 dark:text-emerald-400">
                  PDF generado: una hoja por ítem, con horas y materiales.
                </p>
              ) : null}
            </div>

            {/* CIRCUITO CON EL PROVEEDOR */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                <FileSpreadsheet className="w-4 h-4 text-amber-600" />
                <span>Circuito con el proveedor</span>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                Bajá la lista y mandásela al proveedor: lleva código, detalle y cantidad, sin
                ningún precio. Cuando vuelve con el costo, importala acá. El valor que vuelve se
                carga como costo del renglón, no como precio de venta.
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <label className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={todosMarcadosProveedor}
                    onChange={(e) => marcarTodosProveedor(e.target.checked)}
                    className="accent-amber-600 cursor-pointer"
                  />
                  <span>{todosMarcadosProveedor ? 'Desmarcar todos' : 'Marcar todos'}</span>
                </label>
                {marcadosProveedor.size > 0 ? (
                  <span className="px-2 py-0.5 rounded-full bg-amber-600 text-white font-bold tabular-nums">
                    {marcadosProveedor.size} marcado{marcadosProveedor.size === 1 ? '' : 's'}
                  </span>
                ) : null}
                <button
                  type="button"
                  onClick={descargarListaProveedor}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>
                    Lista para proveedor (Excel)
                    {marcadosProveedor.size > 0 ? ` · ${marcadosProveedor.size}` : ' · todos'}
                  </span>
                </button>

                <label
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white font-semibold cursor-pointer ${
                    importandoPrecios ? 'opacity-60 pointer-events-none' : ''
                  }`}
                >
                  <Upload className="w-3.5 h-3.5" />
                  <span>{importandoPrecios ? 'Leyendo archivo...' : 'Importar precios del proveedor'}</span>
                  <input
                    type="file"
                    accept=".xlsx,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.currentTarget.value = '';
                      if (file) void importarPreciosProveedor(file);
                    }}
                  />
                </label>
              </div>
              {importMsg ? (
                <p className="text-slate-700 dark:text-slate-300">{importMsg}</p>
              ) : null}

              {revisionImport && revisionImport.length > 0 ? (
                <div className="mt-2 rounded-lg border border-slate-200 dark:border-slate-800 overflow-hidden">
                  {(() => {
                    const cuenta = {
                      'con-precio': revisionImport.filter((f) => f.estado === 'con-precio').length,
                      'sin-precio': revisionImport.filter((f) => f.estado === 'sin-precio').length,
                      ajeno: revisionImport.filter((f) => f.estado === 'ajeno').length,
                      ambiguo: revisionImport.filter((f) => f.estado === 'ambiguo').length,
                    };
                    const orden: Record<string, number> = {
                      ajeno: 0,
                      ambiguo: 1,
                      'sin-precio': 2,
                      'con-precio': 3,
                    };
                    const visibles = revisionImport
                      .filter((f) => filtroRevision === 'todos' || f.estado === filtroRevision)
                      .sort((a, b) => orden[a.estado] - orden[b.estado]);
                    const chip = (
                      clave: 'todos' | 'con-precio' | 'sin-precio' | 'ajeno' | 'ambiguo',
                      texto: string
                    ) => (
                      <button
                        type="button"
                        onClick={() => setFiltroRevision(clave)}
                        className={`px-2 py-0.5 rounded-full border text-[11px] font-semibold cursor-pointer ${
                          filtroRevision === clave
                            ? 'bg-slate-900 text-white border-slate-900 dark:bg-slate-100 dark:text-slate-900 dark:border-slate-100'
                            : 'border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300'
                        }`}
                      >
                        {texto}
                      </button>
                    );
                    return (
                      <>
                        <div className="flex flex-wrap items-center gap-1.5 px-2.5 py-2 bg-slate-100 dark:bg-slate-900 border-b border-slate-200 dark:border-slate-800">
                          <span className="font-bold text-slate-900 dark:text-white mr-1">
                            Lo que entró del archivo ({revisionImport.length})
                          </span>
                          {chip('todos', `Todos (${revisionImport.length})`)}
                          {chip('con-precio', `Con precio (${cuenta['con-precio']})`)}
                          {chip('sin-precio', `Sin precio (${cuenta['sin-precio']})`)}
                          {chip('ajeno', `Código ajeno (${cuenta.ajeno})`)}
                          {chip('ambiguo', `SIBYS repetido (${cuenta.ambiguo})`)}
                          <button
                            type="button"
                            onClick={() => setRevisionImport(null)}
                            className="ml-auto px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 font-semibold cursor-pointer"
                          >
                            Cerrar
                          </button>
                        </div>
                        <div className="max-h-[300px] overflow-auto">
                          <table className="w-full text-[11px] border-collapse table-fixed">
                            <colgroup>
                              <col className="w-[132px]" />
                              <col />
                              <col className="w-[62px]" />
                              <col className="w-[92px]" />
                              <col className="w-[112px]" />
                            </colgroup>
                            <thead className="sticky top-0 bg-slate-50 dark:bg-slate-950">
                              <tr>
                                <th className="px-2 py-1.5 text-left font-bold border-b border-slate-200 dark:border-slate-800">Código</th>
                                <th className="px-2 py-1.5 text-left font-bold border-b border-slate-200 dark:border-slate-800">Detalle</th>
                                <th className="px-2 py-1.5 text-right font-bold border-b border-slate-200 dark:border-slate-800">Cantidad</th>
                                <th className="px-2 py-1.5 text-right font-bold border-b border-slate-200 dark:border-slate-800">Costo unit.</th>
                                <th className="px-2 py-1.5 text-left font-bold border-b border-slate-200 dark:border-slate-800">Estado</th>
                              </tr>
                            </thead>
                            <tbody>
                              {visibles.map((f, i) => (
                                <tr
                                  key={`${f.codigo}-${i}`}
                                  className={
                                    f.estado === 'con-precio'
                                      ? ''
                                      : f.estado === 'sin-precio' || f.estado === 'ambiguo'
                                        ? 'bg-amber-50/60 dark:bg-amber-950/20'
                                        : 'bg-rose-50/60 dark:bg-rose-950/30'
                                  }
                                >
                                  <td className="px-2 py-1 font-mono truncate border-b border-slate-100 dark:border-slate-800/60" title={f.codigo}>{f.codigo}</td>
                                  <td className="px-2 py-1 border-b border-slate-100 dark:border-slate-800/60 truncate" title={f.detalle}>{f.detalle}</td>
                                  <td className="px-2 py-1 text-right font-mono whitespace-nowrap border-b border-slate-100 dark:border-slate-800/60">{f.cantidad}</td>
                                  <td className="px-2 py-1 text-right font-mono whitespace-nowrap border-b border-slate-100 dark:border-slate-800/60">
                                    {f.costoUnitario === null ? '—' : formatARS(f.costoUnitario)}
                                  </td>
                                  <td className="px-2 py-1 border-b border-slate-100 dark:border-slate-800/60">
                                    <span
                                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                        f.estado === 'con-precio'
                                          ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                                          : f.estado === 'sin-precio'
                                            ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                                            : f.estado === 'ambiguo'
                                              ? 'bg-amber-200 text-amber-900 dark:bg-amber-900 dark:text-amber-200'
                                              : 'bg-rose-100 text-rose-800 dark:bg-rose-950 dark:text-rose-300'
                                      }`}
                                    >
                                      {f.estado === 'con-precio'
                                        ? 'Con precio'
                                        : f.estado === 'sin-precio'
                                          ? 'Sin precio'
                                          : f.estado === 'ambiguo'
                                            ? 'SIBYS repetido'
                                            : 'Código ajeno'}
                                    </span>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </>
                    );
                  })()}
                </div>
              ) : null}
            </div>

            {/* GRILLA DE PRECIOS EN EL ORDEN DEL PORTAL */}
            <div className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-1.5 font-bold text-slate-900 dark:text-white">
                  <FileSpreadsheet className="w-4 h-4 text-[#217346]" />
                  <span>Grilla de precios para el portal</span>
                  <span className="font-normal text-slate-500 dark:text-slate-400">
                    ({grilla.rows.length} renglones)
                  </span>
                </div>
                <button
                  type="button"
                  onClick={descargarGrilla}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#217346] hover:bg-[#185c37] text-white font-semibold cursor-pointer"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Descargar grilla (Excel)</span>
                </button>
              </div>
              <p className="text-slate-500 dark:text-slate-400">
                Mismo orden que la grilla de COMPR.AR: renglón por renglón. Primero el precio
                básico, después cada alternativa con su marca.
              </p>
              <div className="max-h-[340px] overflow-auto rounded-lg border border-slate-200 dark:border-slate-800">
                <table className="w-full text-[11px] border-collapse">
                  <thead className="sticky top-0 bg-slate-100 dark:bg-slate-900">
                    <tr>
                      {grilla.headers.map((h) => (
                        <th
                          key={h}
                          className="px-2 py-1.5 text-left font-bold text-slate-700 dark:text-slate-200 whitespace-nowrap border-b border-slate-200 dark:border-slate-800"
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {grilla.rows.map((fila) => (
                      <tr
                        key={fila[0]}
                        className="odd:bg-white even:bg-slate-50/60 dark:odd:bg-slate-950/40 dark:even:bg-slate-900/40"
                      >
                        {fila.map((celda, idx) => (
                          <td
                            key={`${fila[0]}-${idx}`}
                            className={`px-2 py-1 border-b border-slate-100 dark:border-slate-800/60 ${
                              idx === 1
                                ? 'max-w-[280px] truncate'
                                : idx === 0
                                  ? 'font-mono font-bold'
                                  : 'font-mono text-right whitespace-nowrap'
                            }`}
                            title={idx === 1 ? celda : undefined}
                          >
                            {celda}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function ItemQuoteCard({
  item,
  marcado,
  onToggleMarcado,
  onSaveQuote,
}: {
  item: TenderItem;
  marcado: boolean;
  onToggleMarcado: (marcado: boolean) => void;
  onSaveQuote: (patch: { costoUnitarioPropio: number; margenPct: number }) => Promise<void>;
}) {
  const [costo, setCosto] = useState(String(item.costoUnitarioPropio));
  const [margen, setMargen] = useState(String(item.margenPct));
  const [saving, setSaving] = useState(false);

  const costoNum = Number(costo) || 0;
  const margenNum = Number(margen) || 0;
  const unitPrice = costoNum * (1 + margenNum / 100);
  const subtotal = unitPrice * item.cantidad;

  async function commitQuote() {
    setSaving(true);
    try {
      await onSaveQuote({ costoUnitarioPropio: costoNum, margenPct: margenNum });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div
      className={`p-3.5 rounded-xl border bg-slate-50/40 dark:bg-slate-950/40 space-y-2 text-xs ${
        marcado
          ? 'border-blue-400 dark:border-blue-700'
          : 'border-slate-200 dark:border-slate-800'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <input
            type="checkbox"
            checked={marcado}
            onChange={(e) => onToggleMarcado(e.target.checked)}
            title="Marcar este renglón para bajar al Excel"
            aria-label={`Marcar el renglón ${item.nroItem} para el Excel`}
            className="mt-0.5 accent-blue-600 cursor-pointer shrink-0"
          />
          <div className="space-y-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-2 py-0.5 rounded bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900 font-mono font-bold">
              Renglón #{item.nroItem}
            </span>
            <span className="font-bold text-slate-900 dark:text-white">
              {item.familiaProducto}
            </span>
            <span
              className={`px-1.5 py-0.5 rounded text-xs font-medium ${
                item.unidadMedida === 'SERVICIO' || item.objetoGasto.startsWith('3.')
                  ? 'bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-300'
                  : 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
              }`}
            >
              {item.incisoTipo}
            </span>
            {item.esClonSIBYS ? (
              <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 font-medium">
                Código SIBYS repetido (ver color/destino)
              </span>
            ) : null}
          </div>
          </div>
        </div>

        <div className="text-right font-mono">
          <span className="text-sm font-bold text-slate-900 dark:text-white">
            {item.cantidad.toLocaleString('es-AR')}
          </span>{' '}
          <span className="text-slate-500">{item.unidadMedida}</span>
        </div>
      </div>

      {/* CHIPS DE ATRIBUTOS SIBYS PARSEADOS */}
      <div className="flex flex-wrap gap-1.5">
        <span className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 font-mono text-slate-600 dark:text-slate-300">
          SIBYS: {item.codigoSibys}
        </span>
        <span className="px-2 py-0.5 rounded border border-slate-300 dark:border-slate-700 font-mono text-slate-600 dark:text-slate-300">
          Gasto: {item.objetoGasto}
        </span>
        {item.atributos.map((attr) => (
          <span
            key={attr.key}
            className="px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
          >
            <strong className="text-slate-700 dark:text-slate-300">{attr.key}:</strong>{' '}
            <span className="text-slate-600 dark:text-slate-400">{attr.value}</span>
          </span>
        ))}
      </div>

      {item.observacionPliegoPdf ? (
        <div className="text-blue-700 dark:text-blue-300 bg-blue-50/70 dark:bg-blue-950/30 px-2.5 py-1.5 rounded-lg border border-blue-200/70 dark:border-blue-900/60 flex items-center gap-1.5">
          <FileSpreadsheet className="w-3.5 h-3.5 shrink-0" />
          <span>
            <strong>Especificación Pliego PDF:</strong> {item.observacionPliegoPdf}
          </span>
        </div>
      ) : null}

      {/* SIMULADOR DE COTIZACIÓN DEL RENGLÓN */}
      <div className="pt-2 border-t border-slate-200 dark:border-slate-800 grid grid-cols-2 sm:grid-cols-4 gap-2 items-end">
        <label className="block">
          <span className="text-slate-500 block mb-0.5">Costo Unit. ($)</span>
          <input
            type="number"
            value={costo}
            onChange={(e) => setCosto(e.target.value)}
            onBlur={commitQuote}
            className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
          />
        </label>
        <label className="block">
          <span className="text-slate-500 block mb-0.5">Margen (%)</span>
          <input
            type="number"
            value={margen}
            onChange={(e) => setMargen(e.target.value)}
            onBlur={commitQuote}
            className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
          />
        </label>
        <div>
          <span className="text-slate-500 block mb-0.5">Unitario a Ofertar</span>
          <span className="font-mono font-semibold block py-1">{formatARS(unitPrice)}</span>
        </div>
        <div className="text-right">
          <span className="text-slate-500 block mb-0.5">
            Subtotal {saving ? '(guardando...)' : ''}
          </span>
          <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400 block py-1">
            {formatARS(subtotal)}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Un renglón propio de costo, editable en la lista general. */
function LineaCostoRow({
  linea,
  items,
  etiquetaOferta,
  onCambiar,
  onEditar,
  onBorrar,
}: {
  linea: CostLine;
  items: TenderItem[];
  etiquetaOferta: string;
  onCambiar: (idLinea: string, patch: Partial<CostLine>) => void;
  onEditar: (idLinea: string, patch: Partial<CostLine>) => void;
  onBorrar: (idLinea: string) => void;
}) {
  const [descripcion, setDescripcion] = useState(linea.descripcion);
  const [cantidad, setCantidad] = useState(String(linea.cantidad ?? ''));
  const [unidad, setUnidad] = useState(linea.unidad);
  const [costo, setCosto] = useState(String(linea.costoUnitario ?? ''));

  const subtotal = (Number(cantidad) || 0) * (Number(costo) || 0);

  return (
    <div className="grid grid-cols-12 gap-1.5 items-center bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-1.5 py-1">
      <div className="col-span-12 sm:col-span-4 flex items-center gap-1">
        <span
          className={`shrink-0 px-1 py-0.5 rounded text-[10px] font-bold ${
            linea.idOferta
              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/70 dark:text-amber-300'
              : 'bg-slate-200 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
          }`}
          title={linea.idOferta ? 'Oferta alternativa de este renglón' : 'Oferta básica'}
        >
          {linea.idOferta ? etiquetaOferta : 'B'}
        </span>
        <input
          type="text"
          value={descripcion}
          onChange={(e) => {
            setDescripcion(e.target.value);
            onCambiar(linea.idLinea, { descripcion: e.target.value });
          }}
          onBlur={() => {
            if (descripcion !== linea.descripcion) onEditar(linea.idLinea, { descripcion });
          }}
          placeholder="Ej: Montaje de bandeja, 2 personas"
          className="w-full px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
        />
      </div>
      <div className="col-span-6 sm:col-span-2">
        <select
          value={linea.tipo}
          onChange={(e) => onEditar(linea.idLinea, { tipo: e.target.value as TipoLineaCosto })}
          className="w-full px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
        >
          <option value="Mano de obra">Mano de obra</option>
          <option value="Material">Material</option>
          <option value="Otro">Otro</option>
        </select>
      </div>
      <div className="col-span-3 sm:col-span-1">
        <input
          type="number"
          value={cantidad}
          placeholder="0"
          onChange={(e) => {
            setCantidad(e.target.value);
            onCambiar(linea.idLinea, { cantidad: Number(e.target.value) || 0 });
          }}
          onBlur={() => onEditar(linea.idLinea, { cantidad: Number(cantidad) || 0 })}
          className="w-full px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-right"
        />
      </div>
      <div className="col-span-3 sm:col-span-1">
        <input
          type="text"
          value={unidad}
          onChange={(e) => {
            setUnidad(e.target.value);
            onCambiar(linea.idLinea, { unidad: e.target.value });
          }}
          onBlur={() => onEditar(linea.idLinea, { unidad })}
          className="w-full px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
        />
      </div>
      <div className="col-span-4 sm:col-span-1">
        <input
          type="number"
          value={costo}
          placeholder="0,00"
          onChange={(e) => {
            setCosto(e.target.value);
            onCambiar(linea.idLinea, { costoUnitario: Number(e.target.value) || 0 });
          }}
          onBlur={() => onEditar(linea.idLinea, { costoUnitario: Number(costo) || 0 })}
          className="w-full px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-right"
        />
      </div>
      <div className="col-span-6 sm:col-span-2 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400">
        {formatARS(subtotal)}
      </div>
      <div className="col-span-2 sm:col-span-1 flex justify-end">
        <button
          type="button"
          onClick={() => onBorrar(linea.idLinea)}
          title="Borrar este renglón"
          className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
        >
          <Trash2 className="w-3.5 h-3.5" />
        </button>
      </div>
      {items.length === 0 ? null : null}
    </div>
  );
}

/** Un ítem del pliego como estructura: adentro van los renglones propios, por oferta. */
function ItemEstructuraCard({
  item,
  lineas,
  ofertas,
  ofertaActiva,
  onCambiarOfertaActiva,
  onAgregarOferta,
  onBorrarOferta,
  onMargenOferta,
  onMarcaOferta,
  onCambiar,
  onEditar,
  onBorrar,
  onAgregar,
  onMargen,
  onMarca,
  marcadoProveedor,
  onToggleMarcadoProveedor,
}: {
  item: TenderItem;
  lineas: CostLine[];
  ofertas: OfertaAlternativa[];
  ofertaActiva: string;
  onCambiarOfertaActiva: (idOferta: string) => void;
  onAgregarOferta: () => void;
  onBorrarOferta: (idOferta: string) => void;
  onMargenOferta: (idOferta: string, margenPct: number) => void;
  onMarcaOferta: (idOferta: string, marca: string) => void;
  onCambiar: (idLinea: string, patch: Partial<CostLine>) => void;
  onEditar: (idLinea: string, patch: Partial<CostLine>) => void;
  onBorrar: (idLinea: string) => void;
  onAgregar: (idOferta: string) => void;
  onMargen: (margenPct: number) => Promise<void>;
  onMarca: (marca: string) => Promise<void>;
  marcadoProveedor: boolean;
  onToggleMarcadoProveedor: (marcado: boolean) => void;
}) {
  const ofertaSel = ofertas.some((o) => o.idOferta === ofertaActiva) ? ofertaActiva : '';
  const ofertaObj = ofertas.find((o) => o.idOferta === ofertaSel);
  const esAlternativa = ofertaSel !== '';
  const margenItem = esAlternativa ? ofertaObj?.margenPct ?? 0 : item.margenPct;

  const [margen, setMargen] = useState(String(margenItem));
  const [prevMargen, setPrevMargen] = useState(`${ofertaSel}:${margenItem}`);
  const claveMargen = `${ofertaSel}:${margenItem}`;
  if (prevMargen !== claveMargen) {
    setPrevMargen(claveMargen);
    setMargen(String(margenItem));
  }
  const [guardandoMargen, setGuardandoMargen] = useState(false);

  const marcaItem = esAlternativa ? ofertaObj?.marca ?? '' : item.marcaProveedorOferta ?? '';
  const [marca, setMarca] = useState(marcaItem);
  const [prevMarca, setPrevMarca] = useState(`${ofertaSel}:${marcaItem}`);
  const claveMarca = `${ofertaSel}:${marcaItem}`;
  if (prevMarca !== claveMarca) {
    setPrevMarca(claveMarca);
    setMarca(marcaItem);
  }

  async function commitMarca() {
    const limpia = marca.trim();
    if (limpia === (marcaItem || '')) return;
    if (esAlternativa) onMarcaOferta(ofertaSel, limpia);
    else await onMarca(limpia);
  }

  const cantidadItem = item.cantidad > 0 ? item.cantidad : 1;
  const lineasOferta = lineas.filter((l) => (l.idOferta || '') === ofertaSel);

  function totalesDe(ls: CostLine[]) {
    const manoObra = ls
      .filter((l) => l.tipo === 'Mano de obra')
      .reduce((acc, l) => acc + (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0), 0);
    const materiales = ls
      .filter((l) => l.tipo === 'Material')
      .reduce((acc, l) => acc + (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0), 0);
    const otros = ls
      .filter((l) => l.tipo === 'Otro')
      .reduce((acc, l) => acc + (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0), 0);
    const horas = ls
      .filter((l) => l.tipo === 'Mano de obra' && /^(hs?|h|horas?)$/i.test(l.unidad))
      .reduce((acc, l) => acc + (Number(l.cantidad) || 0), 0);
    return { manoObra, materiales, otros, horas, costoTotal: manoObra + materiales + otros };
  }

  const t = totalesDe(lineasOferta);
  const costoUnitario = t.costoTotal / cantidadItem;
  const margenNum = Number(margen) || 0;
  const precioUnitario = costoUnitario * (1 + margenNum / 100);
  const subtotalOferta = precioUnitario * item.cantidad;

  // Resumen de todas las ofertas del renglón: la básica siempre a la vista.
  const resumen = [
    {
      idOferta: '',
      etiqueta: 'Básica',
      precio: (() => {
        const tb = totalesDe(lineas.filter((l) => (l.idOferta || '') === ''));
        return (tb.costoTotal / cantidadItem) * (1 + (Number(item.margenPct) || 0) / 100);
      })(),
    },
    ...ofertas.map((o) => {
      const ta = totalesDe(lineas.filter((l) => l.idOferta === o.idOferta));
      return {
        idOferta: o.idOferta,
        etiqueta: o.etiqueta || 'Alternativa',
        precio: (ta.costoTotal / cantidadItem) * (1 + (Number(o.margenPct) || 0) / 100),
      };
    }),
  ];

  async function commitMargen() {
    if (margenNum === margenItem) return;
    setGuardandoMargen(true);
    try {
      if (esAlternativa) onMargenOferta(ofertaSel, margenNum);
      else await onMargen(margenNum);
    } finally {
      setGuardandoMargen(false);
    }
  }

  return (
    <div
      className={`p-3.5 rounded-xl border bg-slate-50/40 dark:bg-slate-950/40 space-y-2 ${
        lineas.length > 0
          ? 'border-indigo-300 dark:border-indigo-800'
          : 'border-slate-200 dark:border-slate-800'
      }`}
    >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="flex items-start gap-2 min-w-0">
          <input
            type="checkbox"
            checked={marcadoProveedor}
            onChange={(e) => onToggleMarcadoProveedor(e.target.checked)}
            title="Marcar este ítem para la lista del proveedor"
            aria-label={`Marcar el ítem ${item.nroItem} para la lista del proveedor`}
            className="mt-0.5 accent-amber-600 cursor-pointer shrink-0"
          />
          <span className="px-2 py-0.5 rounded bg-slate-900 text-white dark:bg-slate-200 dark:text-slate-900 font-mono font-bold shrink-0">
            Ítem #{item.nroItem}
          </span>
          <span className="font-semibold text-slate-900 dark:text-white leading-snug">
            {item.descripcion}
          </span>
        </div>
        <div className="text-right font-mono shrink-0">
          <span className="font-bold text-slate-900 dark:text-white">
            {item.cantidad.toLocaleString('es-AR')}
          </span>{' '}
          <span className="text-slate-500">{item.unidadMedida}</span>
        </div>
      </div>

      {/* QUÉ OFERTA SE ESTÁ MIRANDO: LA BÁSICA ES LA PRIMERA Y SIEMPRE SE VE */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-slate-500 dark:text-slate-400">Oferta:</span>
        {resumen.map((r) => {
          const activa = r.idOferta === ofertaSel;
          return (
            <span key={r.idOferta || 'basica'} className="inline-flex items-center">
              <button
                type="button"
                onClick={() => onCambiarOfertaActiva(r.idOferta)}
                className={`px-2 py-0.5 rounded-l-md border text-[11px] font-semibold cursor-pointer ${
                  activa
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                }`}
                title={
                  r.idOferta === ''
                    ? 'Oferta básica del renglón'
                    : 'Oferta alternativa: nunca reemplaza a la básica'
                }
              >
                {r.etiqueta} · {formatARS(r.precio)}
              </button>
              {r.idOferta !== '' ? (
                <button
                  type="button"
                  onClick={() => onBorrarOferta(r.idOferta)}
                  title="Quitar esta oferta alternativa y sus renglones"
                  className={`px-1 py-0.5 rounded-r-md border border-l-0 cursor-pointer ${
                    activa
                      ? 'bg-indigo-600 text-white border-indigo-600 hover:bg-rose-600'
                      : 'bg-white dark:bg-slate-900 border-slate-300 dark:border-slate-700 text-slate-400 hover:text-rose-600'
                  }`}
                >
                  <Trash2 className="w-3 h-3" />
                </button>
              ) : null}
            </span>
          );
        })}
        <button
          type="button"
          onClick={onAgregarOferta}
          className="px-2 py-0.5 rounded-md border border-dashed border-slate-300 dark:border-slate-700 text-[11px] font-semibold text-slate-600 dark:text-slate-300 hover:bg-white dark:hover:bg-slate-900 cursor-pointer"
        >
          + Alternativa
        </button>
      </div>

      {lineasOferta.length === 0 ? (
        <p className={esAlternativa ? 'text-amber-600 dark:text-amber-400' : 'text-rose-600 dark:text-rose-400'}>
          {esAlternativa
            ? 'Esta alternativa todavía no tiene renglones.'
            : 'Sin renglones: este ítem no se cobra.'}
        </p>
      ) : (
        <div className="space-y-1">
          {lineasOferta.map((l) => {
            const subtotal = (Number(l.cantidad) || 0) * (Number(l.costoUnitario) || 0);
            return (
              <div
                key={l.idLinea}
                className="grid grid-cols-12 gap-1.5 items-center bg-white dark:bg-slate-950 border border-slate-200 dark:border-slate-800 rounded-lg px-1.5 py-1"
              >
                <div className="col-span-12 sm:col-span-4">
                  <input
                    type="text"
                    value={l.descripcion}
                    placeholder="Describí el renglón"
                    title="Se edita acá mismo y en la lista de arriba"
                    onChange={(e) => onCambiar(l.idLinea, { descripcion: e.target.value })}
                    onBlur={() => onEditar(l.idLinea, { descripcion: l.descripcion })}
                    className="w-full px-1.5 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div className="col-span-4 sm:col-span-2">
                  <select
                    value={l.tipo}
                    onChange={(e) =>
                      onEditar(l.idLinea, { tipo: e.target.value as TipoLineaCosto })
                    }
                    className="w-full px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  >
                    <option value="Mano de obra">Mano de obra</option>
                    <option value="Material">Material</option>
                    <option value="Otro">Otro</option>
                  </select>
                </div>
                <div className="col-span-3 sm:col-span-1">
                  <input
                    type="number"
                    value={String(l.cantidad)}
                    placeholder="0"
                    onChange={(e) => onCambiar(l.idLinea, { cantidad: Number(e.target.value) || 0 })}
                    onBlur={() => onEditar(l.idLinea, { cantidad: Number(l.cantidad) || 0 })}
                    className="w-full px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-right"
                  />
                </div>
                <div className="col-span-3 sm:col-span-1">
                  <input
                    type="text"
                    value={l.unidad}
                    placeholder="un"
                    onChange={(e) => onCambiar(l.idLinea, { unidad: e.target.value })}
                    onBlur={() => onEditar(l.idLinea, { unidad: l.unidad })}
                    className="w-full px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
                  />
                </div>
                <div className="col-span-4 sm:col-span-1">
                  <input
                    type="number"
                    value={String(l.costoUnitario)}
                    placeholder="0,00"
                    onChange={(e) =>
                      onCambiar(l.idLinea, { costoUnitario: Number(e.target.value) || 0 })
                    }
                    onBlur={() => onEditar(l.idLinea, { costoUnitario: Number(l.costoUnitario) || 0 })}
                    className="w-full px-1 py-0.5 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-right"
                  />
                </div>
                <span className="col-span-6 sm:col-span-2 text-right font-mono font-semibold text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                  {formatARS(subtotal)}
                </span>
                <div className="col-span-2 sm:col-span-1 flex justify-end">
                  <button
                    type="button"
                    onClick={() => onBorrar(l.idLinea)}
                    title="Quitar este renglón del ítem"
                    className="p-1 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 dark:hover:bg-rose-950/40 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div className="flex flex-wrap items-end justify-between gap-2 pt-1 border-t border-slate-200 dark:border-slate-800">
        <button
          type="button"
          onClick={() => onAgregar(ofertaSel)}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-slate-300 dark:border-slate-700 hover:bg-white dark:hover:bg-slate-900 font-medium cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" />
          <span>
            Agregar renglón {esAlternativa ? `a ${ofertaObj?.etiqueta || 'la alternativa'}` : 'a este ítem'}
          </span>
        </button>

        <div className="flex flex-wrap items-end gap-3">
          <div className="text-right">
            <span className="text-slate-500 dark:text-slate-400 block">Mano de obra</span>
            <span className="font-mono">
              {t.horas > 0 ? `${t.horas.toLocaleString('es-AR')} hs · ` : ''}
              {formatARS(t.manoObra)}
            </span>
          </div>
          <div className="text-right">
            <span className="text-slate-500 dark:text-slate-400 block">Materiales</span>
            <span className="font-mono">{formatARS(t.materiales + t.otros)}</span>
          </div>
          <div className="text-right">
            <span className="text-slate-500 dark:text-slate-400 block">
              Costo {esAlternativa ? 'de la alternativa' : 'del ítem'}
            </span>
            <span className="font-mono font-bold">{formatARS(t.costoTotal)}</span>
          </div>
          <label className="block">
            <span className="text-slate-500 dark:text-slate-400 block">Marca</span>
            <input
              type="text"
              value={marca}
              placeholder="Ej: Sherwin"
              onChange={(e) => setMarca(e.target.value)}
              onBlur={commitMarca}
              className="w-24 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900"
            />
          </label>
          <label className="block">
            <span className="text-slate-500 dark:text-slate-400 block">Margen (%)</span>
            <input
              type="number"
              value={margen}
              placeholder="22"
              onChange={(e) => setMargen(e.target.value)}
              onBlur={commitMargen}
              className="w-16 px-1.5 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono text-right"
            />
          </label>
          <div className="text-right">
            <span className="text-slate-500 dark:text-slate-400 block">
              Unitario a ofertar {guardandoMargen ? '(guardando...)' : ''}
            </span>
            <span className="font-mono font-semibold">{formatARS(precioUnitario)}</span>
          </div>
          <div className="text-right">
            <span className="text-slate-500 dark:text-slate-400 block">Subtotal</span>
            <span className="font-mono font-bold text-emerald-700 dark:text-emerald-400">
              {formatARS(subtotalOferta)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
