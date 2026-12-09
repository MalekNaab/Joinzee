const crypto = require("crypto");
const jwt = require("jsonwebtoken");

const TOKEN_EXPIRES_IN = "30d";
const ALGORITHM = "HS256";
const MIN_SECRET_LENGTH = 32;

let cachedSecret = null;

// Resolves the signing secret once per process.
// Production refuses to run without a real JWT_SECRET.
function getJwtSecret() {
  if (cachedSecret) {
    return cachedSecret;
  }

  const fromEnv = (process.env.JWT_SECRET || "").trim();

  if (fromEnv) {
    if (
      process.env.NODE_ENV === "production" &&
      fromEnv.length < MIN_SECRET_LENGTH
    ) {
      throw new Error(
        `JWT_SECRET must be at least ${MIN_SECRET_LENGTH} characters in production.`
      );
    }

    cachedSecret = fromEnv;

    return cachedSecret;
  }

  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "JWT_SECRET is not set. Refusing to start in production without it. Set JWT_SECRET in the Render environment (for example the output of: openssl rand -hex 48)."
    );
  }

  console.warn(
    "WARNING: JWT_SECRET is not set. Using a random secret for this process only, so every token stops working when the server restarts. Set JWT_SECRET in server/.env."
  );

  cachedSecret = crypto.randomBytes(48).toString("hex");

  return cachedSecret;
}

function signToken(id, kind) {
  return jwt.sign(
    {
      sub: String(id),
      kind,
    },
    getJwtSecret(),
    {
      algorithm: ALGORITHM,
      expiresIn: TOKEN_EXPIRES_IN,
    }
  );
}

function verifyToken(token) {
  return jwt.verify(token, getJwtSecret(), {
    algorithms: [ALGORITHM],
  });
}

module.exports = {
  getJwtSecret,
  signToken,
  verifyToken,
};
