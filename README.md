# Godeo Inventory

Gestión de inventario para Godeo Jaén (única sede activa; Pozoblanco, Fuerteventura y Gran Capitán quedan en espera): productos y categorías, movimientos de stock, solicitudes, proveedores, recetas e informes.

## Arquitectura

- `client/` — React + Vite + Tailwind, PWA. Se despliega en GitHub Pages (`.github/workflows/deploy.yml`) con base `/godeo-inventory/`. Habla con la API propia (`client/src/services/api.js`, configurable con `VITE_API_URL`).
- `cloudflare/` — API en Cloudflare Workers (`worker.js`) + base de datos D1 (`schema.sql`), en el plan gratuito. Login con contraseña cifrada (PBKDF2) y sesiones JWT; permisos por rol y sede impuestos en el servidor; la sede activa es Jaén.
- `server/` — Express + SQLite **legacy**. No se despliega; se mantiene solo como referencia hasta retirarlo.

La API desplegada vive en https://godeo-inventory-api.lcteban.workers.dev (`/health` para comprobarla).

## Desarrollo local

```bash
cd client
npm install
npm run dev
```

Para compilar: `npm run build`.

## Seguridad

- Las contraseñas se guardan cifradas y nunca se comparan en el navegador.
- Sin sesión válida la API no devuelve datos; un empleado solo accede a su sede y el precio solo lo ve el ADMIN.
- No añadas secretos ni contraseñas al repositorio: los secretos del Worker (`JWT_SECRET`, `SETUP_CODE`) viven en Cloudflare.
- El antiguo proyecto de Supabase quedó abandonado; cualquier credencial que haya estado versionada debe considerarse comprometida y rotarse si se reutiliza en otro sitio.
