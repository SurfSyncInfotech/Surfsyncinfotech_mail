-- SurfSync Mail: calendar event attendees and invitations (2026-12-01).
-- Adds two columns to calendar_events: attendees (JSON list of emails) and sequence (iCalendar update counter).
-- Optional: the API adds them automatically on first use. Safe to run more than once; only adds, never removes.

USE surfsync_mail;

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendar_events' AND COLUMN_NAME = 'attendees') = 0,
  'ALTER TABLE calendar_events ADD COLUMN attendees JSON NULL',
  'SELECT ''calendar_events.attendees already exists'' AS note'
);
PREPARE step FROM @sql; EXECUTE step; DEALLOCATE PREPARE step;

SET @sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'calendar_events' AND COLUMN_NAME = 'sequence') = 0,
  'ALTER TABLE calendar_events ADD COLUMN sequence INT NOT NULL DEFAULT 0',
  'SELECT ''calendar_events.sequence already exists'' AS note'
);
PREPARE step FROM @sql; EXECUTE step; DEALLOCATE PREPARE step;

SELECT COUNT(*) AS events_now FROM calendar_events;
