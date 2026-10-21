import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { getRole, getToken } from "../utils/authStorage";

const getSession = () => ({
  token: getToken(),
  role: getRole(),
});

function ProtectedRoute({ children, allowedRole }) {
  const [session, setSession] = useState(getSession);

  useEffect(() => {
    const syncSession = () => setSession(getSession());

    window.addEventListener("storage", syncSession);
    window.addEventListener("focus", syncSession);

    return () => {
      window.removeEventListener("storage", syncSession);
      window.removeEventListener("focus", syncSession);
    };
  }, []);

  if (!session.token) {
    return <Navigate to="/" />;
  }

  if (allowedRole && session.role !== allowedRole) {
    return <Navigate to="/" />;
  }

  return children;
}

export default ProtectedRoute;
