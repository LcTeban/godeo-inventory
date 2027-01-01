import toast from 'react-hot-toast';

const API_URL = (import.meta.env.VITE_API_URL || 'https://godeo-inventory-api.lcteban.workers.dev')
  .replace(/\/+$/, '');

/**
 * Login contra la API propia (Cloudflare Worker).
 * Devuelve { token, user } o lanza Error con el mensaje del servidor.
 */
export const loginRequest = async (email, password) => {
  let response;
  try {
    response = await fetch(`${API_URL}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
  } catch (e) {
    throw new Error('Sin conexión a internet. Verifica tu red.');
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || 'Credenciales inválidas');
  }
  return data;
};

/**
 * Wrapper global para llamadas a la API de Godeo Inventory.
 * Mantiene la firma histórica apiCall(table, method, data, filters) y el
 * formato de filtros tipo PostgREST (eq., is.null, gte., select/order/limit),
 * que el endpoint genérico /api/:tabla de la API entiende.
 */
export const apiCall = async (table, method = 'GET', data = null, filters = {}) => {
  const token = localStorage.getItem('token');
  const headers = { 'Content-Type': 'application/json' };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  let url = `${API_URL}/api/${table}`;
  const queryParams = new URLSearchParams();

  if (method !== 'POST') {
    const special = new Set(['select', 'order', 'limit', 'period']);
    for (const [key, value] of Object.entries(filters)) {
      if (special.has(key) || value === undefined || value === null) continue;
      queryParams.append(key, value);
    }
    if (filters.select) queryParams.append('select', filters.select);
    if (filters.order) queryParams.append('order', filters.order);
    if (filters.limit) queryParams.append('limit', filters.limit);
    if (filters.period && filters.period !== 'all') {
      const now = new Date();
      let dateFilter = '';
      if (filters.period === 'week') dateFilter = new Date(now - 7 * 24 * 60 * 60 * 1000).toISOString();
      else if (filters.period === 'month') dateFilter = new Date(now - 30 * 24 * 60 * 60 * 1000).toISOString();
      else if (filters.period === 'year') dateFilter = new Date(now - 365 * 24 * 60 * 60 * 1000).toISOString();
      if (dateFilter) queryParams.append('created_at', `gte.${dateFilter}`);
    }
  }

  const queryString = queryParams.toString();
  if (queryString) url += `?${queryString}`;

  const config = { method, headers };
  if (data && (method === 'POST' || method === 'PUT' || method === 'PATCH')) {
    config.body = JSON.stringify(data);
  }

  try {
    const response = await fetch(url, config);

    if (response.status === 401) {
      localStorage.removeItem('token');
      localStorage.removeItem('user');
      localStorage.removeItem('selectedRestaurant');
      window.location.href = '/godeo-inventory/login';
      throw new Error('Sesión expirada. Inicia sesión nuevamente.');
    }

    if (response.status >= 500) {
      toast.error('Error del servidor. Intenta nuevamente más tarde.');
      throw new Error('Error interno del servidor');
    }

    if (!response.ok) {
      let errorMsg = 'Error desconocido';
      try {
        const err = await response.json();
        errorMsg = err.error || err.message || errorMsg;
      } catch (e) {}
      toast.error(errorMsg);
      throw new Error(errorMsg);
    }

    if (response.status === 204 || method === 'DELETE') return { success: true };
    try {
      return await response.json();
    } catch (e) {
      return { success: true };
    }
  } catch (error) {
    if (error.name === 'TypeError' && error.message === 'Failed to fetch') {
      toast.error('Sin conexión a internet. Verifica tu red.');
    } else if (
      !error.message.includes('Sesión expirada') &&
      !error.message.includes('Error interno')
    ) {
      // Los errores con mensaje del servidor ya mostraron su toast arriba;
      // solo avisamos de nuevo si no fue uno de esos.
      if (error.message === 'Error desconocido') toast.error('Error de conexión');
    }
    throw error;
  }
};
