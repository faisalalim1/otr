import { createRootRoute, createRoute, createRouter, Link, Outlet, redirect, useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { readSession, useAuth, isStaff } from './lib/auth.js';
import { setUnauthorizedHandler } from './lib/api.js';
import { LoginPage } from './pages/LoginPage.js';
import { OrdersPage } from './pages/customer/OrdersPage.js';
import { OrderDetailPage } from './pages/customer/OrderDetailPage.js';
import { CreateReturnPage } from './pages/customer/CreateReturnPage.js';
import { ReturnsPage } from './pages/customer/ReturnsPage.js';
import { ReturnDetailPage } from './pages/customer/ReturnDetailPage.js';
import { AdminReturnsPage } from './pages/admin/AdminReturnsPage.js';
import { AdminReturnPage } from './pages/admin/AdminReturnPage.js';
import { AdminOrderPage, AdminOrdersPage } from './pages/admin/AdminOrdersPages.js';
import { AdminRefundPage, AdminRefundsPage } from './pages/admin/AdminRefundsPages.js';
import { AdminToolsPage } from './pages/admin/AdminToolsPage.js';
import { AdminDashboardPage } from './pages/admin/AdminDashboardPage.js';
import { TrackPage } from './pages/TrackPage.js';
import { SignupPage } from './pages/SignupPage.js';
import { CheckoutPage, ShopPage } from './pages/customer/ShopPages.js';
import { AdminProductsPage } from './pages/admin/AdminProductsPage.js';
import { useCart } from './lib/cart.js';

const rootRoute = createRootRoute({
  component: Outlet,
  notFoundComponent: () => (
    <main className="content">
      <h1>Page not found</h1>
      <p><Link to="/">Go to the start page</Link></p>
    </main>
  ),
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/login',
  beforeLoad: () => {
    const s = readSession();
    if (s) throw redirect({ to: isStaff(s.user) ? '/admin' : '/orders' });
  },
  component: LoginPage,
});

/** Signed-in layout. Customers get a top bar; staff get a left rail. */
const shell = createRoute({
  getParentRoute: () => rootRoute,
  id: 'shell',
  beforeLoad: ({ location }) => {
    const s = readSession();
    if (!s) throw redirect({ to: '/login' });
    const staffArea = location.pathname.startsWith('/admin');
    if (staffArea && !isStaff(s.user)) throw redirect({ to: '/orders' });
    if (!staffArea && isStaff(s.user)) throw redirect({ to: '/admin' });
  },
  component: Shell,
});

function Shell() {
  const { session, signOut, can } = useAuth();
  const cart = useCart();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const logout = () => {
    signOut();
    qc.clear();
    void navigate({ to: '/login' });
  };
  useEffect(() => {
    setUnauthorizedHandler(logout);
  });
  if (!session) return null;
  const staff = isStaff(session.user);

  if (!staff) {
    return (
      <div className="app">
        <a href="#main" className="skip">Skip to content</a>
        <header className="topbar">
          <Link to="/orders" className="brand">Orders &amp; Returns</Link>
          <nav aria-label="Main">
            <Link to="/shop" activeProps={{ 'aria-current': 'page' }}>Shop</Link>
            <Link to="/orders" activeProps={{ 'aria-current': 'page' }}>My orders</Link>
            <Link to="/returns" activeProps={{ 'aria-current': 'page' }}>My returns</Link>
          </nav>
          <div className="who">
            <Link to="/checkout" className="cart-link" aria-label={`Cart, ${cart.count} ${cart.count === 1 ? 'item' : 'items'}`}>Cart{cart.count > 0 && <span className="tab-count has-work">{cart.count}</span>}</Link>
            <span className="small muted">{session.user.name}</span>
            <button className="linklike small" onClick={logout}>Sign out</button>
          </div>
        </header>
        <main id="main" className="content">
          <Outlet />
        </main>
      </div>
    );
  }

  return (
    <div className="app staff">
      <a href="#main" className="skip">Skip to content</a>
      <nav className="rail" aria-label="Staff">
        <Link to="/admin" className="brand">Returns desk</Link>
        <ul>
          <li><Link to="/admin" activeOptions={{ exact: true }} activeProps={{ 'aria-current': 'page' }}>Overview</Link></li>
          <li><Link to="/admin/returns" activeProps={{ 'aria-current': 'page' }}>Returns</Link></li>
          {can('orders.read.any') && <li><Link to="/admin/orders" activeProps={{ 'aria-current': 'page' }}>Orders</Link></li>}
          {can('refunds.read') && <li><Link to="/admin/refunds" activeProps={{ 'aria-current': 'page' }}>Refunds</Link></li>}
          {can('orders.read.any') && <li><Link to="/admin/products" activeProps={{ 'aria-current': 'page' }}>Products</Link></li>}
          <li><Link to="/admin/tools" activeProps={{ 'aria-current': 'page' }}>Tools</Link></li>
        </ul>
        <div className="who">
          <span className="small">{session.user.name}</span>
          <button className="linklike small" onClick={logout}>Sign out</button>
        </div>
      </nav>
      <main id="main" className="content content-wide">
        <Outlet />
      </main>
    </div>
  );
}

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/',
  beforeLoad: () => {
    const s = readSession();
    throw redirect({ to: !s ? '/login' : isStaff(s.user) ? '/admin' : '/orders' });
  },
});

const ordersR = createRoute({ getParentRoute: () => shell, path: '/orders', component: OrdersPage });
const orderR = createRoute({ getParentRoute: () => shell, path: '/orders/$orderNo', component: OrderDetailPage });
const createReturnR = createRoute({ getParentRoute: () => shell, path: '/orders/$orderNo/return', component: CreateReturnPage });
const returnsR = createRoute({ getParentRoute: () => shell, path: '/returns', component: ReturnsPage });
const returnR = createRoute({ getParentRoute: () => shell, path: '/returns/$returnNo', component: ReturnDetailPage });
/** Public: track an order with its number and email, no sign-in. */
const trackRoute = createRoute({ getParentRoute: () => rootRoute, path: '/track', component: TrackPage });
/** Public: customer sign-up. Someone already signed in goes straight to their home. */
const signupRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: '/signup',
  beforeLoad: () => {
    const s = readSession();
    if (s) throw redirect({ to: isStaff(s.user) ? '/admin' : '/shop' });
  },
  component: SignupPage,
});
const shopR = createRoute({ getParentRoute: () => shell, path: '/shop', component: ShopPage });
const checkoutR = createRoute({ getParentRoute: () => shell, path: '/checkout', component: CheckoutPage });
const aProductsR = createRoute({ getParentRoute: () => shell, path: '/admin/products', component: AdminProductsPage });
const aHomeR = createRoute({ getParentRoute: () => shell, path: '/admin', component: AdminDashboardPage });
const aReturnsR = createRoute({
  getParentRoute: () => shell,
  path: '/admin/returns',
  component: AdminReturnsPage,
  // ?queue=review opens a queue tab directly (the overview cards link here).
  validateSearch: (s: Record<string, unknown>): { queue?: string } => (typeof s.queue === 'string' ? { queue: s.queue } : {}),
});
const aReturnR = createRoute({ getParentRoute: () => shell, path: '/admin/returns/$returnNo', component: AdminReturnPage });
const aOrdersR = createRoute({ getParentRoute: () => shell, path: '/admin/orders', component: AdminOrdersPage });
const aOrderR = createRoute({ getParentRoute: () => shell, path: '/admin/orders/$orderNo', component: AdminOrderPage });
const aRefundsR = createRoute({ getParentRoute: () => shell, path: '/admin/refunds', component: AdminRefundsPage });
const aRefundR = createRoute({ getParentRoute: () => shell, path: '/admin/refunds/$refundNo', component: AdminRefundPage });
const aToolsR = createRoute({ getParentRoute: () => shell, path: '/admin/tools', component: AdminToolsPage });

const routeTree = rootRoute.addChildren([
  loginRoute,
  trackRoute,
  signupRoute,
  indexRoute,
  shell.addChildren([aHomeR, aProductsR, shopR, checkoutR, ordersR, orderR, createReturnR, returnsR, returnR, aReturnsR, aReturnR, aOrdersR, aOrderR, aRefundsR, aRefundR, aToolsR]),
]);

export const router = createRouter({ routeTree, defaultPreload: 'intent' });

declare module '@tanstack/react-router' {
  interface Register {
    router: typeof router;
  }
}
