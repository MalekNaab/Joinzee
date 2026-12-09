const express = require("express");
const User = require("../models/User");
const Organisation = require("../models/Organisation");
const { signToken } = require("../config/jwt");
const {
  MAX_PASSWORD_BYTES,
  isBcryptHash,
  hashPassword,
  comparePassword,
  plainTextEquals,
  burnCompareTime
} = require("../utils/password");

const router = express.Router();

const INVALID_LOGIN = "Invalid email or password";

// Fields a client may set when registering. Anything else in
// req.body (ids, accountType on organisations, verified,
// verificationStatus, timestamps...) is ignored.
const USER_FIELDS = [
  "accountType",
  "email",
  "password",
  "fullName",
  "phone",
  "dateOfBirth",
  "ageRange",
  "gender",
  "postcode",
  "schoolOrCollege",
  "interests"
];

const CHILD_FIELDS = [
  "name",
  "dateOfBirth",
  "age",
  "gender",
  "school",
  "interests"
];

const ORGANISATION_FIELDS = [
  "name",
  "email",
  "password",
  "phone",
  "website",
  "type",
  "description",
  "location",
  "audience",
  "logo",
  "images"
];

function pick(source, fields) {
  const result = {};

  if (!source || typeof source !== "object") {
    return result;
  }

  fields.forEach((field) => {
    if (source[field] !== undefined) {
      result[field] = source[field];
    }
  });

  return result;
}

function cleanEmail(value) {
  return typeof value === "string"
    ? value.trim().toLowerCase()
    : "";
}

function passwordProblem(password) {
  if (typeof password !== "string" || password.length === 0) {
    return "Password is required";
  }

  if (Buffer.byteLength(password, "utf8") > MAX_PASSWORD_BYTES) {
    return `Password must be at most ${MAX_PASSWORD_BYTES} bytes`;
  }

  return null;
}

function userInput(body) {
  const input = pick(body, USER_FIELDS);

  if (Array.isArray(body?.children)) {
    input.children = body.children.map((child) =>
      pick(child, CHILD_FIELDS)
    );
  }

  if (
    body?.notificationPreferences &&
    typeof body.notificationPreferences === "object"
  ) {
    input.notificationPreferences = pick(
      body.notificationPreferences,
      ["push", "email", "sms"]
    );
  }

  return input;
}

function registrationError(res, error) {
  if (error?.code === 11000) {
    return res.status(409).json({
      error: "An account with this email already exists"
    });
  }

  return res.status(400).json({ error: error.message });
}

function safeAccount(account, kind) {
  const safe = account.toObject();
  delete safe.password;

  return {
    ...safe,
    token: signToken(account._id, kind)
  };
}

// Finds the account and checks the password. Returns the
// account or null; never says which of the two was wrong.
async function verifyLogin(Model, email, password) {
  const candidate =
    typeof password === "string" ? password : "";

  if (!email || !candidate) {
    await burnCompareTime(candidate);
    return null;
  }

  const account = await Model.findOne({ email }).select(
    "+password"
  );

  if (!account || typeof account.password !== "string") {
    await burnCompareTime(candidate);
    return null;
  }

  if (isBcryptHash(account.password)) {
    const matches = await comparePassword(
      candidate,
      account.password
    );

    return matches ? account : null;
  }

  // LEGACY: accounts created before hashing store the password
  // in plain text. Compare in constant time, then replace it
  // with a bcrypt hash straight away.
  if (!plainTextEquals(candidate, account.password)) {
    return null;
  }

  try {
    const hashed = await hashPassword(candidate);

    // updateOne so an old document that fails today's
    // validators can still be migrated.
    await Model.updateOne(
      { _id: account._id, password: account.password },
      { $set: { password: hashed } }
    );
  } catch (error) {
    console.error(
      `Could not migrate legacy password for ${Model.modelName} ${account._id}:`,
      error.message
    );
  }

  return account;
}

// REGISTER USER
router.post("/register/user", async (req, res) => {
  try {
    const input = userInput(req.body);
    input.email = cleanEmail(input.email);

    const problem = passwordProblem(input.password);

    if (problem) {
      return res.status(400).json({ error: problem });
    }

    const user = await User.create(input);

    res.status(201).json(safeAccount(user, "user"));
  } catch (error) {
    registrationError(res, error);
  }
});

// REGISTER ORGANISATION
router.post("/register/organisation", async (req, res) => {
  try {
    const input = pick(req.body, ORGANISATION_FIELDS);
    input.email = cleanEmail(input.email);

    const problem = passwordProblem(input.password);

    if (problem) {
      return res.status(400).json({ error: problem });
    }

    const organisation = await Organisation.create(input);

    res
      .status(201)
      .json(safeAccount(organisation, "organisation"));
  } catch (error) {
    registrationError(res, error);
  }
});

// USER LOGIN
router.post("/login/user", async (req, res) => {
  try {
    const user = await verifyLogin(
      User,
      cleanEmail(req.body?.email),
      req.body?.password
    );

    if (!user) {
      return res.status(401).json({
        error: INVALID_LOGIN
      });
    }

    res.json(safeAccount(user, "user"));
  } catch (error) {
    console.error("User login error:", error);
    res.status(500).json({ error: "Could not sign in" });
  }
});

// ORGANISATION LOGIN
router.post("/login/organisation", async (req, res) => {
  try {
    const organisation = await verifyLogin(
      Organisation,
      cleanEmail(req.body?.email),
      req.body?.password
    );

    if (!organisation) {
      return res.status(401).json({
        error: INVALID_LOGIN
      });
    }

    res.json(safeAccount(organisation, "organisation"));
  } catch (error) {
    console.error("Organisation login error:", error);
    res.status(500).json({ error: "Could not sign in" });
  }
});

module.exports = router;
