import axios from 'axios';

const API_ORIGIN = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

let accessToken = null;
let csrfToken = null;
let refreshPromise = null;
let authListeners = new Set();

export function subscribeAuthEvents(listener) {
  authListeners.add(listener);
  return () => authListeners.delete(listener);
}

function emitAuthEvent(event) {
  authListeners.forEach((fn) => {
    try {
      fn(event);
    } catch {
      // ignore listener errors
    }
  });
}

function readCsrfCookie() {
  if (typeof document === 'undefined' || !document.cookie) return null;
  for (const part of document.cookie.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    if (key === 'cc_csrf_token') {
      return decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return null;
}

export function setInMemoryAuth({ access = null, csrf = null } = {}) {
  if (access !== undefined) accessToken = access;
  if (csrf !== undefined) csrfToken = csrf;
}

export function clearInMemoryAuth() {
  accessToken = null;
  csrfToken = null;
}

export function hasInMemoryAccessToken() {
  return Boolean(accessToken);
}

const platformClient = axios.create({
  baseURL: `${API_ORIGIN}/api/platform`,
  withCredentials: true,
  timeout: 20000,
  headers: {
    'Content-Type': 'application/json',
  },
});

platformClient.interceptors.request.use((config) => {
  const next = { ...config, headers: { ...config.headers } };
  if (accessToken && !next.headers.Authorization && !next.skipAuthHeader) {
    next.headers.Authorization = `Bearer ${accessToken}`;
  }
  const method = String(next.method || 'get').toUpperCase();
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method)) {
    const csrf = csrfToken || readCsrfCookie();
    if (csrf) {
      next.headers['X-CSRF-Token'] = csrf;
    }
  }
  return next;
});

const NO_REFRESH_PATHS = [
  '/auth/login',
  '/auth/refresh',
  '/auth/logout',
  '/auth/mfa/enroll/start',
  '/auth/mfa/enroll/confirm',
  '/auth/mfa/verify',
  '/auth/mfa/recovery',
];

export async function bootstrapCsrfToken() {
  const localCsrf = csrfToken || readCsrfCookie();
  if (localCsrf) {
    return { hasSession: true, csrfToken: localCsrf };
  }
  const res = await axios.get(`${API_ORIGIN}/api/platform/auth/csrf`, {
    withCredentials: true,
    timeout: 10000,
  });
  const data = res?.data || {};
  if (data.hasSession && data.csrfToken) {
    setInMemoryAuth({ csrf: data.csrfToken });
    return { hasSession: true, csrfToken: data.csrfToken };
  }
  return { hasSession: false, csrfToken: null };
}

export async function performSilentRefresh() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = (async () => {
    let csrf = csrfToken || readCsrfCookie();
    if (!csrf) {
      const boot = await bootstrapCsrfToken();
      if (!boot.hasSession || !boot.csrfToken) {
        const noSessionErr = new Error('No active Command Center session.');
        noSessionErr.code = 'NO_PLATFORM_SESSION';
        throw noSessionErr;
      }
      csrf = boot.csrfToken;
    }
    const res = await axios.post(
      `${API_ORIGIN}/api/platform/auth/refresh`,
      {},
      {
        withCredentials: true,
        timeout: 15000,
        headers: {
          'Content-Type': 'application/json',
          'X-CSRF-Token': csrf,
        },
      }
    );
    const data = res.data;
    setInMemoryAuth({ access: data.accessToken, csrf: data.csrfToken || readCsrfCookie() });
    return data;
  })().finally(() => {
    refreshPromise = null;
  });
  return refreshPromise;
}

platformClient.interceptors.response.use(
  (response) => {
    if (response?.data?.accessToken) {
      setInMemoryAuth({ access: response.data.accessToken });
    }
    if (response?.data?.csrfToken) {
      setInMemoryAuth({ csrf: response.data.csrfToken });
    }
    return response;
  },
  async (error) => {
    const status = error?.response?.status;
    const originalRequest = error?.config || {};
    const requestUrl = String(originalRequest.url || '');
    const isAuthSkip = NO_REFRESH_PATHS.some((p) => requestUrl.includes(p));

    if (status === 401 && !originalRequest._retried && !isAuthSkip) {
      originalRequest._retried = true;
      try {
        const refreshed = await performSilentRefresh();
        originalRequest.headers = {
          ...(originalRequest.headers || {}),
          Authorization: `Bearer ${refreshed.accessToken}`,
        };
        if (refreshed.csrfToken) {
          originalRequest.headers['X-CSRF-Token'] = refreshed.csrfToken;
        }
        return platformClient(originalRequest);
      } catch (refreshErr) {
        clearInMemoryAuth();
        emitAuthEvent({ type: 'SESSION_EXPIRED', message: refreshErr?.response?.data?.message || 'Session expired.' });
        return Promise.reject(error);
      }
    }

    if (status === 403 && error?.response?.data?.code === 'PLATFORM_MFA_REQUIRED') {
      emitAuthEvent({ type: 'MFA_REQUIRED', message: error.response.data.message });
    }
    return Promise.reject(error);
  }
);

export default platformClient;
