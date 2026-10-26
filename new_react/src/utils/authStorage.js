const readStorageValue = (key) => sessionStorage.getItem(key) || localStorage.getItem(key);

export const getToken = () => readStorageValue("token");

export const getStoredUser = () => {
  const storedUser = readStorageValue("user");

  if (!storedUser) return null;

  try {
    return JSON.parse(storedUser);
  } catch {
    return null;
  }
};

export const getRole = () => getStoredUser()?.role || readStorageValue("role");

export const saveAuthSession = ({ token, role, user }) => {
  sessionStorage.setItem("token", token);
  sessionStorage.setItem("role", role);
  sessionStorage.setItem("user", JSON.stringify(user));

  localStorage.removeItem("token");
  localStorage.removeItem("role");
  localStorage.removeItem("user");
  window.dispatchEvent(new Event('auth-changed'));
};

export const clearAuthSession = () => {
  sessionStorage.removeItem("token");
  sessionStorage.removeItem("role");
  sessionStorage.removeItem("user");
  localStorage.removeItem("token");
  localStorage.removeItem("role");
  localStorage.removeItem("user");
  window.dispatchEvent(new Event('auth-changed'));
};
