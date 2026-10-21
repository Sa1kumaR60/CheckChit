const express = require("express");
const { getNotifications, markAsRead, sendReminder } = require("../controllers/notificationController");
const { authMiddleware } = require("../middleware/authMiddleware");

const router = express.Router();
const controller = require('../controllers/notificationController');
router.get('/summary', authMiddleware, controller.summary);
router.get('/preferences', authMiddleware, controller.preferences);
router.put('/preferences', authMiddleware, controller.preferences);
router.get('/sent', authMiddleware, controller.sent);

router.get("/", authMiddleware, getNotifications);
router.put("/:notificationId/read", authMiddleware, markAsRead);
router.post("/remind/:memberId", authMiddleware, sendReminder);

module.exports = router;
