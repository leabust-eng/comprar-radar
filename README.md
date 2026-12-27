# COMPR.AR Radar — Panel de Licitaciones (Next.js + Google Sheets + Vercel)

Panel operativo diseñado para desplegarse en **Vercel** (Fluid Compute + ISR + On-Demand Webhook) conectado a **Google Sheets**, alimentado por una **IA Agéntica** que releva procesos públicos de compras de materiales y servicios en [https://comprar.gob.ar](https://comprar.gob.ar/).

## Capacidades principales

- **Diccionario completo de variables COMPR.AR**: Cabecera administrativa (N° Proceso, Expediente EX-GDE, SAF/Organismo, UOC, Modalidad, Etapa, Alcance, Cotización, Adjudicación), cronograma oficial (`-03:00` Argentina), y variables extraídas por IA de Pliegos Particulares PDF (Presupuesto Oficial, Garantías de Mantenimiento/Cumplimiento, Lugar/Plazo de Entrega, Forma de Pago, Visita a Obra, Muestras, Anticipo, Multas).
- **Saneamiento de particularidades reales de COMPR.AR**:
  - **Filtro de "Rubros Sucios"**: Distingue `Rubro COMPR.AR` vs. `Rubro Real IA` + `% Match` para ocultar procesos mal categorizados (ej. anticuerpos monoclonales o medicamentos publicados bajo *Ferretería*).
  - **Parser SIBYS (`Objeto del gasto` + atributos técnicos)**: Desglosa `2.x` (Bienes de consumo), `3.x` (Servicios no personales) y `4.x` (Bienes de uso / Obra) y convierte descripciones `CLAVE: VALOR` en fichas legibles.
  - **Detector de Renglones Clonados SIBYS**: Alerta cuando un mismo código SIBYS se repite en múltiples renglones cuya variante (color, medida, destino) está en el PDF.
  - **Detector de Fechas Anómalas**: Aísla procesos "zombies" de COMPR.AR (ej. año `3015`) para no distorsionar métricas de urgencia.
- **Cotizador Interactivo y Escritura Bidireccional**:
  - Permite ingresar `Costo Unitario` + `% Margen` por renglón (ya que COMPR.AR oculta el precio estimado en la vista previa HTML), calcula subtotales/totales y exporta a CSV.
  - Guarda decisiones (`Estado Pipeline`, responsable, notas) y cotizaciones en pestañas separadas (`Gestion_Interna` y `Cotizacion_Items`) sin pisar las hojas escritas por la IA (`Licitaciones`, `Items`, `Anexos_y_Circulares`).

## Estructura de pestañas en Google Sheets

| Pestaña | Rol | Clave primaria / relación |
| :--- | :--- | :--- |
| `Licitaciones` | Escrita por IA Agéntica | `Nro Proceso` |
| `Items` | Escrita por IA Agéntica | `Nro Proceso` + `Renglon` |
| `Anexos_y_Circulares` | Escrita por IA Agéntica | `Nro Proceso` + `Nro Documento` |
| `Gestion_Interna` | Escrita desde el Panel | `Nro Proceso` |
| `Cotizacion_Items` | Escrita desde el Panel | `Nro Proceso` + `Renglon` |

> Si aún no configuraste variables de entorno, el panel inicia automáticamente en **Modo Demo Real** con los **35 procesos reales de COMPR.AR** de tu planilla base.

## Variables de entorno en Vercel

Copiá `.env.example` a `.env.local` en desarrollo o configuralas en **Vercel → Project Settings → Environment Variables**:

```bash
# ID de la planilla de Google Sheets (entre /d/ y /edit en la URL)
GOOGLE_SHEETS_ID=1AbCdEfGhIjKlMnOpQrStUvWxYz0123456789

# Opcional (Recomendado para lectura privada + escritura bidireccional en Gestion_Interna y Cotizacion_Items)
GOOGLE_SERVICE_ACCOUNT_EMAIL=comprar-radar-bot@tu-proyecto.iam.gserviceaccount.com
GOOGLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----\n"

# Secreto para que la IA Agéntica dispare POST /api/revalidate al terminar un barrido
SYNC_WEBHOOK_SECRET=tu_token_secreto_largo
```

- **Modo Lectura/Escritura (Service Account)**: Compartí la Google Sheet como **Editor** con el email `GOOGLE_SERVICE_ACCOUNT_EMAIL`.
- **Modo Lectura Pública Rápida (CSV)**: Si solo definís `GOOGLE_SHEETS_ID` y la hoja tiene permiso *"Cualquier persona con el enlace: Lector"*, el panel sincroniza automáticamente las pestañas vía CSV sin requerir credenciales GCP.

## Webhook para la IA Agéntica

Al finalizar la escritura en Google Sheets, tu agente puede refrescar instantáneamente la caché ISR de Vercel:

```bash
curl -X POST https://tu-panel.vercel.app/api/revalidate \
  -H "Authorization: Bearer $SYNC_WEBHOOK_SECRET"
```

## Comandos locales

```bash
npm install
npm run dev     # Servidor local en http://localhost:3000
npm run build   # Verificación de compilación de producción
```
