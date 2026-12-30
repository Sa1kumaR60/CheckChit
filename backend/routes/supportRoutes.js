const express = require('express');
const { authMiddleware, requireRole } = require('../middleware/authMiddleware');
const supportController = require('../controllers/supportController');

const router = express.Router();

router.use(authMiddleware);

router.get('/agents', requireRole('SUPPORT_ADMIN'), supportController.listSupportAgents);
router.post('/tickets', requireRole('MEMBER', 'ADMIN'), supportController.createTicket);
router.get('/tickets', supportController.listTickets);
router.get('/tickets/:id', supportController.getTicket);
router.post('/tickets/:id/replies', supportController.replyTicket);
router.patch('/tickets/:id/assign', requireRole('SUPPORT_ADMIN'), supportController.assignTicket);
router.patch('/tickets/:id/status', requireRole('SUPPORT_ADMIN'), supportController.updateTicketStatus);
router.post('/feedback', requireRole('MEMBER', 'ADMIN'), supportController.submitFeedback);

module.exports = router;
