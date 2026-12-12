import { MutationCache, QueryCache, QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App as AntApp, ConfigProvider, message as staticMessage } from 'antd';
import enGB from 'antd/locale/en_GB';
import axios from 'axios';
import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { PageErrorBoundary, reloadForNewBuild } from './components/PageErrorBoundary';

// A code-split page (or its CSS) failed to load - almost always because a new
// deploy replaced it while this tab was open. Reload once to get the new build.
window.addEventListener('vite:preloadError', (event) => {
  if (reloadForNewBuild()) event.preventDefault();
});
import { apiErrorMessage } from './api/client';
import { CustomerAuthProvider } from './auth/CustomerAuthContext';
import { OrderLiveBridge } from './notifications/OrderLiveBridge';
import { PushBridge } from './notifications/PushBridge';
import { installNotificationSoundUnlock } from './notifications/notificationSound';
import { App } from './App';
import { CartProvider } from './cart/CartProvider';
import { LoyaltyProvider } from './loyalty/LoyaltyProvider';
import { theme } from './theme';
import './styles.css';
import { initAnalytics } from './firebase';
import { passesMaintenanceGate } from '@shared/maintenance/gate';


/**
 * A 401 is already handled by the API client, which refreshes the token and
 * retries, or clears the session. Surfacing it again would show an alarming
 * error for something the app recovered from on its own.
 */
function isHandledElsewhere(error: unknown): boolean {
  return axios.isAxiosError(error) && error.response?.status === 401;
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: false,
      refetchOnWindowFocus: false,
      /**
       * Longer than the staff apps' 30 seconds.
       *
       * A shopper browsing a catalogue is not watching live operational data —
       * a price or a stock figure that is two minutes old is fine, and refetching
       * on every navigation would make the shop feel slower than it is on a
       * rural connection. Screens that genuinely need freshness (checkout stock
       * check, order tracking) override this per query rather than the whole app
       * paying for them.
       */
      staleTime: 120_000,
      refetchOnReconnect: true,
    },
  },

  queryCache: new QueryCache({
    onError: (error, query) => {
      if (isHandledElsewhere(error)) return;
      if (query.state.data === undefined) return;
      staticMessage.error(apiErrorMessage(error, 'Could not refresh this'));
    },
  }),

  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (isHandledElsewhere(error)) return;
      if (mutation.options.onError) return;
      staticMessage.error(apiErrorMessage(error, 'That did not go through — please try again'));
    },
  }),
});

/**
 * Maintenance curtain. Must run before anything else boots: a push prompt or
 * an analytics ping from behind a "coming soon" page would be a lie.
 */
if (!passesMaintenanceGate()) {
  // The gate rendered the maintenance page. Nothing else starts.
} else {
installNotificationSoundUnlock();

ReactDOM.createRoot(document.getElementById('root') as HTMLElement).render(
  <React.StrictMode>
    <ConfigProvider theme={theme} locale={enGB}>
      <AntApp>
        <QueryClientProvider client={queryClient}>
          {/*
            No `basename`, unlike the other two apps.

            This build is served from the domain root (`base: '/'` in
            vite.config.ts), so routes are bare paths. Adding a basename here
            would break the printed QR URL, which is the one URL in this project
            that cannot be changed after the fact.

            CartProvider sits outside CustomerAuthProvider on purpose: the cart
            belongs to the browser, not to a session, and must survive signing
            in. See cart/CartProvider.tsx.
          */}
          <BrowserRouter>
            <CartProvider>
              <CustomerAuthProvider>
                <PushBridge />
                <OrderLiveBridge />
                <LoyaltyProvider>
                  <PageErrorBoundary resetKey="root">
                <App />
              </PageErrorBoundary>
                </LoyaltyProvider>
              </CustomerAuthProvider>
            </CartProvider>
          </BrowserRouter>
        </QueryClientProvider>
      </AntApp>
    </ConfigProvider>
  </React.StrictMode>,
);

void initAnalytics();
}
