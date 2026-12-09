const express = require("express");
const mongoose = require("mongoose");

const Booking = require("../models/Booking");
const Session = require("../models/Session");
const {
  requireAuth,
  sameId,
} = require("../middleware/auth");

const router = express.Router();

/*
 GET /api/member-details/:userId

 Returns:
 - booking totals
 - attendance totals
 - recent bookings
 - related session information

 Access:
 - a user can see their own details
 - an organisation only sees bookings for its own sessions
*/
router.get("/:userId", requireAuth, async (req, res) => {
  try {
    const { userId } = req.params;

    if (!mongoose.Types.ObjectId.isValid(userId)) {
      return res.status(400).json({
        message: "Invalid user ID",
      });
    }

    const filter = {
      userId: String(userId),
    };

    if (req.auth.kind === "user") {
      if (!sameId(userId, req.auth.id)) {
        return res.status(403).json({
          message: "You can only view your own details",
        });
      }
    } else {
      const ownSessions = await Session.find({
        organisationId: req.auth.id,
      })
        .select("_id")
        .lean();

      filter.sessionId = {
        $in: ownSessions.map((session) => session._id),
      };
    }

    const bookings = await Booking.find(filter).lean();

    const sessionIds = bookings
      .map((booking) => booking.sessionId)
      .filter(Boolean)
      .map((id) => String(id))
      .filter((id) => mongoose.Types.ObjectId.isValid(id));

    let sessions = [];

    if (sessionIds.length > 0) {
      sessions = await Session.find({
        _id: {
          $in: sessionIds.map(
            (id) => new mongoose.Types.ObjectId(id)
          ),
        },
      }).lean();
    }

    const sessionMap = {};

    sessions.forEach((session) => {
      sessionMap[String(session._id)] = session;
    });

    const enrichedBookings = bookings.map((booking) => {
      const status =
        booking.attendanceStatus ||
        booking.status ||
        "confirmed";

      return {
        ...booking,
        id: String(booking._id),
        session:
          sessionMap[String(booking.sessionId)] || null,
        attendanceStatus: status,
      };
    });

    const attended = enrichedBookings.filter(
      (booking) =>
        booking.attendanceStatus === "attended"
    ).length;

    const noShows = enrichedBookings.filter(
      (booking) =>
        booking.attendanceStatus === "no_show" ||
        booking.attendanceStatus === "no-show"
    ).length;

    const confirmed = enrichedBookings.filter(
      (booking) =>
        booking.attendanceStatus === "confirmed" ||
        booking.attendanceStatus === "booked"
    ).length;

    res.json({
      userId,
      stats: {
        totalBookings: enrichedBookings.length,
        attended,
        noShows,
        confirmed,
      },
      bookings: enrichedBookings,
    });
  } catch (error) {
    console.error("Member details error:", error);

    res.status(500).json({
      message: "Unable to load member details",
      error: error.message,
    });
  }
});

module.exports = router;
