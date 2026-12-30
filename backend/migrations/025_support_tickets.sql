ALTER TABLE users
  MODIFY COLUMN role ENUM('ADMIN', 'MEMBER', 'SUPPORT_ADMIN') NOT NULL;

CREATE TABLE IF NOT EXISTS support_tickets (
  ticket_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ticket_code VARCHAR(24) NOT NULL UNIQUE,
  user_id INT NOT NULL,
  user_role ENUM('MEMBER', 'ADMIN', 'SUPPORT_ADMIN') NOT NULL,
  category VARCHAR(60) NOT NULL,
  priority ENUM('LOW', 'MEDIUM', 'HIGH') NOT NULL DEFAULT 'MEDIUM',
  reference_code VARCHAR(100) NULL,
  subject VARCHAR(150) NOT NULL,
  description TEXT NOT NULL,
  attached_transcript_json JSON NULL,
  ai_conversation_id BIGINT NULL,
  parent_ticket_id BIGINT NULL,
  status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NOT NULL DEFAULT 'OPEN',
  assigned_support_id INT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX ix_ticket_owner (user_id, status, updated_at DESC),
  INDEX ix_ticket_queue (status, priority, updated_at DESC),
  CONSTRAINT fk_ticket_user FOREIGN KEY (user_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_conv FOREIGN KEY (ai_conversation_id) REFERENCES ai_conversations(conversation_id) ON DELETE SET NULL,
  CONSTRAINT fk_ticket_parent FOREIGN KEY (parent_ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE SET NULL,
  CONSTRAINT fk_ticket_assignee FOREIGN KEY (assigned_support_id) REFERENCES users(user_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS support_ticket_messages (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ticket_id BIGINT NOT NULL,
  sender_id INT NOT NULL,
  sender_role ENUM('MEMBER', 'ADMIN', 'SUPPORT_ADMIN') NOT NULL,
  message TEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ticket_msg (ticket_id, id ASC),
  CONSTRAINT fk_ticket_msg_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_msg_sender FOREIGN KEY (sender_id) REFERENCES users(user_id) ON DELETE RESTRICT
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS support_ticket_audit_logs (
  id BIGINT PRIMARY KEY AUTO_INCREMENT,
  ticket_id BIGINT NOT NULL,
  ticket_message_id BIGINT NULL,
  event_type ENUM('CREATED', 'ASSIGNED', 'STATUS_CHANGED', 'REPLIED') NOT NULL,
  previous_status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NULL,
  new_status ENUM('OPEN', 'IN_PROGRESS', 'RESOLVED') NULL,
  previous_assigned_id INT NULL,
  new_assigned_id INT NULL,
  actor_id INT NOT NULL,
  reason VARCHAR(255) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX ix_ticket_audit_timeline (ticket_id, id ASC),
  INDEX ix_ticket_audit_actor (actor_id, created_at DESC),
  CONSTRAINT fk_ticket_audit_ticket FOREIGN KEY (ticket_id) REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,
  CONSTRAINT fk_ticket_audit_msg FOREIGN KEY (ticket_message_id) REFERENCES support_ticket_messages(id) ON DELETE SET NULL,
  CONSTRAINT fk_ticket_audit_prev_assignee FOREIGN KEY (previous_assigned_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_audit_new_assignee FOREIGN KEY (new_assigned_id) REFERENCES users(user_id) ON DELETE RESTRICT,
  CONSTRAINT fk_ticket_audit_actor FOREIGN KEY (actor_id) REFERENCES users(user_id) ON DELETE RESTRICT
) ENGINE=InnoDB;
