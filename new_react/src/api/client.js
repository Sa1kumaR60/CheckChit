import axios from "axios";
import { clearAuthSession, getToken } from "../utils/authStorage";
import { API_BASE_URL } from '../utils/backendConfig';
import { reportConnectionFailure } from '../utils/connectionState';

const apiClient = axios.create({
  baseURL: API_BASE_URL,
  timeout: 20000,
});

apiClient.interceptors.request.use((config) => {
  const token = getToken();

  if (token) {
    config.headers.Authorization = `Bearer ${token}`;
  }

  return config;
});

apiClient.interceptors.response.use(
  (response) => response,
  (error) => {
    if (!error.config?._connectionProbe && !axios.isCancel(error) && (!error.response || [502, 504].includes(error.response.status))) reportConnectionFailure();
    if (error.response?.status === 401 || error.response?.status === 403) {
      const isAuthRoute = ["/", "/register"].includes(window.location.pathname);
      if (!isAuthRoute && (error.response?.data?.message === "Invalid token" || error.response?.data?.sessionRevoked)) {
        clearAuthSession();
        window.location.href = "/";
      }
    }

    return Promise.reject(error);
  }
);

export default apiClient;
