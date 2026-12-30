const ticketService = require('../services/supportTicketService');

function createSupportController({ dbPromise = null, service = ticketService } = {}) {
  const getDb = () => dbPromise || require('../db').promise();

  const createTicket = async (req, res, next) => {
    try {
      const {
        category,
        subject,
        description,
        priority,
        referenceCode,
        aiConversationId,
        selectedMessages,
        parentTicketId,
      } = req.body || {};

      const ticket = await service.createTicket(getDb(), {
        userId: req.user.id,
        userRole: req.user.role,
        category,
        subject,
        description,
        priority,
        referenceCode,
        aiConversationId,
        selectedMessages,
        parentTicketId,
      });

      return res.status(201).json({ ticket });
    } catch (err) {
      if ([400, 403, 404].includes(err.status)) {
        return res.status(err.status).json({ message: err.message });
      }
      return next(err);
    }
  };

  const listTickets = async (req, res, next) => {
    try {
      const tickets = await service.listTickets(getDb(), {
        userId: req.user.id,
        role: req.user.role,
        status: req.query.status,
        priority: req.query.priority,
        limit: req.query.limit,
        offset: req.query.offset,
      });
      return res.json({ tickets });
    } catch (err) {
      return next(err);
    }
  };

  const getTicket = async (req, res, next) => {
    try {
      const ticketId = Number(req.params.id);
      if (!Number.isInteger(ticketId)) return res.status(400).json({ message: 'Invalid ticket ID.' });

      const data = await service.getTicket(getDb(), {
        ticketId,
        userId: req.user.id,
        role: req.user.role,
      });
      if (!data) return res.status(404).json({ message: 'Support ticket not found.' });
      return res.json(data);
    } catch (err) {
      if ([400, 403, 404].includes(err.status)) {
        return res.status(err.status).json({ message: err.message });
      }
      return next(err);
    }
  };

  const replyTicket = async (req, res, next) => {
    try {
      const ticketId = Number(req.params.id);
      if (!Number.isInteger(ticketId)) return res.status(400).json({ message: 'Invalid ticket ID.' });

      const createdMsg = await service.replyTicket(getDb(), {
        ticketId,
        userId: req.user.id,
        role: req.user.role,
        message: req.body?.message,
      });
      return res.status(201).json({ message: createdMsg });
    } catch (err) {
      if ([400, 403, 404].includes(err.status)) {
        return res.status(err.status).json({ message: err.message });
      }
      return next(err);
    }
  };

  const assignTicket = async (req, res, next) => {
    try {
      const ticketId = Number(req.params.id);
      if (!Number.isInteger(ticketId)) return res.status(400).json({ message: 'Invalid ticket ID.' });

      const ticket = await service.assignTicket(getDb(), {
        ticketId,
        actorId: req.user.id,
        actorRole: req.user.role,
        assignedSupportId:
          req.body?.assignedSupportId === undefined ? req.user.id : req.body.assignedSupportId,
        reason: req.body?.reason,
      });
      return res.json({ ticket });
    } catch (err) {
      if ([400, 403, 404].includes(err.status)) {
        return res.status(err.status).json({ message: err.message });
      }
      return next(err);
    }
  };

  const updateTicketStatus = async (req, res, next) => {
    try {
      const ticketId = Number(req.params.id);
      if (!Number.isInteger(ticketId)) return res.status(400).json({ message: 'Invalid ticket ID.' });

      const ticket = await service.updateTicketStatus(getDb(), {
        ticketId,
        actorId: req.user.id,
        actorRole: req.user.role,
        newStatus: req.body?.status,
        reason: req.body?.reason,
      });
      return res.json({ ticket });
    } catch (err) {
      if ([400, 403, 404].includes(err.status)) {
        return res.status(err.status).json({ message: err.message });
      }
      return next(err);
    }
  };

  const listSupportAgents = async (req, res, next) => {
    try {
      const agents = await service.listSupportAgents(getDb(), { actorRole: req.user.role });
      return res.json({ agents });
    } catch (err) {
      if (err.status === 403) return res.status(403).json({ message: err.message });
      return next(err);
    }
  };

  const submitFeedback = async (req, res, next) => {
    try {
      const platformSupportService = require('../services/platform/platformSupportService');
      const data = await platformSupportService.createFeedbackEntry(getDb(), {
        userId: req.user.id,
        category: req.body?.category,
        rating: req.body?.rating,
        sentiment: req.body?.sentiment,
        summary: req.body?.summary,
        details: req.body?.details,
        sourceChannel: 'IN_APP',
      });
      return res.status(201).json(data);
    } catch (err) {
      if ([400, 403, 404].includes(err.status)) {
        return res.status(err.status).json({ message: err.message });
      }
      return next(err);
    }
  };

  return {
    createTicket,
    listTickets,
    getTicket,
    replyTicket,
    assignTicket,
    updateTicketStatus,
    listSupportAgents,
    submitFeedback,
  };
}

const defaultController = createSupportController();

module.exports = {
  ...defaultController,
  createSupportController,
};
