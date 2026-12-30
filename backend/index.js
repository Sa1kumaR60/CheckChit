require("dotenv").config();
require("./services/avatarStorage").getAvatarStorage();

const db = require("./db");
const { createApp } = require("./app");
const { initCronJobs } = require("./services/cronService");
const { assertProductionSecurityConfig } = require("./middleware/platformAuth");

assertProductionSecurityConfig(process.env);

const app = createApp();
const PORT = process.env.PORT || 5000;

const server = app.listen(PORT, process.env.BIND_HOST || "0.0.0.0", () => {
  console.log(`Server running on port ${PORT}`);
  initCronJobs();
  require("./services/auctionBidding").startWorker();
  let sendingPush = false;
  const pushTimer = setInterval(async () => {
    if (sendingPush) return;
    sendingPush = true;
    try {
      await require("./services/pushWorker").deliverPushBatch();
    } catch {
      console.error("Push delivery could not be processed.");
    } finally {
      sendingPush = false;
    }
  }, 15000);
  pushTimer.unref();
});

app.locals.live = require("./services/liveUpdates").attachLiveUpdates(server, db.promise());
