const TOKEN_KEY = 'instiora.student.token';
const configuredApiUrl = (import.meta.env.VITE_API_URL || '').trim().replace(/\/+$/, '') || '/api';
const API_BASE_URL = /\/api$/i.test(configuredApiUrl) ? configuredApiUrl : `${configuredApiUrl}/api`;
export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token) => token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY);

export async function api(path, options = {}) {
  const token = getToken();
  let response;
  try {
    response = await fetch(`${API_BASE_URL}${path}`, {
      ...options,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...options.headers },
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    });
  } catch {
    throw new Error('We could not reach the server. Please check that the backend is running and try again.');
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    if (response.status === 401 && path !== '/auth/login' && token === getToken()) {
      setToken(null);
      window.dispatchEvent(new Event('instiora:session-expired'));
    }
    throw new Error(body.message || `Request failed (${response.status}). Please try again.`);
  }
  return body;
}
