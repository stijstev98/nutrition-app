export class ApiError extends Error {
  constructor(message, status) { super(message); this.status = status; }
}

let onLoggedOut = () => {};
export const whenLoggedOut = (callback) => { onLoggedOut = callback; };

async function call(method, url, body) {
  const binary = body instanceof Blob;
  let response;
  try {
    response = await fetch(url, {
      method,
      headers: body ? { 'content-type': binary ? body.type : 'application/json' } : {},
      body: binary ? body : body && JSON.stringify(body),
    });
  } catch {
    throw new ApiError('No connection to the server. Check your internet and try again.', 0);
  }
  const data = await response.json().catch(() => ({}));
  if (response.ok) return data;
  if (response.status === 401 && url !== '/api/login') onLoggedOut();
  throw new ApiError(data.error ?? 'Something went wrong on the server.', response.status);
}

export const api = {
  session: () => call('GET', '/api/session'),
  login: (password) => call('POST', '/api/login', { password }),
  logout: () => call('POST', '/api/logout'),
  startScan: (photo) => call('POST', '/api/scans', photo),
  /** Waits on the server until there is something newer than `version`. */
  scan: (id, version) => call('GET', `/api/scans/${id}?after=${version}`),
  cancelScan: (id) => call('DELETE', `/api/scans/${id}`),
  labels: () => call('GET', '/api/labels'),
  label: (id) => call('GET', `/api/labels/${id}`),
  rename: (id, name) => call('PATCH', `/api/labels/${id}`, { name }),
  remove: (id) => call('DELETE', `/api/labels/${id}`),
};
