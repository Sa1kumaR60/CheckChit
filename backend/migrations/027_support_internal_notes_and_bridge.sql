-- Migration 027: Isolated Support Ticket Internal Notes Table + Non-Breaking Staff Bridge Columns
-- Additive only: preserves existing support_tickets, support_ticket_messages, and subscription_changes behavior.

CREATE TABLE IF NOT EXISTS support_ticket_internal_notes (
  note_id BIGINT AUTO_INCREMENT PRIMARY KEY,
  ticket_id BIGINT NOT NULL,
  author_staff_id BIGINT NOT NULL,
  note_text TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ticket_internal_notes (ticket_id, note_id ASC),
  INDEX ix_ticket_internal_notes_author (author_staff_id, created_at DESC),
  CONSTRAINT fk_internal_note_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,
  CONSTRAINT fk_internal_note_staff FOREIGN KEY (author_staff_id) REFERENCES platform_staff(staff_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

-- Nullable additive columns below are guarded idempotently in scripts/run_migration_027.js
-- ALTER TABLE support_tickets ADD COLUMN assigned_staff_id BIGINT NULL;
-- CREATE INDEX ix_ticket_assigned_staff ON support_tickets (assigned_staff_id, status, updated_at DESC);
-- ALTER TABLE support_tickets ADD CONSTRAINT fk_ticket_assigned_staff FOREIGN KEY (assigned_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL;
-- ALTER TABLE subscription_changes ADD COLUMN reviewed_by_staff_id BIGINT NULL;
-- CREATE INDEX ix_sub_change_reviewed_staff ON subscription_changes (reviewed_by_staff_id, created_at DESC);
-- ALTER TABLE subscription_changes ADD CONSTRAINT fk_sub_change_reviewed_staff FOREIGN KEY (reviewed_by_staff_id) REFERENCES platform_staff(staff_id) ON DELETE SET NULL;
