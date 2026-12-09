const crypto = require("crypto");
const bcrypt = require("bcryptjs");

const BCRYPT_ROUNDS = 12;

// bcrypt hashes look like $2a$12$<53 chars>, $2b$ or $2y$.
const BCRYPT_PATTERN = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/;

// bcrypt only uses the first 72 bytes of a password.
const MAX_PASSWORD_BYTES = 72;

function isBcryptHash(value) {
  return (
    typeof value === "string" &&
    BCRYPT_PATTERN.test(value)
  );
}

function hashPassword(plain) {
  return bcrypt.hash(plain, BCRYPT_ROUNDS);
}

function comparePassword(plain, hash) {
  return bcrypt.compare(plain, hash);
}

// Constant-time check for legacy plain-text passwords.
// Hashing both sides first gives equal-length buffers,
// so timingSafeEqual never throws and the length of the
// stored password is not leaked through timing.
function plainTextEquals(candidate, stored) {
  const left = crypto
    .createHash("sha256")
    .update(String(candidate))
    .digest();

  const right = crypto
    .createHash("sha256")
    .update(String(stored))
    .digest();

  return crypto.timingSafeEqual(left, right);
}

// Used when an email is not found, so an unknown email
// takes about as long as a wrong password.
const DUMMY_HASH = bcrypt.hashSync(
  crypto.randomBytes(16).toString("hex"),
  BCRYPT_ROUNDS
);

function burnCompareTime(plain) {
  return bcrypt.compare(String(plain || ""), DUMMY_HASH);
}

// Mongoose plugin shared by User and Organisation:
// hashes the password on save and never serialises it.
function passwordPlugin(schema) {
  schema.pre("save", async function () {
    if (!this.isModified("password")) {
      return;
    }

    if (isBcryptHash(this.password)) {
      return;
    }

    this.password = await hashPassword(
      this.password
    );
  });

  const toJSON = schema.get("toJSON") || {};
  const previousTransform = toJSON.transform;

  schema.set("toJSON", {
    ...toJSON,
    transform(doc, ret, options) {
      const result =
        typeof previousTransform === "function"
          ? previousTransform(doc, ret, options) || ret
          : ret;

      delete result.password;

      return result;
    },
  });
}

module.exports = {
  BCRYPT_ROUNDS,
  MAX_PASSWORD_BYTES,
  isBcryptHash,
  hashPassword,
  comparePassword,
  plainTextEquals,
  burnCompareTime,
  passwordPlugin,
};
