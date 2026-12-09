const express = require("express");
const mongoose = require("mongoose");

const Booking = require("../models/Booking");
const Session = require("../models/Session");
const User = require("../models/User");
const {
  requireAuth,
  requireKind,
  sameId,
} = require("../middleware/auth");

const router = express.Router();

const organisationOnly = [requireAuth, requireKind("organisation")];
const userOnly = [requireAuth, requireKind("user")];

const validId = (id) => mongoose.Types.ObjectId.isValid(id);

// Organisation that owns a booking's session, or null.
async function sessionOwnerId(sessionId) {
  const session = await Session.findById(sessionId)
    .select("organisationId")
    .lean();

  return session ? session.organisationId : null;
}

// ============================================================
// GET ALL BOOKINGS FOR ONE SESSION
// GET /api/bookings/session/:sessionId
// Owning organisation only.
// ============================================================

router.get("/session/:sessionId", organisationOnly, async (req, res) => {
  try {
    const { sessionId } = req.params;

    if (!validId(sessionId)) {
      return res.status(400).json({
        message: "Invalid session ID",
      });
    }

    const session = await Session.findById(sessionId)
      .select("organisationId")
      .lean();

    if (!session) {
      return res.status(404).json({
        message: "Session not found",
      });
    }

    if (!sameId(session.organisationId, req.auth.id)) {
      return res.status(403).json({
        message: "This session belongs to another organisation",
      });
    }

    const bookings = await Booking.find({
      sessionId,
      status: { $ne: "cancelled" },
    })
      .populate(
        "userId",
        "name firstName lastName email accountType"
      )
      .sort({ createdAt: 1 })
      .lean();

    res.json(bookings);
  } catch (error) {
    console.error("Get session bookings error:", error);

    res.status(500).json({
      message: "Could not load session bookings",
      error: error.message,
    });
  }
});


// ============================================================
// GET BOOKING COUNT FOR SESSION
// GET /api/bookings/session/:sessionId/count
// Public: numbers only, no personal data.
// ============================================================

router.get("/session/:sessionId/count", async (req, res) => {
  try {
    const { sessionId } = req.params;

    if (!validId(sessionId)) {
      return res.status(400).json({
        message: "Invalid session ID",
      });
    }

    const session = await Session.findById(sessionId).lean();

    if (!session) {
      return res.status(404).json({
        message: "Session not found",
      });
    }

    const booked = await Booking.countDocuments({
      sessionId,
      status: {
        $in: ["booked", "attended"],
      },
    });

    res.json({
      sessionId,
      booked,
      capacity: session.capacity || 0,
      available: Math.max(
        (session.capacity || 0) - booked,
        0
      ),
    });
  } catch (error) {
    console.error("Booking count error:", error);

    res.status(500).json({
      message: "Could not get booking count",
      error: error.message,
    });
  }
});


// ============================================================
// GET BOOKINGS FOR USER
// GET /api/bookings/user/:userId
// The signed-in user's own bookings only.
// ============================================================

router.get("/user/:userId", userOnly, async (req, res) => {
  try {
    const { userId } = req.params;

    if (!validId(userId)) {
      return res.status(400).json({
        message: "Invalid user ID",
      });
    }

    if (!sameId(userId, req.auth.id)) {
      return res.status(403).json({
        message: "You can only view your own bookings",
      });
    }

    const bookings = await Booking.find({
      userId,
      status: { $ne: "cancelled" },
    })
      .populate("sessionId")
      .sort({ createdAt: -1 })
      .lean();

    res.json(bookings);
  } catch (error) {
    console.error("Get user bookings error:", error);

    res.status(500).json({
      message: "Could not load bookings",
      error: error.message,
    });
  }
});


// ============================================================
// CREATE BOOKING
// POST /api/bookings
// Signed-in user books for themselves. userId in the body is
// optional and must match the token.
// ============================================================

router.post("/", userOnly, async (req, res) => {
  try {
    const { sessionId } = req.body || {};
    const userId = req.body?.userId || req.auth.id;

    if (!sessionId) {
      return res.status(400).json({
        message: "sessionId is required",
      });
    }

    if (!sameId(userId, req.auth.id)) {
      return res.status(403).json({
        message: "You can only book for your own account",
      });
    }

    if (!validId(sessionId) || !validId(userId)) {
      return res.status(400).json({
        message: "Invalid session or user ID",
      });
    }

    const session = await Session.findById(sessionId);

    if (!session) {
      return res.status(404).json({
        message: "Session not found",
      });
    }

    const user = await User.findById(userId);

    if (!user) {
      return res.status(404).json({
        message: "User not found",
      });
    }

    if (session.status === "cancelled") {
      return res.status(400).json({
        message: "This session has been cancelled",
      });
    }

    if (session.status === "draft") {
      return res.status(400).json({
        message: "Draft sessions cannot be booked",
      });
    }

    const activeBookings = await Booking.countDocuments({
      sessionId,
      status: {
        $in: ["booked", "attended"],
      },
    });

    if (
      session.capacity &&
      activeBookings >= session.capacity
    ) {
      return res.status(409).json({
        message: "Session is full",
      });
    }

    let booking = await Booking.findOne({
      sessionId,
      userId,
    });

    if (booking) {
      if (booking.status !== "cancelled") {
        return res.status(409).json({
          message: "User has already booked this session",
        });
      }

      booking.status = "booked";
      booking.bookedAt = new Date();

      await booking.save();
    } else {
      booking = await Booking.create({
        sessionId,
        userId,
      });
    }

    const populated = await Booking.findById(booking._id)
      .populate(
        "userId",
        "name firstName lastName email accountType"
      )
      .populate("sessionId");

    res.status(201).json(populated);
  } catch (error) {
    console.error("Create booking error:", error);

    res.status(500).json({
      message: "Could not create booking",
      error: error.message,
    });
  }
});


// ============================================================
// UPDATE ATTENDANCE
// PATCH /api/bookings/:bookingId/status
// The organisation that owns the session can set any status.
// The user who made the booking can only cancel it.
// ============================================================

router.patch("/:bookingId/status", requireAuth, async (req, res) => {
  try {
    const { bookingId } = req.params;
    const { status } = req.body;

    const allowed = [
      "booked",
      "attended",
      "no_show",
      "cancelled",
    ];

    if (!validId(bookingId)) {
      return res.status(400).json({
        message: "Invalid booking ID",
      });
    }

    if (!allowed.includes(status)) {
      return res.status(400).json({
        message: "Invalid booking status",
      });
    }

    const existing = await Booking.findById(bookingId)
      .select("sessionId userId")
      .lean();

    if (!existing) {
      return res.status(404).json({
        message: "Booking not found",
      });
    }

    const isSessionOwner =
      req.auth.kind === "organisation" &&
      sameId(
        await sessionOwnerId(existing.sessionId),
        req.auth.id
      );

    const isBookingOwner =
      req.auth.kind === "user" &&
      sameId(existing.userId, req.auth.id);

    if (
      !isSessionOwner &&
      !(isBookingOwner && status === "cancelled")
    ) {
      return res.status(403).json({
        message: "You cannot change this booking",
      });
    }

    const booking = await Booking.findByIdAndUpdate(
      bookingId,
      { status },
      {
        new: true,
        runValidators: true,
      }
    ).populate(
      "userId",
      "name firstName lastName email accountType"
    );

    if (!booking) {
      return res.status(404).json({
        message: "Booking not found",
      });
    }

    res.json(booking);
  } catch (error) {
    console.error("Update booking error:", error);

    res.status(500).json({
      message: "Could not update booking",
      error: error.message,
    });
  }
});


// ============================================================
// DELETE TEST BOOKING
// DELETE /api/bookings/:bookingId
// The user who made the booking, or the organisation that owns
// the session.
// ============================================================

router.delete("/:bookingId", requireAuth, async (req, res) => {
  try {
    const { bookingId } = req.params;

    if (!validId(bookingId)) {
      return res.status(400).json({
        message: "Invalid booking ID",
      });
    }

    const existing = await Booking.findById(bookingId)
      .select("sessionId userId")
      .lean();

    if (!existing) {
      return res.status(404).json({
        message: "Booking not found",
      });
    }

    const allowedToDelete =
      req.auth.kind === "user"
        ? sameId(existing.userId, req.auth.id)
        : sameId(
            await sessionOwnerId(existing.sessionId),
            req.auth.id
          );

    if (!allowedToDelete) {
      return res.status(403).json({
        message: "You cannot delete this booking",
      });
    }

    const booking = await Booking.findByIdAndDelete(
      bookingId
    );

    if (!booking) {
      return res.status(404).json({
        message: "Booking not found",
      });
    }

    res.json({
      message: "Booking deleted",
    });
  } catch (error) {
    console.error("Delete booking error:", error);

    res.status(500).json({
      message: "Could not delete booking",
      error: error.message,
    });
  }
});

module.exports = router;
