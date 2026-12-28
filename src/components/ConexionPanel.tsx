import { Sparkles, Wrench } from 'lucide-react';

/**
 * Guía de conexión técnica (Vercel + Google Sheets + IA agéntica).
 * Vive fuera de la vista operativa: se muestra solo en /setup.
 */
export function ConexionPanel() {
  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 text-xs">
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Wrench className="w-4 h-4 text-blue-600" />
          <span>1. Variables de Entorno en Vercel</span>
        </div>
        <p className="text-slate-600 dark:text-slate-400">
          El panel ya es 100% compatible con las columnas actuales de tus hojas{' '}
          <code>Licitaciones</code> e <code>Items</code>. Para conectarlo en vivo en Vercel:
        </p>
        <ul className="list-disc pl-5 space-y-1.5 text-slate-600 dark:text-slate-400">
          <li>
            <code>GOOGLE_SHEETS_ID</code>: el ID de tu Google Sheet. Si la planilla tiene
            permiso de lectura por enlace, <strong>solo con esta variable</strong> el panel ya
            lee todas las filas en vivo.
          </li>
          <li>
            <code>GOOGLE_SERVICE_ACCOUNT_EMAIL</code> y <code>GOOGLE_PRIVATE_KEY</code>:
            activan lectura privada vía API v4 y <strong>escritura bidireccional</strong> en las
            pestañas humanas <code>Gestion_Interna</code> y <code>Cotizacion_Items</code>.
          </li>
          <li>
            <code>SYNC_WEBHOOK_SECRET</code>: clave para que tu IA agéntica invalide la caché
            ISR de Vercel apenas termine de subir nuevos pliegos al Sheet.
          </li>
        </ul>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
        <div className="flex items-center gap-2 text-sm font-bold">
          <Sparkles className="w-4 h-4 text-emerald-600" />
          <span>2. Webhook para tu IA Agéntica + Columnas Extra Sugeridas</span>
        </div>
        <p className="text-slate-600 dark:text-slate-400">
          Al final del flujo de tu IA agéntica (después de actualizar Google Sheets), hacé un{' '}
          <code>POST</code> a Vercel para refrescar el panel instantáneamente:
        </p>
        <pre className="p-3 rounded-lg bg-slate-950 text-slate-100 font-mono overflow-x-auto text-xs">
    {`curl -X POST https://tu-panel.vercel.app/api/revalidate \\
  -H "Authorization: Bearer $SYNC_WEBHOOK_SECRET"`}
        </pre>
        <p className="text-slate-600 dark:text-slate-400">
          <strong>Columnas opcionales que el panel ya reconoce automáticamente</strong> si tu IA
          las agrega en <code>Licitaciones</code> o <code>Items</code>:{' '}
          <code>Modalidad</code>, <code>Fin consultas</code>, <code>Visita de obra</code>,{' '}
          <code>Moneda</code>, <code>Presupuesto oficial</code>, <code>Lugar de entrega</code>,{' '}
          <code>Plazo de entrega</code>, <code>Garantía oferta</code>,{' '}
          <code>Requisitos técnicos</code> y <code>Observación particular pliego</code>.
        </p>
      </div>
    </div>
  );
}
