import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  changeRequiredPassword,
  getMe,
  loginPlatform,
  logoutAllPlatform,
  logoutPlatform,
  mfaEnrollConfirm,
  mfaRecover,
  mfaVerify,
} from '../api/platformApi';
import {
  bootstrapCsrfToken,
  clearInMemoryAuth,
  performSilentRefresh,
  setInMemoryAuth,
  subscribeAuthEvents,
} from '../api/platformClient';

const AuthContext = createContext(null);

export function AuthProvider({ children }) {
  const [staff, setStaff] = useState(null);
  const [initializing, setInitializing] = useState(true);
  const [sessionNotice, setSessionNotice] = useState('');

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const boot = await bootstrapCsrfToken();
        if (!active || !boot?.hasSession) {
          if (active) {
            clearInMemoryAuth();
            setStaff(null);
          }
          return;
        }
        const refreshed = await performSilentRefresh();
        if (!active) return;
        setInMemoryAuth({ access: refreshed.accessToken, csrf: refreshed.csrfToken });
        const meRes = await getMe();
        if (active) setStaff(meRes.data.staff || refreshed.staff);
      } catch {
        if (active) {
          clearInMemoryAuth();
          setStaff(null);
        }
      } finally {
        if (active) setInitializing(false);
      }
    })();

    const unsubscribe = subscribeAuthEvents((ev) => {
      if (ev.type === 'SESSION_EXPIRED' || ev.type === 'MFA_REQUIRED') {
        clearInMemoryAuth();
        setStaff(null);
        setSessionNotice(ev.message || 'Your Command Center session has ended. Please sign in again.');
      }
    });

    return () => {
      active = false;
      unsubscribe();
    };
  }, []);

  const signIn = useCallback(async ({ email, password }) => {
    setSessionNotice('');
    const res = await loginPlatform({ email, password });
    const data = res.data;
    if (data.mfaRequired) {
      return { step: 'MFA_CHALLENGE', challengeToken: data.challengeToken, staffPreview: data.staff };
    }
    setInMemoryAuth({ access: data.accessToken, csrf: data.csrfToken });
    setStaff(data.staff);
    return { step: 'AUTHENTICATED', staff: data.staff };
  }, []);

  const verifyChallenge = useCallback(async ({ challengeToken, totpCode }) => {
    const res = await mfaVerify({ challengeToken, totpCode });
    const data = res.data;
    setInMemoryAuth({ access: data.accessToken, csrf: data.csrfToken });
    setStaff(data.staff);
    return data;
  }, []);

  const verifyRecovery = useCallback(async ({ challengeToken, recoveryCode }) => {
    const res = await mfaRecover({ challengeToken, recoveryCode });
    const data = res.data;
    setInMemoryAuth({ access: data.accessToken, csrf: data.csrfToken });
    setStaff(data.staff);
    return data;
  }, []);

  const confirmBootstrapEnrollment = useCallback(async ({ enrollmentToken, totpCode }) => {
    const res = await mfaEnrollConfirm({ enrollmentToken, totpCode });
    const data = res.data;
    if (data.accessToken) {
      setInMemoryAuth({ access: data.accessToken, csrf: data.csrfToken });
      setStaff(data.staff);
    }
    return data;
  }, []);

  const completeRequiredPasswordChange = useCallback(async ({ currentPassword, newPassword }) => {
    const res = await changeRequiredPassword({ currentPassword, newPassword });
    const data = res.data;
    setInMemoryAuth({ access: data.accessToken, csrf: data.csrfToken });
    setStaff(data.staff);
    return data;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await logoutPlatform();
    } catch {
      // Proceed with local clear even if cookie already expired
    } finally {
      clearInMemoryAuth();
      setStaff(null);
    }
  }, []);

  const signOutAll = useCallback(async () => {
    try {
      await logoutAllPlatform();
    } catch {
      // Proceed with local clear even if session already expired
    } finally {
      clearInMemoryAuth();
      setStaff(null);
    }
  }, []);

  const refreshProfile = useCallback(async () => {
    const res = await getMe();
    setStaff(res.data.staff);
    return res.data.staff;
  }, []);

  const permissionSet = useMemo(() => new Set(staff?.permissions || []), [staff]);
  const hasPermission = useCallback((perm) => permissionSet.has(perm), [permissionSet]);
  const hasAnyPermission = useCallback(
    (...perms) => perms.some((perm) => permissionSet.has(perm)),
    [permissionSet]
  );

  const value = useMemo(
    () => ({
      staff,
      initializing,
      sessionNotice,
      setSessionNotice,
      isAuthenticated: Boolean(staff),
      hasPermission,
      hasAnyPermission,
      signIn,
      verifyChallenge,
      verifyRecovery,
      confirmBootstrapEnrollment,
      completeRequiredPasswordChange,
      signOut,
      signOutAll,
      refreshProfile,
    }),
    [
      staff,
      initializing,
      sessionNotice,
      hasPermission,
      hasAnyPermission,
      signIn,
      verifyChallenge,
      verifyRecovery,
      confirmBootstrapEnrollment,
      completeRequiredPasswordChange,
      signOut,
      signOutAll,
      refreshProfile,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// eslint-disable-next-line react-refresh/only-export-components
export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
