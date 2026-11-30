-- SurfSync Mail: support enquiries from the public Support page (2026-11-28).
-- Optional: the API creates this table on the first enquiry. Safe to run more than once; adds one table only.

USE surfsync_mail;

CREATE TABLE IF NOT EXISTS support_enquiries (
  id VARCHAR(32) NOT NULL PRIMARY KEY,
  full_name VARCHAR(120) NOT NULL,
  email VARCHAR(160) NOT NULL,
  company_name VARCHAR(160) NULL,
  phone VARCHAR(20) NULL,
  enquiry_type VARCHAR(20) NOT NULL,
  subject VARCHAR(200) NOT NULL,
  message TEXT NOT NULL,
  status ENUM('new','in_progress','resolved','spam') NOT NULL DEFAULT 'new',
  ip_address VARCHAR(45) NULL,
  user_agent VARCHAR(500) NULL,
  created_at DATETIME(3) NOT NULL,
  updated_at DATETIME(3) NOT NULL,
  KEY support_status (status, created_at),
  KEY support_email (email, created_at)
);
