const mongoose = require("mongoose");

const { verifyToken } = require("../config/jwt");

const KINDS = ["user", "organisation"];

function sendError(res, status, message) {
  return res.status(status).json({
    error: message,
    message,
  });
}

function readBearerToken(req) {
  const header = req.get("authorization") || "";
  const match = header.match(/^Bearer\s+(\S+)\s*$/i);

  return match ? match[1] : null;
}

function decodeAuth(token) {
  const payload = verifyToken(token);

  if (
    !payload ||
    !payload.sub ||
    !KINDS.includes(payload.kind) ||
    !mongoose.Types.ObjectId.isValid(payload.sub)
  ) {
    throw new Error("Invalid token payload");
  }

  return {
    id: String(payload.sub),
    kind: payload.kind,
  };
}

// Requires a valid Bearer token. Sets req.auth = { id, kind }.
function requireAuth(req, res, next) {
  const token = readBearerToken(req);

  if (!token) {
    return sendError(res, 401, "Authentication required");
  }

  try {
    req.auth = decodeAuth(token);
  } catch {
    return sendError(res, 401, "Invalid or expired token");
  }

  return next();
}

// For public routes that show extra data to the owner.
// A missing or invalid token just means "anonymous".
function optionalAuth(req, res, next) {
  const token = readBearerToken(req);

  req.auth = null;

  if (token) {
    try {
      req.auth = decodeAuth(token);
    } catch {
      req.auth = null;
    }
  }

  return next();
}

// Use after requireAuth: requireKind("organisation")
function requireKind(...kinds) {
  return (req, res, next) => {
    if (!req.auth) {
      return sendError(res, 401, "Authentication required");
    }

    if (!kinds.includes(req.auth.kind)) {
      return sendError(
        res,
        403,
        "This account type cannot do that"
      );
    }

    return next();
  };
}

function sameId(a, b) {
  if (!a || !b) {
    return false;
  }

  return String(a) === String(b);
}

module.exports = {
  requireAuth,
  optionalAuth,
  requireKind,
  sameId,
};
