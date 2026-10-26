import { useEffect, useState } from 'react';
import apiClient from '../api/client';
let pending;
export default function useAppInfo() {
  const [info, setInfo] = useState(null);
  useEffect(() => {
    let active = true;
    pending ||= apiClient.get('/app-info').then(result => result.data).catch(() => { pending = null; return null; });
    pending.then(value => { if (active) setInfo(value); });
    return () => { active = false; };
  }, []);
  return info;
}
