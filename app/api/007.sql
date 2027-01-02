-- Separate recurring-task templates: never convert, duplicate, or modify legacy tasks.
-- A concrete occurrence is a local Gregorian date within an immutable rule.
CREATE TABLE IF NOT EXISTS task_series (
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 id uuid NOT NULL,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 details text CHECK(length(details) BETWEEN 1 AND 4000),
 show_on_calendar boolean NOT NULL DEFAULT false,
 rule jsonb NOT NULL CHECK(jsonb_typeof(rule)='object'),
 version integer NOT NULL DEFAULT 1 CHECK(version>0),
 PRIMARY KEY(owner_id,id)
);
-- Missing row is virtual, incomplete version 0. Keep a versioned tombstone
-- after reopen, so a stale completion cannot become valid again (ABA).
CREATE TABLE IF NOT EXISTS task_occurrence_states (
 owner_id uuid NOT NULL,
 series_id uuid NOT NULL,
 original_day date NOT NULL CHECK(original_day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 version integer NOT NULL CHECK(version>0),
 completed_at timestamptz,
 PRIMARY KEY(owner_id,series_id,original_day),
 FOREIGN KEY(owner_id,series_id) REFERENCES task_series(owner_id,id) ON DELETE CASCADE
);
