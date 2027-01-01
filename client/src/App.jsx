import { lazy, Suspense } from 'react';
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import { ThemeProvider } from './context/ThemeContext';
import PrivateRoute from './components/PrivateRoute';
import Layout from './components/Layout';
import Login from './pages/Login';

// Páginas cargadas bajo demanda: informes, inventario y demás arrastran
// librerías pesadas (xlsx, jspdf, recharts) que no deben ir en la carga inicial.
const Dashboard = lazy(() => import('./pages/Dashboard'));
const Inventory = lazy(() => import('./pages/Inventory'));
const Movements = lazy(() => import('./pages/Movements'));
const Transfers = lazy(() => import('./pages/Transfers'));
const Requests = lazy(() => import('./pages/Requests'));
const Reports = lazy(() => import('./pages/Reports'));
const Suppliers = lazy(() => import('./pages/Suppliers'));
const Recipes = lazy(() => import('./pages/Recipes'));
const Categories = lazy(() => import('./pages/Categories'));

const PageFallback = () => (
  <div className="flex items-center justify-center py-20 text-sm text-slate-500 dark:text-gray-400">
    Cargando…
  </div>
);

function App() {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter basename="/godeo-inventory">
          <Suspense fallback={<PageFallback />}>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/" element={<PrivateRoute><Layout /></PrivateRoute>}>
                <Route index element={<Navigate to="/dashboard" />} />
                <Route path="dashboard" element={<Dashboard />} />
                <Route path="inventory" element={<Inventory />} />
                <Route path="movements" element={<Movements />} />
                <Route path="transfers" element={<Transfers />} />
                <Route path="requests" element={<Requests />} />
                <Route path="reports" element={<Reports />} />
                <Route path="suppliers" element={<Suppliers />} />
                <Route path="recipes" element={<Recipes />} />
                <Route path="categories" element={<Categories />} />
              </Route>
            </Routes>
          </Suspense>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
}

export default App;
