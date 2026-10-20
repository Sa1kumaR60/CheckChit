import { Navigate } from "react-router-dom";

function ProtectedRoute({ children, allowedRole }) {
  const storedUser = sessionStorage.getItem("user");
  const user = storedUser ? JSON.parse(storedUser) : null;
  const storedRole = sessionStorage.getItem("role");
  const effectiveRole = user?.role || storedRole;

  if (!sessionStorage.getItem("token")) {
    return <Navigate to="/" />;
  }

  if (allowedRole && effectiveRole !== allowedRole) {
    return <Navigate to="/" />;
  }

  return children;
}

export default ProtectedRoute;
