/**
 * Maintenance gate — the "coming soon" curtain in front of the live site.
 *
 * One module, compiled into all four frontends, so the curtain cannot be up on
 * the storefront and down on /admin by accident.
 *
 * How it behaves, per app build:
 *
 *   VITE_MAINTENANCE_MODE=false   nothing happens, app boots normally
 *   VITE_MAINTENANCE_MODE=true    visitors get the maintenance page; anyone
 *                                 arriving with ?key=<VITE_MAINTENANCE_KEY>
 *                                 gets the real site
 *
 * The key is remembered in localStorage once it has been used, so the bypass
 * survives a refresh, a deep link and in-app navigation — without it the key
 * would have to be re-appended to every URL, and React Router strips the query
 * on the first navigation anyway.
 *
 * This is a soft curtain, not security. The build is still fully downloadable
 * and the API is open; it only stops a visitor from seeing an unfinished UI.
 * Never use it to hide something that must actually be protected.
 */

const BYPASS_STORAGE_KEY = 'svv.maintenance.bypass';
const QUERY_PARAM = 'key';

function readEnv(name: string): string {
  const value = (import.meta.env as Record<string, unknown>)[name];
  return typeof value === 'string' ? value.trim() : '';
}

function isEnabled(): boolean {
  return readEnv('VITE_MAINTENANCE_MODE').toLowerCase() === 'true';
}

/** Private browsing and some in-app webviews throw on storage access. */
function safeStorage(): Storage | null {
  try {
    const probe = '__svv_probe__';
    window.localStorage.setItem(probe, '1');
    window.localStorage.removeItem(probe);
    return window.localStorage;
  } catch {
    return null;
  }
}

function hasStoredBypass(expected: string): boolean {
  return safeStorage()?.getItem(BYPASS_STORAGE_KEY) === expected;
}

function storeBypass(key: string): void {
  safeStorage()?.setItem(BYPASS_STORAGE_KEY, key);
}

/**
 * Take the key out of the address bar once it has been accepted, so a shared
 * screenshot or a pasted link does not carry it any further than it must.
 */
function stripKeyFromUrl(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has(QUERY_PARAM)) return;
  url.searchParams.delete(QUERY_PARAM);
  const search = url.searchParams.toString();
  window.history.replaceState(
    null,
    '',
    `${url.pathname}${search ? `?${search}` : ''}${url.hash}`,
  );
}

/** Clear the remembered bypass — ?key=out — for testing the curtain itself. */
function handleOptOut(): boolean {
  const requested = new URL(window.location.href).searchParams.get(QUERY_PARAM);
  if (requested !== 'out') return false;
  safeStorage()?.removeItem(BYPASS_STORAGE_KEY);
  stripKeyFromUrl();
  return true;
}

/**
 * Call this FIRST in main.tsx, before creating the React root or registering a
 * service worker.
 *
 * Returns true when the app should boot as normal, false when the maintenance
 * page has been rendered instead — in which case return from main() and do
 * nothing else, so no push prompt, sync loop or API call runs behind a page
 * that is meant to look like a site that is not live yet.
 */
export function passesMaintenanceGate(): boolean {
  if (!isEnabled()) return true;

  const expected = readEnv('VITE_MAINTENANCE_KEY');
  const optedOut = handleOptOut();

  if (expected && !optedOut) {
    const supplied = new URL(window.location.href).searchParams.get(QUERY_PARAM);
    if (supplied === expected) {
      storeBypass(expected);
      stripKeyFromUrl();
      return true;
    }
    if (hasStoredBypass(expected)) return true;
  }

  renderMaintenancePage();
  return false;
}

/**
 * Plain DOM, no React, no antd, no fonts from the network.
 *
 * The curtain has to appear even when the rest of the bundle is broken — that
 * is half of why it exists during a deploy — so it depends on nothing.
 */
function renderMaintenancePage(): void {
  const brand = '#059669';
  document.title = 'Coming soon — SVV Balaji Food & Beverages';

  const host = document.getElementById('root') ?? document.body;
  host.innerHTML = `
    <div class="svv-maint">
      <div class="svv-maint__card" role="status" aria-live="polite">
        <div class="svv-maint__mark" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="34" height="34" fill="none" stroke="#fff"
               stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.48 19 2c1 2 2 4.18 2 8 0 5.5-4.78 10-10 10Z" />
            <path d="M2 21c0-3 1.85-5.36 5.08-6C9.5 14.52 12 13 13 12" />
          </svg>
        </div>

        <p class="svv-maint__eyebrow">SVV Balaji Food &amp; Beverages</p>
        <h1 class="svv-maint__title">We're putting the finishing touches on</h1>
        <p class="svv-maint__body">
          Our farm-to-customer platform is almost ready. The site is briefly
          unavailable while we complete the setup — please check back shortly.
        </p>

        <div class="svv-maint__dots" aria-hidden="true">
          <span></span><span></span><span></span>
        </div>

        <p class="svv-maint__foot">Thank you for your patience.</p>
      </div>
    </div>

    <style>
      .svv-maint {
        position: fixed; inset: 0; display: flex; align-items: center; justify-content: center;
        padding: 24px; box-sizing: border-box; overflow: auto;
        background:
          radial-gradient(1100px 520px at 50% -10%, #d1fae5 0%, rgba(209,250,229,0) 70%),
          #fafaf9;
        font-family: -apple-system, BlinkMacSystemFont, 'Inter', 'Segoe UI', Roboto, sans-serif;
        color: #1c1917;
      }
      .svv-maint__card {
        width: 100%; max-width: 480px; text-align: center;
        background: #fff; border: 1px solid #e7e5e4; border-radius: 20px;
        padding: 40px 28px 32px;
        box-shadow: 0 18px 50px -24px rgba(5, 70, 50, 0.28);
      }
      .svv-maint__mark {
        width: 62px; height: 62px; margin: 0 auto 22px; border-radius: 18px;
        display: flex; align-items: center; justify-content: center;
        background: linear-gradient(140deg, #10b981, ${brand});
        box-shadow: 0 10px 24px -12px rgba(5, 150, 105, 0.7);
      }
      .svv-maint__eyebrow {
        margin: 0 0 10px; font-size: 11.5px; font-weight: 600; letter-spacing: 0.12em;
        text-transform: uppercase; color: ${brand};
      }
      .svv-maint__title {
        margin: 0 0 12px; font-size: 23px; line-height: 1.3; font-weight: 650;
        letter-spacing: -0.015em;
      }
      .svv-maint__body {
        margin: 0; font-size: 14.5px; line-height: 1.65; color: #78716c;
      }
      .svv-maint__dots {
        display: flex; gap: 7px; justify-content: center; margin: 26px 0 22px;
      }
      .svv-maint__dots span {
        width: 7px; height: 7px; border-radius: 50%; background: ${brand};
        opacity: 0.25; animation: svv-maint-pulse 1.4s ease-in-out infinite;
      }
      .svv-maint__dots span:nth-child(2) { animation-delay: 0.2s; }
      .svv-maint__dots span:nth-child(3) { animation-delay: 0.4s; }
      @keyframes svv-maint-pulse {
        0%, 100% { opacity: 0.25; transform: translateY(0); }
        50%      { opacity: 1;    transform: translateY(-3px); }
      }
      .svv-maint__foot {
        margin: 0; padding-top: 18px; border-top: 1px solid #f5f5f4;
        font-size: 12.5px; color: #a8a29e;
      }
      @media (prefers-reduced-motion: reduce) {
        .svv-maint__dots span { animation: none; opacity: 0.45; }
      }
    </style>
  `;
}
