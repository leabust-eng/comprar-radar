'use client';

import { useDeferredValue, useEffect, useMemo, useState, useTransition } from 'react';
import {
  AlertCircle,
  Boxes,
  CalendarDays,
  CheckCircle2,
  Clock,
  FileSpreadsheet,
  Filter,
  Layers,
  MapPin,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { refreshDatasetAction } from '@/app/actions';
import { PliegoDetailPanel } from '@/components/PliegoDetailPanel';
import {
  buildLicitacionesExport,
  downloadXlsx,
  licitacionesFileName,
} from '@/lib/excel-export';
import type {
  CostLine,
  DashboardDataset,
  OfertaAlternativa,
  EstadoInterno,
  TenderProcess,
  UrgencyCategory,
} from '@/types/comprar';

interface DashboardClientProps {
  initialDataset: DashboardDataset;
}

export function DashboardClient({ initialDataset }: DashboardClientProps) {
  const [dataset, setDataset] = useState<DashboardDataset>(initialDataset);
  const [activeTab, setActiveTab] = useState<'procesos' | 'renglones'>('procesos');
  const [selectedId, setSelectedId] = useState<string>(
    initialDataset.tenders[0]?.nroProceso ?? ''
  );

  // Filtros de licitaciones
  const [searchQuery, setSearchQuery] = useState('');
  const deferredSearch = useDeferredValue(searchQuery);
  const [hideNoise, setHideNoise] = useState(false);
  const [filterRubroIA, setFilterRubroIA] = useState('ALL');
  const [filterTipoProceso, setFilterTipoProceso] = useState('ALL');
  const [filterNaturaleza, setFilterNaturaleza] = useState('ALL');
  const [filterUrgencia, setFilterUrgencia] = useState<'ALL' | UrgencyCategory>('ALL');
  const [filterEstadoInterno, setFilterEstadoInterno] = useState<'ALL' | EstadoInterno>('ALL');
  const [filterProvincia, setFilterProvincia] = useState('ALL');
  const [soloNoa, setSoloNoa] = useState(false);
  const [soloPublicadasSemana, setSoloPublicadasSemana] = useState(false);
  const [orden, setOrden] = useState<'apertura' | 'recientes'>('apertura');
  // Se inicializa en el cliente para no romper la hidratación (SSR vs. navegador).
  const [nowMs, setNowMs] = useState(0);

  // Filas que el cliente marcó para bajar a Excel. Viven en la planilla (Seleccion_Export),
  // por eso arrancan con lo que vino leído desde el servidor.
  const [licitacionesMarcadas, setLicitacionesMarcadas] = useState<Set<string>>(
    () => new Set(initialDataset.seleccionExport?.licitaciones ?? [])
  );
  const [itemsMarcados, setItemsMarcados] = useState<Set<string>>(
    () => new Set(initialDataset.seleccionExport?.items ?? [])
  );

  useEffect(() => {
    setNowMs(Date.now());
  }, []);

  // Filtros del buscador transversal de renglones
  const [globalItemSearch, setGlobalItemSearch] = useState('');
  const deferredGlobalItemSearch = useDeferredValue(globalItemSearch);
  const [globalIncisoFilter, setGlobalIncisoFilter] = useState('ALL');

  const [isPendingSync, startSyncTransition] = useTransition();
  const [exportandoExcel, setExportandoExcel] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  function showToast(msg: string) {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 3200);
  }

  function handleManualSync() {
    startSyncTransition(async () => {
      const fresh = await refreshDatasetAction();
      setDataset(fresh);
      setLicitacionesMarcadas(new Set(fresh.seleccionExport?.licitaciones ?? []));
      setItemsMarcados(new Set(fresh.seleccionExport?.items ?? []));
      showToast(
        `Sincronizado (${fresh.totalProcesos} procesos · modo ${fresh.sourceMode})`
      );
    });
  }

  function handleRetryRead() {
    startSyncTransition(async () => {
      const fresh = await refreshDatasetAction();
      setDataset(fresh);
      if (!fresh.readError) {
        showToast(`Planilla leída: ${fresh.totalProcesos} procesos`);
      }
    });
  }

  async function handleUpdateProceso(
    nroProceso: string,
    patch: {
      estadoInterno: EstadoInterno;
      responsable: string;
      notasEquipo: string;
    }
  ) {
    // Optimistic UI update
    setDataset((prev) => ({
      ...prev,
      tenders: prev.tenders.map((t) =>
        t.nroProceso === nroProceso ? { ...t, ...patch } : t
      ),
    }));

    const res = await fetch('/api/gestion', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'proceso', nroProceso, ...patch }),
    });
    const json = (await res.json()) as { ok: boolean; persistedToSheet?: boolean; error?: string };
    if (json.ok) {
      showToast(
        json.persistedToSheet
          ? `Guardado en Google Sheet (Gestion_Interna · ${nroProceso})`
          : `Actualizado en sesión (${nroProceso})`
      );
    } else {
      showToast(`Error al guardar: ${json.error || 'desconocido'}`);
    }
  }

  async function handleUpdateItemQuote(
    nroProceso: string,
    idUnicoItem: string,
    patch: { costoUnitarioPropio: number; margenPct: number; marcaProveedorOferta?: string }
  ) {
    setDataset((prev) => ({
      ...prev,
      tenders: prev.tenders.map((t) =>
        t.nroProceso !== nroProceso
          ? t
          : {
              ...t,
              items: t.items.map((it) =>
                it.idUnicoItem === idUnicoItem ? { ...it, ...patch } : it
              ),
            }
      ),
    }));

    const res = await fetch('/api/gestion', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'item', idUnicoItem, ...patch }),
    });
    const json = (await res.json()) as { ok: boolean; persistedToSheet?: boolean };
    if (json.ok && json.persistedToSheet) {
      showToast(`Cotización guardada en Google Sheet (${idUnicoItem})`);
    }
  }

  /** Margen general: un solo margen para todos los renglones que todavía no tienen margen. */
  async function handleApplyMargenGeneral(
    nroProceso: string,
    items: { idUnicoItem: string; costoUnitarioPropio: number; marcaProveedorOferta?: string }[],
    margenPct: number
  ) {
    const ids = new Set(items.map((it) => it.idUnicoItem));
    setDataset((prev) => ({
      ...prev,
      tenders: prev.tenders.map((t) =>
        t.nroProceso !== nroProceso
          ? t
          : {
              ...t,
              items: t.items.map((it) =>
                ids.has(it.idUnicoItem) ? { ...it, margenPct } : it
              ),
            }
      ),
    }));

    const res = await fetch('/api/gestion', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'items',
        items: items.map((it) => ({ ...it, margenPct })),
      }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      persistedToSheet?: boolean;
      error?: string;
    };
    if (!json.ok) {
      showToast(`No se pudo guardar el margen general: ${json.error || 'error desconocido'}`);
      throw new Error(json.error || 'No se pudo guardar el margen general');
    }
    showToast(
      json.persistedToSheet
        ? `Margen ${margenPct}% aplicado a ${items.length} renglones (Cotizacion_Items)`
        : `Margen ${margenPct}% aplicado a ${items.length} renglones en esta sesión`
    );
  }

  /** Borra toda la carga de cotización de un proceso (margen incluido, compartido por las dos pestañas). */
  async function handleBorrarTodo(nroProceso: string, ids: string[]) {
    const res = await fetch('/api/reset', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nroProceso, ids }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      persistedToSheet?: boolean;
      error?: string;
    };
    if (!json.ok) {
      showToast(`No se pudo borrar la carga: ${json.error || 'error desconocido'}`);
      throw new Error(json.error || 'No se pudo borrar la carga');
    }

    setDataset((prev) => ({
      ...prev,
      tenders: prev.tenders.map((t) =>
        t.nroProceso !== nroProceso
          ? t
          : {
              ...t,
              lineasCosto: [],
              items: t.items.map((it) => ({
                ...it,
                costoUnitarioPropio: 0,
                margenPct: 0,
                marcaProveedorOferta: '',
                ofertasAlternativas: [],
              })),
            }
      ),
    }));

    showToast(
      json.persistedToSheet
        ? `Carga borrada en la planilla (${nroProceso})`
        : `Carga borrada en esta sesión (${nroProceso})`
    );
  }

  async function handleSaveLineas(nroProceso: string, lineas: CostLine[]) {
    setDataset((prev) => ({
      ...prev,
      tenders: prev.tenders.map((t) =>
        t.nroProceso === nroProceso ? { ...t, lineasCosto: lineas } : t
      ),
    }));

    const res = await fetch('/api/lineas', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nroProceso, lineas }),
    });
    const json = (await res.json()) as {
      ok: boolean;
      persistedToSheet?: boolean;
      error?: string;
    };
    if (!json.ok) {
      showToast(`No se pudieron guardar los renglones: ${json.error || 'error desconocido'}`);
      throw new Error(json.error || 'No se pudieron guardar los renglones');
    }
    showToast(
      json.persistedToSheet
        ? 'Renglones guardados en Google Sheet (Cotizacion_Lineas)'
        : 'Renglones guardados solo en esta sesión'
    );
  }

  async function handleSaveOfertas(nroProceso: string, ofertas: OfertaAlternativa[]) {
    setDataset((prev) => ({
      ...prev,
      tenders: prev.tenders.map((t) =>
        t.nroProceso !== nroProceso
          ? t
          : {
              ...t,
              items: t.items.map((it) => ({
                ...it,
                ofertasAlternativas: ofertas.filter((o) => o.idUnicoItem === it.idUnicoItem),
              })),
            }
      ),
    }));

    const res = await fetch('/api/ofertas', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ nroProceso, ofertas }),
    });
    const json = (await res.json()) as { ok: boolean; persistedToSheet?: boolean; error?: string };
    if (!json.ok) {
      showToast(`No se pudieron guardar las ofertas: ${json.error || 'error desconocido'}`);
      throw new Error(json.error || 'No se pudieron guardar las ofertas');
    }
    showToast(
      json.persistedToSheet
        ? 'Ofertas guardadas en Google Sheet (Cotizacion_Ofertas)'
        : 'Ofertas guardadas solo en esta sesión'
    );
  }

  async function handleExportLicitaciones() {
    if (exportandoExcel) return;
    if (marcadasParaExportar.length === 0) {
      showToast('Marcá al menos una licitación para bajar el Excel');
      return;
    }
    setExportandoExcel(true);
    try {
      const res = await fetch('/api/exportar?tab=licitaciones');
      const json = (await res.json()) as {
        ok: boolean;
        headers?: string[];
        rows?: string[][];
      };
      if (!json.ok || !json.headers || !json.rows) {
        showToast('No pudimos leer la planilla. Probá de nuevo en un minuto.');
        return;
      }
      const sheet = buildLicitacionesExport(
        { headers: json.headers, rows: json.rows },
        marcadasParaExportar
      );
      downloadXlsx(licitacionesFileName(), sheet);
      showToast(
        `Excel generado con ${marcadasParaExportar.length} ${
          marcadasParaExportar.length === 1 ? 'licitación marcada' : 'licitaciones marcadas'
        }`
      );
    } catch {
      showToast('No pudimos generar el Excel. Probá de nuevo en un minuto.');
    } finally {
      setExportandoExcel(false);
    }
  }

  /** Guarda la marca en la planilla; si no se puede, avisa y la deja en la sesión. */
  async function persistirSeleccion(
    tipo: 'licitacion' | 'item',
    claves: string[],
    marcado: boolean
  ) {
    if (claves.length === 0) return;
    try {
      const res = await fetch('/api/seleccion', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tipo, claves, marcado }),
      });
      const json = (await res.json()) as { ok: boolean; persistedToSheet?: boolean };
      if (!json.ok) {
        showToast('No pudimos guardar la marca en la planilla');
      } else if (!json.persistedToSheet) {
        showToast('Marca guardada solo en esta sesión');
      }
    } catch {
      showToast('No pudimos guardar la marca en la planilla');
    }
  }

  function alternarLicitacion(nroProceso: string, marcada: boolean) {
    setLicitacionesMarcadas((prev) => {
      const next = new Set(prev);
      if (marcada) next.add(nroProceso);
      else next.delete(nroProceso);
      return next;
    });
    void persistirSeleccion('licitacion', [nroProceso], marcada);
  }

  function alternarItem(idUnicoItem: string, marcado: boolean) {
    setItemsMarcados((prev) => {
      const next = new Set(prev);
      if (marcado) next.add(idUnicoItem);
      else next.delete(idUnicoItem);
      return next;
    });
    void persistirSeleccion('item', [idUnicoItem], marcado);
  }

  function marcarItems(ids: string[], marcado: boolean) {
    if (ids.length === 0) return;
    setItemsMarcados((prev) => {
      const next = new Set(prev);
      for (const id of ids) {
        if (marcado) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    void persistirSeleccion('item', ids, marcado);
  }

  // Opciones dinámicas de Rubro IA
  const uniqueRubrosIA = useMemo(() => {
    const set = new Set<string>();
    for (const t of dataset.tenders) {
      set.add(t.rubroRealIA);
    }
    return Array.from(set).sort();
  }, [dataset.tenders]);

  // Provincias que realmente aparecen en la planilla (columna Provincia / Localidad)
  const uniqueProvincias = useMemo(() => {
    const set = new Set<string>();
    for (const t of dataset.tenders) {
      set.add(t.provincia || 'Sin determinar');
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, 'es'));
  }, [dataset.tenders]);

  // KPIs calculados en una sola pasada
  const kpis = useMemo(() => {
    let urgentes48h = 0;
    let relevantesSinRuido = 0;
    let enPipeline = 0;
    let anomaliasYRuido = 0;

    for (const t of dataset.tenders) {
      if (t.urgenciaCategoria === 'URGENTE') urgentes48h++;
      if (!t.esRuidoCatalogacion && t.urgenciaCategoria !== 'ANOMALIA') relevantesSinRuido++;
      if (
        t.estadoInterno === 'A cotizar' ||
        t.estadoInterno === 'En análisis' ||
        t.estadoInterno === 'Presentada'
      ) {
        enPipeline++;
      }
      if (t.esRuidoCatalogacion || t.urgenciaCategoria === 'ANOMALIA') {
        anomaliasYRuido++;
      }
    }

    return {
      total: dataset.tenders.length,
      urgentes48h,
      relevantesSinRuido,
      renglonesTotales: dataset.totalRenglonesSheet,
      enPipeline,
      anomaliasYRuido,
    };
  }, [dataset.tenders, dataset.totalRenglonesSheet]);

  // Filtrado principal de procesos
  const filteredTenders = useMemo(() => {
    const q = deferredSearch.trim().toLowerCase();
    const filtrados = dataset.tenders.filter((t) => {
      if (hideNoise && (t.esRuidoCatalogacion || t.urgenciaCategoria === 'ANOMALIA')) {
        return false;
      }
      if (filterRubroIA !== 'ALL' && t.rubroRealIA !== filterRubroIA) return false;
      if (filterTipoProceso !== 'ALL' && t.tipoProceso !== filterTipoProceso) return false;
      if (filterNaturaleza !== 'ALL' && t.tipoCompraIA !== filterNaturaleza) return false;
      if (filterUrgencia !== 'ALL' && t.urgenciaCategoria !== filterUrgencia) return false;
      if (filterEstadoInterno !== 'ALL' && t.estadoInterno !== filterEstadoInterno) return false;
      if (filterProvincia !== 'ALL' && (t.provincia || 'Sin determinar') !== filterProvincia) {
        return false;
      }
      if (soloNoa && !t.esNOA) return false;
      if (soloPublicadasSemana && !esPublicadaEnVentana(t, nowMs)) return false;

      if (q) {
        const headerMatch =
          `${t.nroProceso} ${t.objeto} ${t.organismo} ${t.unidadEjecutora} ${t.expediente} ${t.rubroRealIA} ${t.modalidad} ${t.provinciaLocalidadEntrega}`
            .toLowerCase()
            .includes(q);
        if (headerMatch) return true;
        return t.items.some((it) =>
          `${it.descripcion} ${it.codigoSibys} ${it.observacionPliegoPdf || ''}`
            .toLowerCase()
            .includes(q)
        );
      }
      return true;
    });

    if (orden === 'recientes') {
      return filtrados.toSorted((a, b) => {
        const pubA = parseFechaDdMmAaaa(a.fechaPublicacion) ?? -Infinity;
        const pubB = parseFechaDdMmAaaa(b.fechaPublicacion) ?? -Infinity;
        return pubB - pubA;
      });
    }
    return filtrados;
  }, [
    orden,
    dataset.tenders,
    deferredSearch,
    hideNoise,
    filterRubroIA,
    filterTipoProceso,
    filterNaturaleza,
    filterUrgencia,
    filterEstadoInterno,
    filterProvincia,
    soloNoa,
    soloPublicadasSemana,
    nowMs,
  ]);

  // Marcadas para el Excel, en el orden que se ve en pantalla.
  // Si alguna quedó fuera por un filtro, igual se exporta y va al final.
  const marcadasParaExportar = useMemo(() => {
    const visibles = filteredTenders.filter((t) => licitacionesMarcadas.has(t.nroProceso));
    const visiblesSet = new Set(visibles.map((t) => t.nroProceso));
    const fueraDeFiltro = dataset.tenders.filter(
      (t) => licitacionesMarcadas.has(t.nroProceso) && !visiblesSet.has(t.nroProceso)
    );
    return [...visibles, ...fueraDeFiltro];
  }, [filteredTenders, dataset.tenders, licitacionesMarcadas]);

  const todasVisiblesMarcadas =
    filteredTenders.length > 0 &&
    filteredTenders.every((t) => licitacionesMarcadas.has(t.nroProceso));

  function marcarTodasVisibles() {
    const visibles = filteredTenders.map((t) => t.nroProceso);
    if (visibles.length === 0) return;
    const marcar = !todasVisiblesMarcadas;
    setLicitacionesMarcadas((prev) => {
      const next = new Set(prev);
      for (const id of visibles) {
        if (marcar) next.add(id);
        else next.delete(id);
      }
      return next;
    });
    void persistirSeleccion('licitacion', visibles, marcar);
  }

  const publicadasRecientes = useMemo(
    () =>
      nowMs
        ? dataset.tenders.filter((t) => esPublicadaEnVentana(t, nowMs)).length
        : 0,
    [dataset.tenders, nowMs]
  );

  const activeTender = useMemo(() => {
    return (
      filteredTenders.find((t) => t.nroProceso === selectedId) ??
      filteredTenders[0] ??
      null
    );
  }, [filteredTenders, selectedId]);

  // Renglones globales aplanados para Vista 2
  const globalFilteredItems = useMemo(() => {
    const q = deferredGlobalItemSearch.trim().toLowerCase();
    const out: { tender: TenderProcess; item: TenderProcess['items'][number] }[] = [];

    for (const tender of dataset.tenders) {
      for (const item of tender.items) {
        if (
          globalIncisoFilter !== 'ALL' &&
          !item.objetoGasto.startsWith(globalIncisoFilter)
        ) {
          continue;
        }
        if (q) {
          const hay =
            `${item.familiaProducto} ${item.descripcion} ${item.codigoSibys} ${item.observacionPliegoPdf || ''} ${tender.nroProceso} ${tender.organismo}`
              .toLowerCase()
              .includes(q);
          if (!hay) continue;
        }
        out.push({ tender, item });
      }
    }
    return out;
  }, [dataset.tenders, deferredGlobalItemSearch, globalIncisoFilter]);

  if (dataset.readError) {
    return (
      <div className="max-w-[1480px] mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5">
        <header className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex items-start sm:items-center gap-3.5 shadow-xs">
          <div className="w-11 h-11 rounded-xl bg-blue-600 text-white flex items-center justify-center font-black text-base shrink-0 shadow-xs">
            AR
          </div>
          <div>
            <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
              COMPR.AR Radar · Inteligencia de Licitaciones
            </h1>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Seguimiento integral de compras públicas de materiales, obras y servicios en{' '}
              <a
                href="https://comprar.gob.ar/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-blue-600"
              >
                comprar.gob.ar
              </a>
            </p>
          </div>
        </header>

        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-6 py-10 sm:py-14 text-center shadow-xs">
          <div className="w-12 h-12 mx-auto rounded-full bg-blue-50 dark:bg-blue-950 text-blue-600 dark:text-blue-400 flex items-center justify-center">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h2 className="text-base sm:text-lg font-bold text-slate-900 dark:text-white mt-3">
            No pudimos leer la planilla
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400 mt-1">
            Probá de nuevo en un minuto.
          </p>
          <button
            type="button"
            onClick={handleRetryRead}
            disabled={isPendingSync}
            className="inline-flex items-center gap-2 mt-5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isPendingSync ? 'animate-spin' : ''}`} />
            <span>{isPendingSync ? 'Reintentando...' : 'Reintentar'}</span>
          </button>
        </section>
      </div>
    );
  }

  return (
    <div className="max-w-[1480px] mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5">
      {/* TOAST DE FEEDBACK */}
      {toastMsg ? (
        <div className="fixed bottom-4 right-4 z-50 px-4 py-2.5 rounded-xl bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900 text-xs font-semibold shadow-lg flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 text-emerald-400 dark:text-emerald-600" />
          <span>{toastMsg}</span>
        </div>
      ) : null}

      {/* HEADER PRINCIPAL */}
      <header className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 shadow-xs">
        <div className="flex items-start sm:items-center gap-3.5">
          <div className="w-11 h-11 rounded-xl bg-blue-600 text-white flex items-center justify-center font-black text-base shrink-0 shadow-xs">
            AR
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
                COMPR.AR Radar · Inteligencia de Licitaciones
              </h1>
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
              Seguimiento integral de compras públicas de materiales, obras y servicios en{' '}
              <a
                href="https://comprar.gob.ar/"
                target="_blank"
                rel="noopener noreferrer"
                className="underline hover:text-blue-600"
              >
                comprar.gob.ar
              </a>
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          <div className="px-3 py-1.5 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs flex items-center gap-2">
            <span
              className={`w-2 h-2 rounded-full ${
                dataset.sourceMode === 'service-account'
                  ? 'bg-emerald-500'
                  : dataset.sourceMode === 'public-sheet-csv'
                    ? 'bg-blue-500'
                    : 'bg-amber-500'
              }`}
            />
            <span className="text-slate-500 dark:text-slate-400">Fuente:</span>
            <span className="font-semibold">
              {dataset.sourceMode === 'service-account'
                ? 'Google Sheets API v4 (Bidireccional)'
                : dataset.sourceMode === 'public-sheet-csv'
                  ? 'Google Sheets Público (Lectura en vivo)'
                  : 'Base Semilla COMPR.AR (35 procesos)'}
            </span>
          </div>

          <button
            type="button"
            onClick={handleManualSync}
            disabled={isPendingSync}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 dark:bg-slate-100 dark:hover:bg-slate-200 text-white dark:text-slate-900 text-xs font-semibold transition cursor-pointer disabled:opacity-60"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isPendingSync ? 'animate-spin' : ''}`} />
            <span>{isPendingSync ? 'Sincronizando...' : 'Sincronizar Sheet'}</span>
          </button>
        </div>
      </header>

      {/* AVISOS DE CONEXIÓN (SI APLICA) */}
      {dataset.warnings.length > 0 ? (
        <div className="px-4 py-2.5 rounded-xl border border-blue-200 dark:border-blue-900 bg-blue-50/70 dark:bg-blue-950/30 text-xs text-blue-900 dark:text-blue-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0" />
            <span>{dataset.warnings[0]}</span>
          </div>
          <a
            href="/setup"
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold underline hover:opacity-80 cursor-pointer"
          >
            Ver configuración Google Sheets &rarr;
          </a>
        </div>
      ) : null}

      {/* TARJETAS KPI */}
      <section className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-6 gap-3">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Procesos Abiertos</div>
          <div className="text-2xl font-bold mt-1 tabular-nums">{kpis.total}</div>
          <div className="text-xs text-slate-400 mt-0.5">Estado Publicado en COMPR.AR</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-rose-200 dark:border-rose-900/60 rounded-xl p-3.5">
          <div className="text-xs text-rose-600 dark:text-rose-400 font-medium flex items-center justify-between">
            <span>Cierran &le; 48 hs</span>
            <Clock className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-bold mt-1 tabular-nums text-rose-600 dark:text-rose-400">
            {kpis.urgentes48h}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">Prioridad inmediata de apertura</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-emerald-200 dark:border-emerald-900/60 rounded-xl p-3.5">
          <div className="text-xs text-emerald-700 dark:text-emerald-400 font-medium flex items-center justify-between">
            <span>Relevantes (Filtro IA)</span>
            <Sparkles className="w-3.5 h-3.5" />
          </div>
          <div className="text-2xl font-bold mt-1 tabular-nums text-emerald-600 dark:text-emerald-400">
            {kpis.relevantesSinRuido}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">Descartando rubros mal cargados</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">Renglones en Sheet</div>
          <div className="text-2xl font-bold mt-1 tabular-nums">
            {kpis.renglonesTotales.toLocaleString('es-AR')}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">Materiales (2.x/4.x) y Servicios (3.x)</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5">
          <div className="text-xs text-slate-500 dark:text-slate-400">En Análisis / A Cotizar</div>
          <div className="text-2xl font-bold mt-1 tabular-nums text-blue-600 dark:text-blue-400">
            {kpis.enPipeline}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">Pipeline activo del equipo</div>
        </div>

        <div className="bg-white dark:bg-slate-900 border border-amber-200 dark:border-amber-900/60 rounded-xl p-3.5">
          <div className="text-xs text-amber-700 dark:text-amber-400 font-medium">
            Ruido / Fechas Anómalas
          </div>
          <div className="text-2xl font-bold mt-1 tabular-nums text-amber-600 dark:text-amber-400">
            {kpis.anomaliasYRuido}
          </div>
          <div className="text-xs text-slate-400 mt-0.5">Ej: Salud/Limpieza o año 3015</div>
        </div>
      </section>

      {/* NAVEGACIÓN DE VISTAS */}
      <nav className="flex items-center gap-2 overflow-x-auto whitespace-nowrap border-b border-slate-200 dark:border-slate-800 pb-2.5">
        <button
          type="button"
          onClick={() => setActiveTab('procesos')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
            activeTab === 'procesos'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>1. Licitaciones &amp; Ficha 360° ({filteredTenders.length})</span>
        </button>

        <button
          type="button"
          onClick={() => setActiveTab('renglones')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold transition cursor-pointer ${
            activeTab === 'renglones'
              ? 'bg-blue-600 text-white shadow-xs'
              : 'bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800'
          }`}
        >
          <Boxes className="w-3.5 h-3.5" />
          <span>2. Buscador Transversal de Materiales y Servicios (SIBYS)</span>
        </button>
      </nav>

      {/* ================================================================= */}
      {/* VISTA 1: BANDEJA DE LICITACIONES + FICHA 360                      */}
      {/* ================================================================= */}
      {activeTab === 'procesos' ? (
        <div className="space-y-4">
          {/* BARRA DE FILTROS */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3.5 space-y-3">
            <div className="flex flex-col md:flex-row gap-2.5">
              <div className="relative flex-1">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Buscar por N° proceso, objeto, organismo, provincia, expediente o ítem (ej: látex, disyuntor, cemento, sanitario, datacenter)..."
                  className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs focus:outline-none focus:border-blue-600"
                />
              </div>

              <label className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 text-xs font-medium cursor-pointer shrink-0">
                <input
                  type="checkbox"
                  checked={hideNoise}
                  onChange={(e) => setHideNoise(e.target.checked)}
                  className="accent-blue-600"
                />
                <span>Ocultar ruido IA y fechas anómalas (3015)</span>
              </label>

              <button
                type="button"
                onClick={() => setSoloNoa((prev) => !prev)}
                title="Tucumán, Salta, Santiago del Estero, Catamarca, Jujuy y La Rioja"
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition cursor-pointer shrink-0 ${
                  soloNoa
                    ? 'bg-amber-500 border-amber-500 text-slate-950 hover:bg-amber-600'
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900'
                }`}
              >
                <MapPin className="w-3.5 h-3.5" />
                <span>Solo NOA</span>
              </button>

              <button
                type="button"
                onClick={() => setSoloPublicadasSemana((prev) => !prev)}
                title={`Ver solo las publicadas en los últimos ${VENTANA_PUBLICACION_DIAS} días`}
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border text-xs font-semibold transition cursor-pointer shrink-0 ${
                  soloPublicadasSemana
                    ? 'bg-blue-600 border-blue-600 text-white hover:bg-blue-700'
                    : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-900'
                }`}
              >
                <CalendarDays className="w-3.5 h-3.5" />
                <span>
                  Publicadas ({VENTANA_PUBLICACION_DIAS} días)
                  {publicadasRecientes > 0 ? ` · ${publicadasRecientes}` : ''}
                </span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2 text-xs">
              <select
                value={filterProvincia}
                onChange={(e) => setFilterProvincia(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ALL">Provincia: Todas</option>
                {uniqueProvincias.map((p) => (
                  <option key={p} value={p}>
                    {p}
                  </option>
                ))}
              </select>

              <select
                value={filterRubroIA}
                onChange={(e) => setFilterRubroIA(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ALL">Rubro Real IA: Todos</option>
                {uniqueRubrosIA.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>

              <select
                value={filterTipoProceso}
                onChange={(e) => setFilterTipoProceso(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ALL">Procedimiento: Todos</option>
                <option value="Licitación Pública">Licitación Pública (LPU)</option>
                <option value="Licitación Privada">Licitación Privada (LPR)</option>
                <option value="Contratación Directa">Contratación Directa (CDI)</option>
              </select>

              <select
                value={filterNaturaleza}
                onChange={(e) => setFilterNaturaleza(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ALL">Compra: Materiales + Servicios</option>
                <option value="Materiales">Solo Materiales (Bienes)</option>
                <option value="Obra / Mixto">Obra / Llave en mano / Servicios</option>
                <option value="Servicios">Solo Servicios</option>
              </select>

              <select
                value={filterUrgencia}
                onChange={(e) => setFilterUrgencia(e.target.value as 'ALL' | UrgencyCategory)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ALL">Apertura: Todas las fechas</option>
                <option value="URGENTE">Urgentes (&le; 48 hs)</option>
                <option value="SEMANA">Próximos 7 días</option>
                <option value="FUTURO">Más de 7 días</option>
                <option value="ANOMALIA">Anomalías (Año 3015)</option>
              </select>

              <select
                value={filterEstadoInterno}
                onChange={(e) =>
                  setFilterEstadoInterno(e.target.value as 'ALL' | EstadoInterno)
                }
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950"
              >
                <option value="ALL">Estado Interno: Todos</option>
                <option value="">Sin estado</option>
                <option value="A cotizar">A cotizar</option>
                <option value="En análisis">En análisis</option>
                <option value="Nuevo">Nuevo</option>
                <option value="Presentada">Presentada</option>
                <option value="Descartada">Descartada</option>
              </select>
            </div>
          </div>

          {/* GRILLA MAESTRO - DETALLE */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
            {/* LISTA IZQUIERDA (35 PROCESOS) */}
            <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden shadow-xs">
              <div className="px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 text-xs bg-slate-50/70 dark:bg-slate-950/50">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="font-bold flex items-center gap-1.5">
                    <Filter className="w-3.5 h-3.5 text-blue-600" />
                    <span>{filteredTenders.length} procesos encontrados</span>
                  </span>
                  <label className="flex items-center gap-1.5 text-slate-500 dark:text-slate-400 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={todasVisiblesMarcadas}
                      onChange={marcarTodasVisibles}
                      className="accent-blue-600 cursor-pointer"
                    />
                    <span>{todasVisiblesMarcadas ? 'Desmarcar todas' : 'Marcar todas'}</span>
                  </label>
                  {licitacionesMarcadas.size > 0 ? (
                    <span className="px-2 py-0.5 rounded-full bg-blue-600 text-white font-bold tabular-nums">
                      {licitacionesMarcadas.size} marcada{licitacionesMarcadas.size === 1 ? '' : 's'}
                    </span>
                  ) : null}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-1.5 text-slate-500">
                    <span className="hidden sm:inline">Orden:</span>
                    <select
                      value={orden}
                      onChange={(e) => setOrden(e.target.value as 'apertura' | 'recientes')}
                      className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-medium cursor-pointer"
                    >
                      <option value="apertura">Apertura (lo que cierra antes)</option>
                      <option value="recientes">Más recientes primero</option>
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={handleExportLicitaciones}
                    disabled={exportandoExcel}
                    title="Descargar en Excel las licitaciones marcadas, con todas las columnas de la planilla"
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-[#217346] dark:border-[#217346] bg-[#217346] dark:bg-[#217346] hover:bg-[#185c37] dark:hover:bg-[#185c37] text-xs font-semibold text-white cursor-pointer disabled:opacity-60"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>
                      {exportandoExcel
                        ? 'Generando...'
                        : licitacionesMarcadas.size > 0
                          ? `Descargar Excel (${licitacionesMarcadas.size})`
                          : 'Descargar Excel'}
                    </span>
                  </button>
                </div>
              </div>

              <div className="divide-y divide-slate-200 dark:divide-slate-800 max-h-[820px] overflow-y-auto">
                {filteredTenders.length === 0 ? (
                  <div className="p-8 text-center text-xs text-slate-500">
                    Ningún proceso coincide con los filtros aplicados.
                  </div>
                ) : (
                  filteredTenders.map((t) => {
                    const selected = activeTender?.nroProceso === t.nroProceso;
                    return (
                      <div
                        key={t.nroProceso}
                        onClick={() => setSelectedId(t.nroProceso)}
                        className={`p-3.5 cursor-pointer transition flex items-start gap-2.5 ${
                          selected
                            ? 'bg-blue-50/80 dark:bg-blue-950/40 border-l-4 border-l-blue-600'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={licitacionesMarcadas.has(t.nroProceso)}
                          onClick={(e) => e.stopPropagation()}
                          onChange={(e) => alternarLicitacion(t.nroProceso, e.target.checked)}
                          title="Marcar para bajar al Excel"
                          aria-label={`Marcar ${t.nroProceso} para el Excel`}
                          className="mt-0.5 accent-blue-600 cursor-pointer shrink-0"
                        />
                        <div className="min-w-0 flex-1">
                        <div className="flex flex-wrap items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                              {t.nroProceso}
                            </span>
                            <span className="px-1.5 py-0.5 rounded text-xs border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                              {t.tipoProceso}
                            </span>
                            {t.esNOA ? (
                              <span className="px-1.5 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300 border border-amber-200 dark:border-amber-900">
                                NOA
                              </span>
                            ) : null}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <UrgencyPill
                              category={t.urgenciaCategoria}
                              label={t.urgenciaEtiqueta}
                            />
                            <PipelinePill status={t.estadoInterno} />
                          </div>
                        </div>

                        <div className="text-xs sm:text-sm font-semibold mt-1.5 text-slate-900 dark:text-slate-100 leading-snug">
                          {t.objeto}
                        </div>

                        <div className="text-xs text-slate-500 dark:text-slate-400 mt-1 truncate">
                          {t.organismo} &middot; {t.unidadEjecutora}
                        </div>

                        <div className="mt-2.5 pt-2 border-t border-slate-100 dark:border-slate-800/80 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span
                            className={`px-2 py-0.5 rounded font-medium ${
                              t.esRuidoCatalogacion
                                ? 'bg-amber-100/80 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                                : 'bg-emerald-100/80 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300'
                            }`}
                          >
                            {t.rubroRealIA}
                          </span>
                          <span className="font-mono text-slate-500">
                            {orden === 'recientes' &&
                            parseFechaDdMmAaaa(t.fechaPublicacion) !== null ? (
                              <>Pub. {t.fechaPublicacion} &middot; </>
                            ) : null}
                            {t.fechaApertura} {t.horaApertura} &middot;{' '}
                            <strong>{t.cantidadRenglones}</strong> rengl.
                          </span>
                        </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* PANEL DERECHO: FICHA INTEGRAL 360° */}
            <div className="xl:col-span-7">
              {activeTender ? (
                <PliegoDetailPanel
                  tender={activeTender}
                  itemsMarcados={itemsMarcados}
                  onToggleItem={alternarItem}
                  onMarcarItems={marcarItems}
                  onUpdateProceso={handleUpdateProceso}
                  onUpdateItemQuote={handleUpdateItemQuote}
                  onAplicarMargenGeneral={handleApplyMargenGeneral}
                  onBorrarTodo={handleBorrarTodo}
                  onSaveLineas={handleSaveLineas}
                  onSaveOfertas={handleSaveOfertas}
                />
              ) : (
                <div className="p-10 text-center bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl text-xs text-slate-500">
                  Seleccioná un proceso de la izquierda para inspeccionar todas sus variables.
                </div>
              )}
            </div>
          </div>
        </div>
      ) : null}

      {/* ================================================================= */}
      {/* VISTA 2: BUSCADOR TRANSVERSAL DE RENGLONES (SIBYS)                */}
      {/* ================================================================= */}
      {activeTab === 'renglones' ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold">
                Explorador Transversal de Materiales, Obras y Servicios (Catálogo SIBYS)
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Buscá cualquier producto o servicio en la hoja <strong>Items</strong> a través de
                todas las licitaciones abiertas. Hacé clic en una fila para ir a cotizarla.
              </p>
            </div>

            <div className="flex flex-wrap gap-2">
              <input
                type="text"
                value={globalItemSearch}
                onChange={(e) => setGlobalItemSearch(e.target.value)}
                placeholder="Ej: látex, cemento, disyuntor, servidor, servicio..."
                className="px-3 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs w-64 max-w-full"
              />
              <select
                value={globalIncisoFilter}
                onChange={(e) => setGlobalIncisoFilter(e.target.value)}
                className="px-2.5 py-1.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-950 text-xs"
              >
                <option value="ALL">Inciso / Gasto: Todos</option>
                <option value="2.">2.x · Bienes de Consumo (Materiales)</option>
                <option value="3.">3.x · Servicios No Personales</option>
                <option value="4.">4.x · Bienes de Uso / Obra Civil / Licencias</option>
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2.5 pr-3 font-semibold">Proceso / Apertura</th>
                  <th className="py-2.5 pr-3 font-semibold">Familia y Atributos Técnicos</th>
                  <th className="py-2.5 pr-3 font-semibold">Código SIBYS / Gasto</th>
                  <th className="py-2.5 pr-3 font-semibold text-right">Cantidad</th>
                  <th className="py-2.5 font-semibold">Detalle Pliego PDF</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 dark:divide-slate-800">
                {globalFilteredItems.map(({ tender, item }) => (
                  <tr
                    key={item.idUnicoItem}
                    onClick={() => {
                      setSelectedId(tender.nroProceso);
                      setActiveTab('procesos');
                    }}
                    className="hover:bg-slate-50 dark:hover:bg-slate-800/50 cursor-pointer transition"
                  >
                    <td className="py-3 pr-3 align-top whitespace-nowrap">
                      <div className="font-mono font-bold text-blue-600 dark:text-blue-400">
                        {tender.nroProceso}
                      </div>
                      <div className="text-slate-500">
                        Renglón #{item.nroItem} &middot; {tender.fechaApertura}
                      </div>
                    </td>
                    <td className="py-3 pr-3 align-top">
                      <div className="font-bold text-slate-900 dark:text-white">
                        {item.familiaProducto}
                      </div>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {item.atributos.slice(0, 4).map((a) => (
                          <span
                            key={a.key}
                            className="px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                          >
                            {a.key}: {a.value}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-3 pr-3 align-top font-mono whitespace-nowrap">
                      <div>{item.codigoSibys}</div>
                      <div className="text-slate-500">{item.incisoTipo}</div>
                    </td>
                    <td className="py-3 pr-3 align-top text-right font-mono whitespace-nowrap">
                      <div className="font-bold text-sm">
                        {item.cantidad.toLocaleString('es-AR')}
                      </div>
                      <div className="text-slate-500">{item.unidadMedida}</div>
                    </td>
                    <td className="py-3 align-top text-slate-600 dark:text-slate-300 max-w-xs">
                      {item.observacionPliegoPdf || '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function UrgencyPill({
  category,
  label,
}: {
  category: UrgencyCategory;
  label: string;
}) {
  if (category === 'URGENTE') {
    return (
      <span className="px-2 py-0.5 rounded text-xs font-bold bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300">
        {label}
      </span>
    );
  }
  if (category === 'ANOMALIA') {
    return (
      <span className="px-2 py-0.5 rounded text-xs font-bold bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300">
        {label}
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded text-xs font-medium bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300">
      {label}
    </span>
  );
}

function PipelinePill({ status }: { status: EstadoInterno }) {
  if (!status) {
    return (
      <span className="px-2 py-0.5 rounded-full text-xs font-medium text-slate-400 dark:text-slate-500">
        Sin estado
      </span>
    );
  }
  if (status === 'A cotizar') {
    return (
      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-blue-600 text-white">
        A cotizar
      </span>
    );
  }
  if (status === 'En análisis') {
    return (
      <span className="px-2 py-0.5 rounded-full text-xs font-semibold border border-blue-500 text-blue-600 dark:text-blue-400">
        En análisis
      </span>
    );
  }
  if (status === 'Presentada') {
    return (
      <span className="px-2 py-0.5 rounded-full text-xs font-bold bg-emerald-600 text-white">
        Presentada
      </span>
    );
  }
  if (status === 'Descartada') {
    return (
      <span className="px-2 py-0.5 rounded-full text-xs font-medium text-slate-400 line-through">
        Descartada
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-full text-xs font-medium bg-slate-200/70 text-slate-700 dark:bg-slate-800 dark:text-slate-300">
      Nuevo
    </span>
  );
}

const VENTANA_PUBLICACION_DIAS = 7;

/** Fecha de publicación de la planilla en formato DD/MM/AAAA. */
function parseFechaDdMmAaaa(raw: string | undefined | null): number | null {
  if (!raw) return null;
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(raw.trim());
  if (!m) return null;
  const dia = Number(m[1]);
  const mes = Number(m[2]);
  const anio = Number(m[3]);
  if (!dia || !mes || !anio) return null;
  return Date.UTC(anio, mes - 1, dia);
}

/** true si el proceso se publicó dentro de la ventana de "nuevas". */
function esPublicadaEnVentana(t: TenderProcess, nowMs: number): boolean {
  if (!nowMs) return false;
  const publicada = parseFechaDdMmAaaa(t.fechaPublicacion);
  if (publicada === null) return false;
  return nowMs - publicada <= VENTANA_PUBLICACION_DIAS * 86_400_000;
}
