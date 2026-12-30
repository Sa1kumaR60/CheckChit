-- Migration 040: W2-B Batch 5 Member Position Interchange
-- Fixed chits (CF1/CF2) mutual-consent + organizer-approved position swap workflow.
-- Strictly non-financial: no wallet, payment, payout, or ledger mutations.

CREATE TABLE IF NOT EXISTS position_interchange_requests (
  interchange_request_id BIGINT PRIMARY KEY AUTO_INCREMENT,
  chit_id INT NOT NULL,
  initiator_member_id INT NOT NULL,
  target_member_id INT NOT NULL,
  initiator_original_month INT NOT NULL,
  target_original_month INT NOT NULL,
  initiator_slot_id INT NOT NULL,
  target_slot_id INT NOT NULL,
  initiator_consent_status ENUM('ACCEPTED', 'WITHDRAWN') NOT NULL DEFAULT 'ACCEPTED',
  initiator_consented_at DATETIME NOT NULL,
  initiator_auth_reference VARCHAR(64) NOT NULL,
  target_consent_status ENUM('PENDING', 'ACCEPTED', 'REJECTED', 'WITHDRAWN') NOT NULL DEFAULT 'PENDING',
  target_responded_at DATETIME NULL,
  target_decision_note VARCHAR(255) NULL,
  target_auth_reference VARCHAR(64) NULL,
  organizer_decision ENUM('PENDING', 'APPROVED', 'REJECTED') NOT NULL DEFAULT 'PENDING',
  organizer_decided_by INT NULL,
  organizer_decided_at DATETIME NULL,
  organizer_decision_note VARCHAR(255) NULL,
  organizer_auth_reference VARCHAR(64) NULL,
  status ENUM(
    'PENDING_SECOND_MEMBER_CONSENT',
    'PENDING_ORGANIZER_APPROVAL',
    'COMPLETED',
    'REJECTED',
    'WITHDRAWN',
    'EXPIRED',
    'CANCELLED'
  ) NOT NULL DEFAULT 'PENDING_SECOND_MEMBER_CONSENT',
  active_initiator_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
      THEN CONCAT(chit_id, ':', initiator_member_id) ELSE NULL END
  ) STORED,
  active_target_key VARCHAR(64) GENERATED ALWAYS AS (
    CASE WHEN status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
      THEN CONCAT(chit_id, ':', target_member_id) ELSE NULL END
  ) STORED,
  early_payment_check_passed TINYINT(1) NOT NULL DEFAULT 1,
  overdue_clearance_check_passed TINYINT(1) NOT NULL DEFAULT 1,
  eligibility_snapshot_json JSON NULL,
  request_reason VARCHAR(255) NULL,
  cancellation_reason VARCHAR(255) NULL,
  expires_at DATETIME NOT NULL,
  completed_at DATETIME NULL,
  client_request_key VARCHAR(80) NOT NULL,
  requested_by INT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,

  UNIQUE KEY uq_pir_idempotency (requested_by, client_request_key),
  UNIQUE KEY uq_pir_active_initiator (active_initiator_key),
  UNIQUE KEY uq_pir_active_target (active_target_key),
  UNIQUE KEY uq_pir_init_ref (initiator_auth_reference),
  UNIQUE KEY uq_pir_target_ref (target_auth_reference),
  UNIQUE KEY uq_pir_org_ref (organizer_auth_reference),
  INDEX ix_pir_chit_status (chit_id, status),
  INDEX ix_pir_initiator (chit_id, initiator_member_id, status),
  INDEX ix_pir_target (chit_id, target_member_id, status),
  INDEX ix_pir_expiry (status, expires_at),

  CONSTRAINT chk_pir_distinct_members CHECK (initiator_member_id <> target_member_id),
  CONSTRAINT chk_pir_distinct_months CHECK (
    initiator_original_month > 0
    AND target_original_month > 0
    AND initiator_original_month <> target_original_month
    AND initiator_slot_id <> target_slot_id
  ),
  CONSTRAINT chk_pir_requested_by CHECK (requested_by = initiator_member_id),
  CONSTRAINT chk_pir_expiry_window CHECK (expires_at > initiator_consented_at),
  CONSTRAINT chk_pir_nonsecret_refs CHECK (
    CHAR_LENGTH(TRIM(initiator_auth_reference)) BETWEEN 12 AND 64
    AND initiator_auth_reference NOT LIKE 'eyJ%'
    AND (target_auth_reference IS NULL OR (CHAR_LENGTH(TRIM(target_auth_reference)) BETWEEN 12 AND 64 AND target_auth_reference NOT LIKE 'eyJ%'))
    AND (organizer_auth_reference IS NULL OR (CHAR_LENGTH(TRIM(organizer_auth_reference)) BETWEEN 12 AND 64 AND organizer_auth_reference NOT LIKE 'eyJ%'))
  ),
  CONSTRAINT chk_pir_completion_requires_consents CHECK (
    status <> 'COMPLETED'
    OR (
      initiator_consent_status = 'ACCEPTED'
      AND target_consent_status = 'ACCEPTED'
      AND organizer_decision = 'APPROVED'
      AND organizer_decided_by IS NOT NULL
      AND organizer_decided_at IS NOT NULL
      AND early_payment_check_passed = 1
      AND overdue_clearance_check_passed = 1
      AND completed_at IS NOT NULL
    )
  ),
  CONSTRAINT fk_pir_chit FOREIGN KEY (chit_id) REFERENCES chits(chit_id),
  CONSTRAINT fk_pir_initiator FOREIGN KEY (initiator_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_target FOREIGN KEY (target_member_id) REFERENCES users(user_id),
  CONSTRAINT fk_pir_init_slot FOREIGN KEY (initiator_slot_id) REFERENCES chit_member_slots(slot_id),
  CONSTRAINT fk_pir_target_slot FOREIGN KEY (target_slot_id) REFERENCES chit_member_slots(slot_id),
  CONSTRAINT fk_pir_organizer FOREIGN KEY (organizer_decided_by) REFERENCES users(user_id)
) ENGINE=InnoDB;

DROP TRIGGER IF EXISTS trg_pir_one_active_per_member_bi;
CREATE TRIGGER trg_pir_one_active_per_member_bi
BEFORE INSERT ON position_interchange_requests
FOR EACH ROW
SET NEW.initiator_original_month = CASE
  WHEN NEW.status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
    AND EXISTS (
      SELECT 1 FROM position_interchange_requests pir
      WHERE pir.chit_id = NEW.chit_id
        AND pir.status IN ('PENDING_SECOND_MEMBER_CONSENT', 'PENDING_ORGANIZER_APPROVAL')
        AND (
          pir.initiator_member_id IN (NEW.initiator_member_id, NEW.target_member_id)
          OR pir.target_member_id IN (NEW.initiator_member_id, NEW.target_member_id)
        )
    )
  THEN -1
  ELSE NEW.initiator_original_month
END;

DROP TRIGGER IF EXISTS trg_pir_immutable_terminal;
CREATE TRIGGER trg_pir_immutable_terminal
BEFORE UPDATE ON position_interchange_requests
FOR EACH ROW
SET NEW.initiator_original_month = CASE
  WHEN OLD.chit_id <> NEW.chit_id
    OR OLD.initiator_member_id <> NEW.initiator_member_id
    OR OLD.target_member_id <> NEW.target_member_id
    OR OLD.initiator_original_month <> NEW.initiator_original_month
    OR OLD.target_original_month <> NEW.target_original_month
    OR OLD.initiator_slot_id <> NEW.initiator_slot_id
    OR OLD.target_slot_id <> NEW.target_slot_id
    OR OLD.requested_by <> NEW.requested_by
    OR OLD.client_request_key <> NEW.client_request_key
    OR OLD.status IN ('COMPLETED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED')
    OR NOT (
      (OLD.status = NEW.status)
      OR (OLD.status = 'PENDING_SECOND_MEMBER_CONSENT' AND NEW.status IN ('PENDING_ORGANIZER_APPROVAL', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED'))
      OR (OLD.status = 'PENDING_ORGANIZER_APPROVAL' AND NEW.status IN ('COMPLETED', 'REJECTED', 'WITHDRAWN', 'EXPIRED', 'CANCELLED'))
    )
    OR (NEW.status = 'COMPLETED' AND (
      OLD.status <> 'PENDING_ORGANIZER_APPROVAL'
      OR NEW.initiator_consent_status <> 'ACCEPTED'
      OR NEW.target_consent_status <> 'ACCEPTED'
      OR NEW.organizer_decision <> 'APPROVED'
    ))
  THEN -1
  ELSE NEW.initiator_original_month
END;

DROP TRIGGER IF EXISTS trg_pir_no_delete;
CREATE TRIGGER trg_pir_no_delete
BEFORE DELETE ON position_interchange_requests
FOR EACH ROW
SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT = 'position_interchange_requests is append-only audit history: deletes are forbidden';
