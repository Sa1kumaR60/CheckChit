const express = require("express");
const cors = require("cors");
require("dotenv").config();
require("./services/avatarStorage").getAvatarStorage();

const db = require("./db");

const authRoutes = require("./routes/authRoutes");
const chitRoutes = require("./routes/chitRoutes");
const paymentRoutes = require("./routes/paymentRoutes");
const auctionRoutes = require("./routes/auctionRoutes");
const dashboardRoutes = require("./routes/dashboardRoutes");
const walletRoutes = require("./routes/walletRoutes");
const notificationRoutes = require("./routes/notificationRoutes");
const profileRoutes = require("./routes/profileRoutes");
const { initCronJobs } = require("./services/cronService");

const app = express();
app.disable('x-powered-by');
const production = process.env.NODE_ENV === 'production';
if (production && (!process.env.FRONTEND_URL?.startsWith('https://') || (process.env.JWT_SECRET || '').length < 32)) throw new Error('Production requires an HTTPS FRONTEND_URL and a strong JWT_SECRET.');
if (process.env.TRUST_PROXY_HOPS) app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS));

app.use(cors({
  origin: function(origin, callback) {
    callback(null, !production || !origin || origin === new URL(process.env.FRONTEND_URL).origin);
  },
  credentials: true
}));
app.use('/api/provider-events', require('./routes/providerRoutes'));
app.use(express.json({ limit: "1mb" }));

// Avatar files are private; raw upload paths must never bypass authorization.
app.use("/uploads", (_req, res) => res.status(404).json({ message: "Not found" }));

app.use("/api/auth", authRoutes);
app.use("/api/chits", chitRoutes);
app.use("/api/payments", paymentRoutes);
app.use("/api/testing", require("./routes/chitCalendarRoutes"));
app.use("/api/auctions", auctionRoutes);
app.use("/api/dashboard", dashboardRoutes);
app.use("/api/wallets", walletRoutes);
app.use("/api/notifications", notificationRoutes);
app.use('/api/chats', require('./routes/chatRoutes'));
app.use("/api/profile", profileRoutes);

app.get("/", (req, res) => {
  res.send("Chit Fund Backend Running");
});

const PORT = process.env.PORT || 5000;

app.listen(PORT, process.env.BIND_HOST || '0.0.0.0', () => {
  console.log(`Server running on port ${PORT}`);
  // Initialize scheduled tasks
  initCronJobs();
  require("./services/auctionBidding").startWorker();
});
