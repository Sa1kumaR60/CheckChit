import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { getRole, getToken } from "../utils/authStorage";

const getSession = () => ({
  token: getToken(),
  role: getRole(),
});

function ProtectedRoute({ children, allowedRole, allowedRoles }) {
  const [session, setSession] = useState(getSession);

  useEffect(() => {
    const syncSession = () => setSession(getSession());

    window.addEventListener("auth-changed", syncSession);
    window.addEventListener("focus", syncSession);

    return () => {
      window.removeEventListener("auth-changed", syncSession);
      window.removeEventListener("focus", syncSession);
    };
  }, []);

  if (!session.token) {
    return <Navigate to="/" />;
  }

  const permitted = allowedRoles || (allowedRole ? [allowedRole] : null);
  if (permitted && !permitted.includes(session.role)) {
    return <Navigate to="/" />;
  }

  return children;
}

export default ProtectedRoute;
