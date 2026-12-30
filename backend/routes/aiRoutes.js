const express = require('express');
const { authMiddleware, optionalAuthMiddleware } = require('../middleware/authMiddleware');
const aiController = require('../controllers/aiController');

const router = express.Router();

router.get('/suggestions', optionalAuthMiddleware, aiController.getSuggestions);
router.post('/chat', optionalAuthMiddleware, aiController.chat);

router.get('/conversations', authMiddleware, aiController.listConversations);
router.get('/conversations/:id', authMiddleware, aiController.getConversation);
router.patch('/conversations/:id', authMiddleware, aiController.renameConversation);
router.delete('/conversations/:id', authMiddleware, aiController.deleteConversation);
router.delete('/conversations', authMiddleware, aiController.clearAllConversations);

module.exports = router;
