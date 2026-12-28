import type { Metadata } from 'next';
import Link from 'next/link';
import { ConexionPanel } from '@/components/ConexionPanel';

export const metadata: Metadata = {
  title: 'Conexión técnica · COMPR.AR Radar',
  description: 'Página interna de configuración del panel.',
  robots: { index: false, follow: false },
};

export default function SetupPage() {
  return (
    <div className="max-w-[1480px] mx-auto px-3 sm:px-6 py-4 sm:py-6 space-y-5">
      <header className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 shadow-xs">
        <div>
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-slate-900 dark:text-white">
            Conexión técnica del panel
          </h1>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            Página interna de configuración. No forma parte de la vista operativa.
          </p>
        </div>
        <Link
          href="/"
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-xs font-semibold bg-white dark:bg-slate-900 text-slate-600 dark:text-slate-300 border border-slate-200 dark:border-slate-800 hover:opacity-80 cursor-pointer"
        >
          Volver al panel
        </Link>
      </header>

      <ConexionPanel />
    </div>
  );
}
