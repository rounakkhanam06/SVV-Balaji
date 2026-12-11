import { Layout } from 'antd';
import { Suspense, useLayoutEffect } from 'react';
import { Outlet, useLocation, useNavigationType } from 'react-router-dom';
import { PageErrorBoundary } from '../components/PageErrorBoundary';
import { BottomNav } from './BottomNav';
import { DesktopFooter } from './DesktopFooter';
import { DesktopHeader } from './DesktopHeader';

import { useCustomerAuth } from '../auth/CustomerAuthContext';
import { PageSkeleton } from './PageSkeleton';
/**
 * Pages whose first element is a full-bleed coloured banner that should reach
 * the top edge. They skip the phone top gap (the white strip would sit above
 * the banner) and pad the banner for the notch themselves.
 */
const FULL_BLEED_ROUTES = ['/profile'];

/**
 * The shell frame every storefront page renders inside.
 *
 * Responsiveness architecture:
 * - Mobile (< 768px):
 *     Shows the app-style BottomNav on every page. `.store-content` pads
 *     itself by --store-bottom-nav (styles.css) so nothing hides behind it, and
 *     pages with their own fixed action bar (cart, checkout, product) sit that
 *     bar on top of it at `bottom: var(--store-bottom-nav)`.
 * - Desktop (>= 768px):
 *     Renders DesktopHeader (omni-search, brand, location, links, cart, ledger)
 *     and DesktopFooter (trust badges, multi-column categories, support).
 */
export function StoreShell() {
  const location = useLocation();
  const fullBleed = FULL_BLEED_ROUTES.includes(location.pathname);
  // Signed-in session still being restored: hold the page (a skeleton in its shape) so nobody
  // sees a guest view or consumer prices flash first. Guests have nothing to restore - no wait.
  const { initialising } = useCustomerAuth();

  // New page = start at the top. Without this the browser keeps the previous page's scroll
  // offset, so opening Cart or a product from low on a long page lands on the footer while the
  // new page (or its skeleton) sits above the fold. Back/forward (POP) keeps native restoration.
  const navType = useNavigationType();
  useLayoutEffect(() => {
    if (navType !== 'POP') window.scrollTo({ top: 0, left: 0, behavior: 'instant' as ScrollBehavior });
  }, [location.pathname, navType]);

  return (
    <Layout style={{ minHeight: '100dvh', background: '#fafaf9', display: 'flex', flexDirection: 'column' }}>
      {/* Desktop Top Header (Hidden on mobile) */}
      <DesktopHeader />

      {/* Phone-only fixed strip that gives every page the same breathing room at the top. */}
      {!fullBleed && <div className="store-top-gap" aria-hidden />}

      {/* Main Content Area */}
      <Layout.Content
        className={fullBleed ? 'store-content store-content--bleed' : 'store-content'}
        style={{ flex: '1 0 auto' }}
      >
        <PageErrorBoundary resetKey={location.pathname}>
          <Suspense fallback={<PageSkeleton />}>{initialising ? <PageSkeleton /> : <Outlet />}</Suspense>
        </PageErrorBoundary>
      </Layout.Content>

      {/* Mobile App Bottom Tab Bar — on every page (hidden on desktop) */}
      <BottomNav />

      {/* Desktop Rich Footer (Hidden on mobile) */}
      <DesktopFooter />
    </Layout>
  );
}
