import { Link, NavLink, Outlet } from 'react-router-dom';
import { LayoutDashboard, Package, Users, KeyRound, LogOut } from 'lucide-react';
import { useAuth } from '../auth.jsx';

const ICON = { size: 18, strokeWidth: 1.75 };

export default function Layout() {
  const { user, logout } = useAuth();

  return (
    <div className="shell">
      <aside className="sidebar">
        <Link to="/inventory" className="brand" aria-label="Inventory home">
          <img src="/favicon.svg" alt="" width="34" height="34" className="brand-tile" />
          <span>Inventory</span>
        </Link>

        <nav>
          {user.role === 'admin' && (
            <NavLink to="/admin" end className="nav-link">
              <LayoutDashboard {...ICON} /> Dashboard
            </NavLink>
          )}
          <NavLink to="/inventory" className="nav-link">
            <Package {...ICON} /> Inventory
          </NavLink>
          {user.role === 'admin' && (
            <NavLink to="/admin/users" className="nav-link">
              <Users {...ICON} /> Users
            </NavLink>
          )}
        </nav>

        <div className="sidebar-foot">
          <div className="who">
            <strong>{user.name}</strong>
            <span>{user.is_demo ? 'demo session' : user.role}</span>
          </div>
          {!user.is_demo && (
            <Link to="/change-password" className="signout">
              <KeyRound size={16} strokeWidth={1.75} /> Change password
            </Link>
          )}
          <button className="signout" onClick={logout}>
            <LogOut size={16} strokeWidth={1.75} /> Sign out
          </button>
        </div>
      </aside>

      <main className="content">
        <Outlet />
      </main>
    </div>
  );
}