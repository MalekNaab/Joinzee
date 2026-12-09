require("dotenv").config();

const { getJwtSecret } = require("./config/jwt");

// Fail fast: production must not start without JWT_SECRET.
try {
  getJwtSecret();
} catch (error) {
  console.error(`FATAL: ${error.message}`);
  process.exit(1);
}

const bookingsRoutes = require("./routes/bookings.routes");

const express = require("express");
const cors = require("cors");
const connectDB = require("./config/db");

const authRoutes = require("./routes/auth.routes");
const sessionRoutes = require("./routes/sessions.routes");

const app = express();


const memberDetailsRoutes = require("./routes/member-details.routes");
const invitationRoutes = require("./routes/invitations.routes");
app.use(cors());

app.use(express.json());

connectDB();

app.get("/", (req, res) => {
  res.json({
    message: "Joinziie API running"
  });
});

app.get("/api/health", (req, res) => {
  res.json({
    status: "ok"
  });
});


app.use("/api/auth", authRoutes);

app.use("/api/sessions", sessionRoutes);

const PORT = process.env.PORT || 5000;


app.use('/api/bookings', bookingsRoutes);

app.use("/api/member-details", memberDetailsRoutes);
app.use("/api/invitations", invitationRoutes);

app.listen(PORT, () => {
  console.log(`Joinziie API running on port ${PORT}`);
});









