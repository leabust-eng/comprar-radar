import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'COMPR.AR Radar · Panel de Licitaciones y Pliegos',
  description:
    'Panel operativo en Vercel conectado a Google Sheets e IA Agéntica para análisis y cotización de licitaciones públicas en comprar.gob.ar',
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="es">
      <body className="min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100 antialiased">
        {children}
      </body>
    </html>
  );
}
