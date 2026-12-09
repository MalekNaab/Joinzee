const express = require("express");

const Invitation =
  require("../models/Invitation");

const User =
  require("../models/User");

const {
  requireAuth,
  requireKind,
  sameId,
} = require("../middleware/auth");

const router = express.Router();

const organisationOnly = [
  requireAuth,
  requireKind("organisation"),
];

const userOnly = [
  requireAuth,
  requireKind("user"),
];

const VALID_STATUSES = [
  "pending",
  "accepted",
  "declined",
  "cancelled",
];

function cleanOrganisationId(value) {
  if (!value) {
    return null;
  }

  return String(value).trim() || null;
}

function cleanEmail(value) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(
    email
  );
}

// Email of the signed-in user, from the database
// (never trusted from the request body).
async function authUserEmail(req) {
  if (
    !req.auth ||
    req.auth.kind !== "user"
  ) {
    return null;
  }

  const user =
    await User.findById(req.auth.id)
      .select("email")
      .lean();

  return user
    ? cleanEmail(user.email)
    : null;
}

// Organisations see their own invitations; users see the
// invitations sent to their own email address.
async function canSeeInvitation(
  req,
  invitation
) {
  if (req.auth.kind === "organisation") {
    // TODO(ownership): invitations created without an
    // organisationId (organisationId: null) have no owner
    // in the schema, so no organisation can see or cancel
    // them. Decide whether to backfill or delete them.
    return sameId(
      invitation.organisationId,
      req.auth.id
    );
  }

  const email =
    await authUserEmail(req);

  return Boolean(
    email &&
      cleanEmail(invitation.email) ===
        email
  );
}


// ==========================================================
// GET INVITATIONS
//
// GET /api/invitations
// GET /api/invitations?organisationId=...
// GET /api/invitations?email=...
// GET /api/invitations?status=pending
//
// Examples:
//
// /api/invitations?email=user@test.com&status=pending
//
// /api/invitations?organisationId=123&status=pending
//
// Organisations only get their own invitations.
// Users only get invitations sent to their own email.
// ==========================================================

router.get("/", requireAuth, async (req, res) => {
  try {
    const organisationId =
      cleanOrganisationId(
        req.query.organisationId
      );

    const email =
      cleanEmail(req.query.email);

    const requestedStatus =
      String(req.query.status || "")
        .trim()
        .toLowerCase();

    const filter = {};

    if (requestedStatus) {
      if (
        !VALID_STATUSES.includes(
          requestedStatus
        )
      ) {
        return res.status(400).json({
          message:
            "Invalid invitation status",
        });
      }

      filter.status =
        requestedStatus;
    } else {
      // Preserve existing behaviour:
      // cancelled invitations are hidden
      // unless specifically requested.
      filter.status = {
        $ne: "cancelled",
      };
    }

    if (organisationId) {
      filter.organisationId =
        organisationId;
    }

    if (email) {
      filter.email = email;
    }

    if (req.auth.kind === "organisation") {
      if (
        organisationId &&
        !sameId(organisationId, req.auth.id)
      ) {
        return res.status(403).json({
          message:
            "You can only view your own organisation's invitations",
        });
      }

      filter.organisationId =
        req.auth.id;
    } else {
      const ownEmail =
        await authUserEmail(req);

      if (!ownEmail) {
        return res.status(401).json({
          message:
            "Account not found",
        });
      }

      if (
        email &&
        email !== ownEmail
      ) {
        return res.status(403).json({
          message:
            "You can only view your own invitations",
        });
      }

      filter.email = ownEmail;
    }

    const invitations =
      await Invitation.find(filter)
        .sort({
          createdAt: -1,
        })
        .lean();

    res.json(invitations);
  } catch (error) {
    console.error(
      "GET invitations error:",
      error
    );

    res.status(500).json({
      message:
        "Could not load invitations",
    });
  }
});


// ==========================================================
// GET ONE INVITATION
// GET /api/invitations/:id
// ==========================================================

router.get("/:id", requireAuth, async (req, res) => {
  try {
    const invitation =
      await Invitation.findById(
        req.params.id
      ).lean();

    if (!invitation) {
      return res.status(404).json({
        message:
          "Invitation not found",
      });
    }

    if (
      !(await canSeeInvitation(
        req,
        invitation
      ))
    ) {
      return res.status(403).json({
        message:
          "You cannot view this invitation",
      });
    }

    res.json(invitation);
  } catch (error) {
    console.error(
      "GET invitation details error:",
      error
    );

    res.status(500).json({
      message:
        "Could not load invitation",
    });
  }
});


// ==========================================================
// CREATE INVITATION
// POST /api/invitations
//
// Organisation only. organisationId comes from the token;
// if the body sends one it must match.
// ==========================================================

router.post("/", organisationOnly, async (req, res) => {
  try {
    const requestedOrganisationId =
      cleanOrganisationId(
        req.body.organisationId
      );

    if (
      requestedOrganisationId &&
      !sameId(
        requestedOrganisationId,
        req.auth.id
      )
    ) {
      return res.status(403).json({
        message:
          "You can only invite people to your own organisation",
      });
    }

    const organisationId =
      req.auth.id;

    const email =
      cleanEmail(req.body.email);

    const role = String(
      req.body.role || "participant"
    )
      .trim()
      .toLowerCase();

    if (!email) {
      return res.status(400).json({
        message:
          "Email address is required",
      });
    }

    if (!isValidEmail(email)) {
      return res.status(400).json({
        message:
          "Enter a valid email address",
      });
    }

    if (
      ![
        "participant",
        "coach",
      ].includes(role)
    ) {
      return res.status(400).json({
        message:
          "Role must be participant or coach",
      });
    }

    const duplicateFilter = {
      email,
      status: "pending",
      organisationId,
    };

    const existing =
      await Invitation.findOne(
        duplicateFilter
      );

    if (existing) {
      return res.status(409).json({
        message:
          "This person already has a pending invitation",
        invitation: existing,
      });
    }

    const invitation =
      await Invitation.create({
        organisationId,
        email,
        role,
        status: "pending",
      });

    res.status(201).json({
      message:
        "Invitation created successfully",
      invitation,
    });
  } catch (error) {
    console.error(
      "POST invitation error:",
      error
    );

    res.status(500).json({
      message:
        "Could not create invitation",
    });
  }
});


// ==========================================================
// ACCEPT INVITATION
// PATCH /api/invitations/:id/accept
//
// Signed-in user only. Email and userId come from the
// token, not the request body (any body values are ignored).
// ==========================================================

router.patch(
  "/:id/accept",
  userOnly,
  async (req, res) => {
    try {
      const email =
        await authUserEmail(req);

      const userId =
        req.auth.id;

      if (!email) {
        return res.status(401).json({
          message:
            "Account not found",
        });
      }

      const invitation =
        await Invitation.findById(
          req.params.id
        );

      if (!invitation) {
        return res.status(404).json({
          message:
            "Invitation not found",
        });
      }

      if (
        invitation.status !== "pending"
      ) {
        return res.status(409).json({
          message:
            `Invitation is already ${invitation.status}`,
          invitation,
        });
      }

      if (
        invitation.email.toLowerCase() !==
        email
      ) {
        return res.status(403).json({
          message:
            "This invitation belongs to another email address",
        });
      }

      invitation.status =
        "accepted";

      invitation.acceptedAt =
        new Date();

      invitation.acceptedByUserId =
        userId;

      invitation.declinedAt =
        null;

      invitation.cancelledAt =
        null;

      await invitation.save();

      res.json({
        message:
          "Invitation accepted successfully",
        invitation,
      });
    } catch (error) {
      console.error(
        "Accept invitation error:",
        error
      );

      res.status(500).json({
        message:
          "Could not accept invitation",
      });
    }
  }
);


// ==========================================================
// DECLINE INVITATION
// PATCH /api/invitations/:id/decline
//
// Signed-in user only; email comes from the token.
// ==========================================================

router.patch(
  "/:id/decline",
  userOnly,
  async (req, res) => {
    try {
      const email =
        await authUserEmail(req);

      if (!email) {
        return res.status(401).json({
          message:
            "Account not found",
        });
      }

      const invitation =
        await Invitation.findById(
          req.params.id
        );

      if (!invitation) {
        return res.status(404).json({
          message:
            "Invitation not found",
        });
      }

      if (
        invitation.status !== "pending"
      ) {
        return res.status(409).json({
          message:
            `Invitation is already ${invitation.status}`,
          invitation,
        });
      }

      if (
        invitation.email.toLowerCase() !==
        email
      ) {
        return res.status(403).json({
          message:
            "This invitation belongs to another email address",
        });
      }

      invitation.status =
        "declined";

      invitation.declinedAt =
        new Date();

      invitation.acceptedAt =
        null;

      invitation.cancelledAt =
        null;

      invitation.acceptedByUserId =
        null;

      await invitation.save();

      res.json({
        message:
          "Invitation declined",
        invitation,
      });
    } catch (error) {
      console.error(
        "Decline invitation error:",
        error
      );

      res.status(500).json({
        message:
          "Could not decline invitation",
      });
    }
  }
);


// ==========================================================
// CANCEL INVITATION
// PATCH /api/invitations/:id/cancel
//
// Only the organisation that sent the invitation.
// ==========================================================

router.patch(
  "/:id/cancel",
  organisationOnly,
  async (req, res) => {
    try {
      const invitation =
        await Invitation.findById(
          req.params.id
        );

      if (!invitation) {
        return res.status(404).json({
          message:
            "Invitation not found",
        });
      }

      if (
        !(await canSeeInvitation(
          req,
          invitation
        ))
      ) {
        return res.status(403).json({
          message:
            "This invitation belongs to another organisation",
        });
      }

      if (
        invitation.status !== "pending"
      ) {
        return res.status(409).json({
          message:
            `Cannot cancel an invitation that is already ${invitation.status}`,
          invitation,
        });
      }

      invitation.status =
        "cancelled";

      invitation.cancelledAt =
        new Date();

      await invitation.save();

      res.json({
        message:
          "Invitation cancelled",
        invitation,
      });
    } catch (error) {
      console.error(
        "Cancel invitation error:",
        error
      );

      res.status(500).json({
        message:
          "Could not cancel invitation",
      });
    }
  }
);

module.exports = router;
