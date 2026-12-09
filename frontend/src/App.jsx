import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { SocketProvider } from './context/SocketContext';
import Layout from './components/Layout';

import Login from './pages/Login';
// Admin
import AdminDashboard from './pages/admin/Dashboard';
import AdminOwners    from './pages/admin/Owners';
import AdminRoutes    from './pages/admin/Routes';
import AdminAreas     from './pages/admin/Areas';
import AdminReports   from './pages/admin/Reports';
import RidersReport   from './pages/admin/RidersReport';
import NetworkReport  from './pages/admin/NetworkReport';
import RiderPerformanceReport from './pages/admin/RiderPerformanceReport';
import ComplaintsReport from './pages/admin/ComplaintsReport';
import InsertsReport  from './pages/admin/InsertsReport';
// Owner
import OwnerDashboard from './pages/owner/Dashboard';
import OwnerRiders    from './pages/owner/Riders';
import OwnerComplaints from './pages/owner/Complaints';
import OwnerReports   from './pages/owner/Reports';
import OwnerInserts, { InsertList } from './pages/owner/Inserts';
import OwnerSorters   from './pages/owner/Sorters';
import SorterDashboard from './pages/sorter/Dashboard';
import PayoutsReport   from './pages/admin/PayoutsReport';
import { MyPay }       from './components/Payouts';
// Shared route pages (owner uses master's pages)
import MasterRoutes   from './pages/master/Routes';
import CreateRoute    from './pages/master/CreateRoute';
import RouteDetail    from './pages/master/RouteDetail';
// Rider
import RiderDashboard from './pages/rider/Dashboard';
import RiderNavigate  from './pages/rider/Navigate';
import RiderReports   from './pages/rider/Reports';

function Guard({ children, roles }) {
  const { user, loading } = useAuth();
  if (loading) return <div style={{ display:'flex', alignItems:'center', justifyContent:'center', height:'100%' }}><div className="spinner" /></div>;
  if (!user) return <Navigate to="/login" replace />;
  if (roles && !roles.includes(user.role)) {
    const dest = user.role==='admin' ? '/admin' : user.role==='route_owner' ? '/owner' : user.role==='sorter' ? '/sorter' : '/rider';
    return <Navigate to={dest} replace />;
  }
  return children;
}

function AppRoutes() {
  const { user } = useAuth();
  const home = user ? (user.role==='admin' ? '/admin' : user.role==='route_owner' ? '/owner' : user.role==='sorter' ? '/sorter' : '/rider') : '/login';
  return (
    <Routes>
      <Route path="/login" element={<Login />} />
      <Route path="/" element={<Navigate to={home} replace />} />

      {/* Admin */}
      <Route path="/admin"         element={<Guard roles={['admin']}><Layout><AdminDashboard /></Layout></Guard>} />
      <Route path="/admin/owners"  element={<Guard roles={['admin']}><Layout><AdminOwners /></Layout></Guard>} />
      <Route path="/admin/routes"  element={<Guard roles={['admin']}><Layout><AdminRoutes /></Layout></Guard>} />
      <Route path="/admin/areas"   element={<Guard roles={['admin']}><Layout><AdminAreas /></Layout></Guard>} />
      <Route path="/admin/reports"        element={<Guard roles={['admin']}><Layout><AdminReports /></Layout></Guard>} />
      <Route path="/admin/reports/riders" element={<Guard roles={['admin']}><Layout><RidersReport /></Layout></Guard>} />
      <Route path="/admin/reports/network" element={<Guard roles={['admin']}><Layout><NetworkReport /></Layout></Guard>} />
      <Route path="/admin/reports/rider-performance" element={<Guard roles={['admin']}><Layout><RiderPerformanceReport /></Layout></Guard>} />
      <Route path="/admin/reports/complaints" element={<Guard roles={['admin']}><Layout><ComplaintsReport /></Layout></Guard>} />
      <Route path="/admin/reports/inserts" element={<Guard roles={['admin']}><Layout><InsertsReport /></Layout></Guard>} />
      <Route path="/admin/reports/payouts" element={<Guard roles={['admin']}><Layout><PayoutsReport /></Layout></Guard>} />

      {/* Route Owner */}
      <Route path="/owner"                   element={<Guard roles={['route_owner']}><Layout><OwnerDashboard /></Layout></Guard>} />
      <Route path="/owner/riders"            element={<Guard roles={['route_owner']}><Layout><OwnerRiders /></Layout></Guard>} />
      <Route path="/owner/complaints"        element={<Guard roles={['route_owner']}><Layout><OwnerComplaints /></Layout></Guard>} />
      <Route path="/owner/reports/*"         element={<Guard roles={['route_owner']}><Layout><OwnerReports /></Layout></Guard>} />
      <Route path="/owner/sorters"           element={<Guard roles={['route_owner']}><Layout><OwnerSorters /></Layout></Guard>} />
      <Route path="/owner/inserts"           element={<Guard roles={['route_owner']}><Layout><OwnerInserts /></Layout></Guard>} />
      <Route path="/owner/inserts/:id"       element={<Guard roles={['route_owner']}><Layout><InsertList /></Layout></Guard>} />
      <Route path="/owner/routes"            element={<Guard roles={['route_owner']}><Layout><MasterRoutes base="/owner" /></Layout></Guard>} />
      <Route path="/owner/routes/new"        element={<Guard roles={['route_owner']}><Layout><CreateRoute base="/owner" /></Layout></Guard>} />
      <Route path="/owner/routes/:id"        element={<Guard roles={['route_owner']}><Layout><RouteDetail base="/owner" /></Layout></Guard>} />
      <Route path="/owner/routes/:id/edit"   element={<Guard roles={['route_owner']}><Layout><CreateRoute base="/owner" /></Layout></Guard>} />

      {/* Rider */}
      <Route path="/rider"                        element={<Guard roles={['rider']}><Layout><RiderDashboard /></Layout></Guard>} />
      <Route path="/rider/navigate/:routeId"      element={<Guard roles={['rider']}><Layout><RiderNavigate /></Layout></Guard>} />
      <Route path="/rider/reports/*"              element={<Guard roles={['rider']}><Layout><RiderReports /></Layout></Guard>} />
      <Route path="/rider/pay"                    element={<Guard roles={['rider']}><Layout><MyPay /></Layout></Guard>} />

      {/* Sorter (KAN-68) */}
      <Route path="/sorter"                       element={<Guard roles={['sorter']}><Layout><SorterDashboard /></Layout></Guard>} />
      <Route path="/sorter/pay"                   element={<Guard roles={['sorter']}><Layout><MyPay /></Layout></Guard>} />

      {/* anything else: back to the user's home (or the login page) */}
      <Route path="*" element={<Navigate to={home} replace />} />
    </Routes>
  );
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <SocketProvider>
          <AppRoutes />
        </SocketProvider>
      </AuthProvider>
    </BrowserRouter>
  );
}
