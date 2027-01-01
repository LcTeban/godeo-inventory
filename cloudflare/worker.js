// Godeo Inventory API — Cloudflare Worker + D1
// Fundación: salud, login con PBKDF2 + JWT HS256, productos y movimientos
// con permisos por restaurante/rol impuestos en la API.

const enc = new TextEncoder();
const dec = new TextDecoder();

const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const b64urlDecode = (s) => {
  s = s.replace(/-/g, '+').replace(/_/g, '/');
  while (s.length % 4) s += '=';
  return Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
};

async function pbkdf2(password, salt, iterations = 100000) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations, hash: 'SHA-256' }, key, 256);
  return new Uint8Array(bits);
}

async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, 100000);
  return `pbkdf2$100000$${b64url(salt)}$${b64url(hash)}`;
}

async function verifyPassword(password, stored) {
  const [scheme, iter, saltB64, hashB64] = String(stored || '').split('$');
  if (scheme !== 'pbkdf2') return false;
  const actual = await pbkdf2(password, b64urlDecode(saltB64), parseInt(iter, 10));
  const expected = b64urlDecode(hashB64);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual[i] ^ expected[i];
  return diff === 0;
}

async function signJwt(payload, secret) {
  const header = b64url(enc.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const body = b64url(enc.encode(JSON.stringify(payload)));
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(`${header}.${body}`));
  return `${header}.${body}.${b64url(sig)}`;
}

async function verifyJwt(token, secret) {
  const parts = String(token || '').split('.');
  if (parts.length !== 3) return null;
  const key = await crypto.subtle.importKey(
    'raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['verify']);
  const ok = await crypto.subtle.verify(
    'HMAC', key, b64urlDecode(parts[2]), enc.encode(`${parts[0]}.${parts[1]}`));
  if (!ok) return null;
  const payload = JSON.parse(dec.decode(b64urlDecode(parts[1])));
  if (!payload.exp || payload.exp < Math.floor(Date.now() / 1000)) return null;
  return payload;
}

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'content-type, authorization',
};

const json = (data, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...CORS_HEADERS },
  });

// Tablas y columnas permitidas para el endpoint genérico /api/:tabla,
// compatible con la firma apiCall(tabla, método, datos, filtros) del cliente.
const TABLES = {
  users: ['id', 'email', 'name', 'role', 'restaurant', 'active', 'created_at'],
  categories: ['id', 'name', 'parent_id', 'restaurant', 'created_at'],
  suppliers: ['id', 'name', 'contact', 'phone', 'email', 'notes', 'created_at'],
  products: ['id', 'name', 'category_id', 'stock', 'unit', 'min_stock', 'expiry_date',
    'restaurant', 'image', 'barcode', 'price', 'supplier_id', 'created_at'],
  movements: ['id', 'type', 'quantity', 'reason', 'product_id', 'user_id', 'restaurant', 'created_at'],
  transfers: ['id', 'product_id', 'quantity', 'from_restaurant', 'to_restaurant',
    'user_id', 'reason', 'status', 'created_at', 'completed_at'],
  requests: ['id', 'product_name', 'quantity', 'unit', 'notes', 'status',
    'user_id', 'restaurant', 'created_at'],
  recipes: ['id', 'name', 'image', 'restaurant', 'created_at'],
  recipe_ingredients: ['id', 'recipe_id', 'product_id', 'quantity', 'unit'],
  notifications: ['id', 'user_id', 'title', 'body', 'icon', 'url', 'read', 'created_at'],
};
// Sede activa: solo Jaén. El resto queda en espera hasta nuevo aviso.
const ACTIVE_RESTAURANT = 'JAEN';

function parseFilters(searchParams, columns) {
  const clauses = [];
  const binds = [];
  for (const [key, raw] of searchParams.entries()) {
    if (['select', 'order', 'limit'].includes(key)) continue;
    if (key === 'or') {
      // or=(restaurant.eq.JAEN, restaurant.is.null)
      const inner = raw.replace(/^\(|\)$/g, '');
      const parts = [];
      for (const cond of inner.split(/,\s*(?=[a-z_]+\.)/)) {
        const m = cond.trim().match(/^([a-z_]+)\.(eq|is)\.(.+)$/);
        if (!m || !columns.includes(m[1])) continue;
        if (m[2] === 'is' && m[3] === 'null') parts.push(`${m[1]} IS NULL`);
        else { parts.push(`${m[1]} = ?`); binds.push(m[3]); }
      }
      if (parts.length) clauses.push(`(${parts.join(' OR ')})`);
      continue;
    }
    if (!columns.includes(key)) continue;
    const m = String(raw).match(/^(eq|neq|gt|gte|lt|lte|is|like)\.(.*)$/s);
    if (!m) { clauses.push(`${key} = ?`); binds.push(raw); continue; }
    const [, op, value] = m;
    if (op === 'is') clauses.push(value === 'null' ? `${key} IS NULL` : `${key} IS NOT NULL`);
    else {
      const sqlOp = { eq: '=', neq: '!=', gt: '>', gte: '>=', lt: '<', lte: '<=', like: 'LIKE' }[op];
      clauses.push(`${key} ${sqlOp} ?`);
      binds.push(value);
    }
  }
  return { clauses, binds };
}

async function enrichRows(env, table, rows) {
  // Relaciones anidadas que el cliente espera (antes las resolvía PostgREST).
  const need = {
    products: [['supplier_id', 'suppliers', 'suppliers', 'name'],
      ['category_id', 'categories', 'categories', 'name, parent_id']],
    movements: [['product_id', 'products', 'products', 'name, price, unit'],
      ['user_id', 'users', 'users', 'name']],
    transfers: [['product_id', 'products', 'products', 'name, unit, price'],
      ['user_id', 'users', 'users', 'name']],
    requests: [['user_id', 'users', 'users', 'name']],
    recipe_ingredients: [['product_id', 'products', 'products', 'name, unit, price, stock']],
  }[table];
  if (!need || !rows.length) return rows;
  for (const [fk, relTable, key, cols] of need) {
    const ids = [...new Set(rows.map((r) => r[fk]).filter((v) => v != null))];
    if (!ids.length) { rows.forEach((r) => { r[key] = null; }); continue; }
    const { results } = await env.DB.prepare(
      `SELECT id, ${cols} FROM ${relTable} WHERE id IN (${ids.map(() => '?').join(',')})`
    ).bind(...ids).all();
    const byId = Object.fromEntries(results.map((r) => [r.id, r]));
    rows.forEach((r) => { r[key] = byId[r[fk]] || null; });
  }
  return rows;
}

async function genericTable(request, env, user, table, url) {
  const columns = TABLES[table];
  if (!columns) return json({ error: 'Tabla no permitida' }, 404);
  const isAdmin = user.role === 'ADMIN';

  if (table === 'users' && !isAdmin) return json({ error: 'Solo administradores' }, 403);
  if (request.method !== 'GET' && !isAdmin) {
    const employeeWrites = {
      movements: ['POST'], requests: ['POST'], notifications: ['POST', 'PATCH'],
      products: ['PATCH'], transfers: ['PATCH'],
    };
    if (!(employeeWrites[table] || []).includes(request.method)) {
      return json({ error: 'Sin permiso para esta operación' }, 403);
    }
  }

  if (request.method === 'GET') {
    const { clauses, binds } = parseFilters(url.searchParams, columns);
    if (columns.includes('restaurant') && table !== 'categories') {
      clauses.push('restaurant = ?'); binds.push(ACTIVE_RESTAURANT);
    }
    if (table === 'categories') {
      clauses.push('(restaurant = ? OR restaurant IS NULL)'); binds.push(ACTIVE_RESTAURANT);
    }
    if (table === 'transfers') {
      clauses.push('(from_restaurant = ? OR to_restaurant = ?)');
      binds.push(ACTIVE_RESTAURANT, ACTIVE_RESTAURANT);
    }
    if (table === 'notifications' && !isAdmin) {
      clauses.push('user_id = ?'); binds.push(user.id);
    }
    let sql = `SELECT ${columns.join(', ')} FROM ${table}`;
    if (clauses.length) sql += ` WHERE ${clauses.join(' AND ')}`;
    const order = url.searchParams.get('order');
    const orderMatch = order && order.match(/^([a-z_]+)\.(asc|desc)$/);
    if (orderMatch && columns.includes(orderMatch[1])) {
      sql += ` ORDER BY ${orderMatch[1]} ${orderMatch[2].toUpperCase()}`;
    }
    const limit = parseInt(url.searchParams.get('limit') || '0', 10);
    if (limit > 0) sql += ` LIMIT ${Math.min(limit, 1000)}`;
    const { results } = await env.DB.prepare(sql).bind(...binds).all();
    let rows = await enrichRows(env, table, results);
    if (table === 'products' && !isAdmin) {
      rows = rows.map((p) => ({ ...p, price: undefined }));
    }
    return json(rows);
  }

  const body = await request.json().catch(() => ({}));
  const data = {};
  for (const col of columns) {
    if (col === 'id' || body[col] === undefined) continue;
    data[col] = typeof body[col] === 'boolean' ? (body[col] ? 1 : 0) : body[col];
  }
  if (columns.includes('restaurant') && table !== 'categories') {
    data.restaurant = ACTIVE_RESTAURANT;
  }
  if (table === 'categories' && data.restaurant) data.restaurant = ACTIVE_RESTAURANT;
  if (table === 'transfers') {
    if (data.from_restaurant) data.from_restaurant = ACTIVE_RESTAURANT;
    if (data.to_restaurant) data.to_restaurant = ACTIVE_RESTAURANT;
  }
  if (['movements', 'requests', 'notifications', 'transfers'].includes(table) && !isAdmin) {
    data.user_id = user.id;
  }
  if (table === 'products' && !isAdmin) {
    // Un empleado solo puede ajustar stock.
    for (const col of Object.keys(data)) if (col !== 'stock') delete data[col];
  }

  if (request.method === 'POST') {
    const cols = Object.keys(data);
    if (!cols.length) return json({ error: 'Sin datos' }, 400);
    const result = await env.DB.prepare(
      `INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`
    ).bind(...cols.map((c) => data[c])).run();
    const row = await env.DB.prepare(
      `SELECT ${columns.join(', ')} FROM ${table} WHERE id = ?`
    ).bind(result.meta.last_row_id).first();
    return json([row], 201);
  }

  const { clauses, binds } = parseFilters(url.searchParams, columns);
  if (!clauses.length) return json({ error: 'Filtro requerido' }, 400);
  if (table === 'notifications' && !isAdmin) {
    clauses.push('user_id = ?'); binds.push(user.id);
  }

  if (request.method === 'PATCH') {
    const cols = Object.keys(data);
    if (!cols.length) return json({ error: 'Sin datos' }, 400);
    await env.DB.prepare(
      `UPDATE ${table} SET ${cols.map((c) => `${c} = ?`).join(', ')} WHERE ${clauses.join(' AND ')}`
    ).bind(...cols.map((c) => data[c]), ...binds).run();
    const { results } = await env.DB.prepare(
      `SELECT ${columns.join(', ')} FROM ${table} WHERE ${clauses.join(' AND ')}`
    ).bind(...binds).all();
    return json(results);
  }

  if (request.method === 'DELETE') {
    await env.DB.prepare(
      `DELETE FROM ${table} WHERE ${clauses.join(' AND ')}`
    ).bind(...binds).run();
    return json({ success: true });
  }

  return json({ error: 'Método no permitido' }, 405);
}

async function requireUser(request, env) {
  const auth = request.headers.get('authorization') || '';
  const payload = await verifyJwt(auth.replace(/^Bearer\s+/i, ''), env.JWT_SECRET);
  if (!payload) return null;
  const user = await env.DB.prepare(
    'SELECT id, email, name, role, restaurant FROM users WHERE id = ? AND active = 1'
  ).bind(payload.sub).first();
  return user || null;
}

const canAccess = (user, restaurant) =>
  user.role === 'ADMIN' || user.restaurant === restaurant;

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';

    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    if (path === '/health') {
      const row = await env.DB.prepare(
        "SELECT count(*) AS tables FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
      ).first();
      return json({ ok: true, service: 'godeo-inventory-api', tables: row.tables });
    }

    if (path === '/auth/login' && request.method === 'POST') {
      const { email, password } = await request.json().catch(() => ({}));
      if (!email || !password) return json({ error: 'Email y contraseña requeridos' }, 400);
      const user = await env.DB.prepare(
        'SELECT * FROM users WHERE lower(email) = lower(?) AND active = 1'
      ).bind(email).first();
      if (!user || !(await verifyPassword(password, user.password_hash))) {
        return json({ error: 'Credenciales inválidas' }, 401);
      }
      const exp = Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7;
      const token = await signJwt({ sub: user.id, exp }, env.JWT_SECRET);
      return json({
        token,
        user: { id: user.id, email: user.email, name: user.name, role: user.role, restaurant: user.restaurant },
      });
    }

    // Alta del primer administrador: solo funciona mientras no exista ningún
    // usuario y exige el código de instalación. La contraseña la escribe el
    // propio usuario en esta página; nunca pasa por el chat.
    if (path === '/setup-admin' && request.method === 'GET') {
      const html = `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Godeo Inventory — Crear administrador</title>
<style>body{font-family:system-ui,sans-serif;margin:2rem auto;max-width:26rem;padding:0 1rem}
label{display:block;margin:.9rem 0 .3rem;font-weight:600}input,select{width:100%;padding:.6rem;font-size:1rem;box-sizing:border-box}
button{margin-top:1.2rem;width:100%;padding:.8rem;font-size:1rem}#msg{margin-top:1rem}</style></head>
<body><h1>Crear administrador</h1>
<p>Esta página solo funciona una vez, para crear el primer usuario.</p>
<label>Nombre</label><input id="name" value="Estevan" autocomplete="name">
<label>Email</label><input id="email" type="email" autocomplete="email">
<label>Sede</label><select id="restaurant">
<option value="JAEN" selected>Jaén</option></select>
<label>Contraseña nueva</label><input id="password" type="password" autocomplete="new-password">
<label>Repite la contraseña</label><input id="password2" type="password" autocomplete="new-password">
<label>Código de instalación</label><input id="setupCode" autocomplete="off">
<button id="btn">Crear administrador</button><p id="msg"></p>
<script>
document.getElementById('btn').onclick = async () => {
  const msg = document.getElementById('msg');
  const v = (id) => document.getElementById(id).value.trim();
  if (v('password').length < 10) { msg.textContent = 'La contraseña debe tener al menos 10 caracteres.'; return; }
  if (v('password') !== v('password2')) { msg.textContent = 'Las contraseñas no coinciden.'; return; }
  msg.textContent = 'Creando…';
  const r = await fetch('/auth/setup-admin', { method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name: v('name'), email: v('email'), restaurant: v('restaurant'),
      password: v('password'), setupCode: v('setupCode') }) });
  const data = await r.json().catch(() => ({}));
  msg.textContent = r.ok ? '✅ Administrador creado. Ya puedes cerrar esta página y avisar a Coco.'
    : 'Error: ' + (data.error || r.status);
};
</script></body></html>`;
      return new Response(html, { headers: { 'content-type': 'text/html; charset=utf-8' } });
    }

    if (path === '/auth/setup-admin' && request.method === 'POST') {
      const { name, email, password, restaurant, setupCode } =
        await request.json().catch(() => ({}));
      if (!env.SETUP_CODE || setupCode !== env.SETUP_CODE) {
        return json({ error: 'Código de instalación incorrecto' }, 403);
      }
      const count = await env.DB.prepare('SELECT count(*) AS n FROM users').first();
      if (count.n > 0) return json({ error: 'Ya existe un usuario; instalación cerrada' }, 409);
      if (!name || !email || !String(email).includes('@')) {
        return json({ error: 'Nombre y email válidos requeridos' }, 400);
      }
      if (!password || password.length < 10) {
        return json({ error: 'La contraseña debe tener al menos 10 caracteres' }, 400);
      }
      if (restaurant !== 'JAEN') {
        return json({ error: 'Restaurante no válido' }, 400);
      }
      const passwordHash = await hashPassword(password);
      const result = await env.DB.prepare(
        "INSERT INTO users (email, password_hash, name, role, restaurant) VALUES (?, ?, ?, 'ADMIN', ?)"
      ).bind(email.toLowerCase(), passwordHash, name, restaurant).run();
      return json({ id: result.meta.last_row_id, email: email.toLowerCase(), role: 'ADMIN' }, 201);
    }

    const user = await requireUser(request, env);
    if (!user) return json({ error: 'Token requerido o inválido' }, 401);

    if (path === '/me') return json({ user });

    if (path === '/products' && request.method === 'GET') {
      const restaurant = url.searchParams.get('restaurant') || user.restaurant;
      if (!canAccess(user, restaurant)) return json({ error: 'Sin acceso a ese restaurante' }, 403);
      const { results } = await env.DB.prepare(
        'SELECT * FROM products WHERE restaurant = ? ORDER BY name'
      ).bind(restaurant).all();
      // El precio solo lo ve el ADMIN.
      return json(results.map((p) => user.role === 'ADMIN' ? p : { ...p, price: undefined }));
    }

    if (path === '/movements' && request.method === 'POST') {
      const { productId, type, quantity, reason } = await request.json().catch(() => ({}));
      const qty = Number(quantity);
      if (!productId || !['entrada', 'salida', 'ajuste'].includes(type) || !(qty >= 0)) {
        return json({ error: 'Movimiento no válido' }, 400);
      }
      const product = await env.DB.prepare('SELECT * FROM products WHERE id = ?')
        .bind(productId).first();
      if (!product) return json({ error: 'Producto no encontrado' }, 404);
      if (!canAccess(user, product.restaurant)) {
        return json({ error: 'Producto de otro restaurante' }, 403);
      }
      const newStock = type === 'entrada' ? product.stock + qty
        : type === 'salida' ? product.stock - qty : qty;
      if (newStock < 0) return json({ error: 'Stock insuficiente' }, 400);
      const [, movement] = await env.DB.batch([
        env.DB.prepare('UPDATE products SET stock = ? WHERE id = ? AND stock = ?')
          .bind(newStock, productId, product.stock),
        env.DB.prepare(
          'INSERT INTO movements (type, quantity, reason, product_id, user_id, restaurant) VALUES (?, ?, ?, ?, ?, ?)'
        ).bind(type, qty, reason || null, productId, user.id, product.restaurant),
      ]);
      return json({ id: movement.meta.last_row_id, stock: newStock }, 201);
    }

    const tableMatch = path.match(/^\/api\/([a-z_]+)$/);
    if (tableMatch) return genericTable(request, env, user, tableMatch[1], url);

    return json({ error: 'Ruta no encontrada' }, 404);
  },
};
