# Godeo Inventory

Gestión de inventario para los restaurantes Godeo (Pozoblanco, Fuerteventura y Gran Capitán): productos y categorías, movimientos de stock, transferencias entre restaurantes, solicitudes, proveedores, recetas e informes.

## Arquitectura

- `client/` — React + Vite + Tailwind, PWA. Es lo que se despliega en GitHub Pages (`.github/workflows/deploy.yml`) con base `/godeo-inventory/`. Habla directamente con la API REST de Supabase (`client/src/services/api.js`).
- `server/` — Express + SQLite **legacy**, anterior a Supabase. No se despliega y su esquema ya no coincide con el del cliente; se mantiene solo como referencia hasta retirarlo.

## Desarrollo local

```bash
cd client
cp .env.example .env   # rellena tus valores de Firebase
npm install
npm run dev
```

Para compilar: `npm run build`.

El servidor legacy, si se quiere probar, exige variables de entorno (sin valores por defecto en el código):

```bash
cd server
JWT_SECRET=<secreto-largo> SEED_PASSWORD=<contraseña-inicial> npm install
JWT_SECRET=<secreto-largo> npm start
```

## Seguridad: trabajo pendiente conocido

La autenticación actual se comprueba en el navegador contra la tabla `users` y todas las peticiones a Supabase viajan como usuario anónimo, así que las políticas RLS no pueden cerrarse sin romper la app. Antes de reactivar el proyecto de Supabase hay que migrar a Supabase Auth, activar RLS por restaurante y rol, y rotar cualquier credencial que haya estado versionada. No añadas secretos ni contraseñas al repositorio: usa variables de entorno y secretos de GitHub Actions.
