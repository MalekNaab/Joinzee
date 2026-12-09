const express = require("express");
const mongoose = require("mongoose");
const Session = require("../models/Session");
const {
  requireAuth,
  optionalAuth,
  requireKind,
  sameId
} = require("../middleware/auth");

const router = express.Router();

const organisationOnly = [requireAuth, requireKind("organisation")];

const validId = (id) => mongoose.Types.ObjectId.isValid(id);

// Fields an organisation may set on its own sessions.
// organisationId always comes from the token.
const SESSION_FIELDS = [
  "title",
  "category",
  "description",
  "image",
  "date",
  "time",
  "location",
  "capacity",
  "booked",
  "price",
  "isFree",
  "ageRange",
  "status"
];

function pickSessionFields(body) {
  const result = {};

  SESSION_FIELDS.forEach((field) => {
    if (body && body[field] !== undefined) {
      result[field] = body[field];
    }
  });

  return result;
}

function ownOrganisationId(req) {
  return req.auth?.kind === "organisation" &&
    validId(req.auth.id)
    ? req.auth.id
    : null;
}

// Loads a session and checks the caller's organisation owns it.
async function loadOwnedSession(req, res) {
  if (!validId(req.params.id)) {
    res.status(400).json({ error: "Invalid session ID" });
    return null;
  }

  const session = await Session.findById(req.params.id);

  if (!session) {
    res.status(404).json({ error: "Session not found" });
    return null;
  }

  if (!sameId(session.organisationId, req.auth.id)) {
    res.status(403).json({
      error: "This session belongs to another organisation"
    });
    return null;
  }

  return session;
}

// GET ALL SESSIONS (public)
// Drafts are hidden, except the calling organisation's own.
router.get("/", optionalAuth, async (req, res) => {
  try {
    const organisationId = ownOrganisationId(req);

    const filter = organisationId
      ? {
          $or: [
            { status: { $ne: "draft" } },
            { organisationId }
          ]
        }
      : { status: { $ne: "draft" } };

    const sessions = await Session.find(filter)
      .populate({
        path: "organisationId",
        select: "-password"
      })
      .sort({ createdAt: -1 });

    res.json(sessions);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// CREATE SESSION (organisation only, for itself)
router.post("/", organisationOnly, async (req, res) => {
  try {
    if (
      req.body?.organisationId &&
      !sameId(req.body.organisationId, req.auth.id)
    ) {
      return res.status(403).json({
        error: "You can only create sessions for your own organisation"
      });
    }

    const session = await Session.create({
      ...pickSessionFields(req.body),
      organisationId: req.auth.id
    });

    res.status(201).json(session);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// GET ONE SESSION (public unless it is a draft)
router.get("/:id", optionalAuth, async (req, res) => {
  try {
    const session = await Session.findById(req.params.id)
      .populate({
        path: "organisationId",
        select: "-password"
      });

    const ownerId =
      session?.organisationId?._id ||
      session?.organisationId;

    if (
      !session ||
      (session.status === "draft" &&
        !sameId(ownerId, ownOrganisationId(req)))
    ) {
      return res.status(404).json({
        error: "Session not found"
      });
    }

    res.json(session);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// UPDATE SESSION (owning organisation only)
router.put("/:id", organisationOnly, async (req, res) => {
  try {
    const session = await loadOwnedSession(req, res);

    if (!session) {
      return;
    }

    session.set(pickSessionFields(req.body));
    await session.save();

    res.json(session);
  } catch (error) {
    res.status(400).json({ error: error.message });
  }
});

// DELETE SESSION (owning organisation only)
router.delete("/:id", organisationOnly, async (req, res) => {
  try {
    const session = await loadOwnedSession(req, res);

    if (!session) {
      return;
    }

    await session.deleteOne();

    res.json({
      message: "Session deleted"
    });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

module.exports = router;
