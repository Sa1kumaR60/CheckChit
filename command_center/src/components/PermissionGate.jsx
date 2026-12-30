import { useAuth } from '../context/AuthContext';

export default function PermissionGate({ permission, anyOf, children, fallback = null }) {
  const { hasPermission, hasAnyPermission } = useAuth();
  if (permission && !hasPermission(permission)) return fallback;
  if (Array.isArray(anyOf) && anyOf.length > 0 && !hasAnyPermission(...anyOf)) return fallback;
  return children;
}
