// Holds the signed-in account's API token in memory so every
// API helper can send it. AuthContext sets it on sign-in and
// restore, clears it on sign-out, and registers the 401 handler.

let authToken = null;

let unauthorizedHandler = null;

export function setAuthToken(token) {
  authToken = token || null;
}

export function getAuthToken() {
  return authToken;
}

export function authHeaders() {
  return authToken
    ? { Authorization: `Bearer ${authToken}` }
    : {};
}

export function setUnauthorizedHandler(handler) {
  unauthorizedHandler = handler;
}

// Call with every API response. A 401 while signed in means
// the token expired or was rejected, so sign out.
export function handleUnauthorizedResponse(response) {
  if (
    response?.status === 401 &&
    authToken &&
    typeof unauthorizedHandler === "function"
  ) {
    unauthorizedHandler();
  }
}
