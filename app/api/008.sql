-- Immutable revision contents; only active date coverage changes when editing future plans.
CREATE TABLE IF NOT EXISTS task_series_revisions (
 owner_id uuid NOT NULL,
 series_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 from_day date NOT NULL CHECK(from_day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 through_day date CHECK(through_day>=from_day AND through_day<=DATE '9999-12-31'),
 active boolean NOT NULL DEFAULT true,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 details text CHECK(length(details) BETWEEN 1 AND 4000),
 show_on_calendar boolean NOT NULL DEFAULT false,
 rule jsonb NOT NULL CHECK(jsonb_typeof(rule)='object'),
 PRIMARY KEY(owner_id,series_id,revision),
 FOREIGN KEY(owner_id,series_id) REFERENCES task_series(owner_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS task_series_active_revisions ON task_series_revisions(owner_id,series_id,from_day) WHERE active;
-- 007 already validated all rules and had no edit operation. Preserve each
-- existing original date and completion version when adding its snapshot.
INSERT INTO task_series_revisions(owner_id,series_id,revision,from_day,title,details,show_on_calendar,rule)
 SELECT owner_id,id,version,(rule->>'start_day')::date,title,details,show_on_calendar,rule
 FROM task_series ON CONFLICT DO NOTHING;
ALTER TABLE task_occurrence_states ADD COLUMN IF NOT EXISTS revision integer;
ALTER TABLE task_occurrence_states ADD COLUMN IF NOT EXISTS display_day date;
ALTER TABLE task_occurrence_states ADD COLUMN IF NOT EXISTS overrides jsonb NOT NULL DEFAULT '{}' CHECK(jsonb_typeof(overrides)='object');
ALTER TABLE task_occurrence_states ADD COLUMN IF NOT EXISTS cancelled boolean NOT NULL DEFAULT false;
ALTER TABLE task_occurrence_states ADD COLUMN IF NOT EXISTS added boolean NOT NULL DEFAULT false;
UPDATE task_occurrence_states s SET revision=t.version FROM task_series t
 WHERE s.owner_id=t.owner_id AND s.series_id=t.id AND s.revision IS NULL;
UPDATE task_occurrence_states SET display_day=original_day WHERE display_day IS NULL;
ALTER TABLE task_occurrence_states ALTER COLUMN revision SET NOT NULL;
ALTER TABLE task_occurrence_states ALTER COLUMN display_day SET NOT NULL;
ALTER TABLE task_occurrence_states DROP CONSTRAINT IF EXISTS task_occurrence_revision_fk;
ALTER TABLE task_occurrence_states ADD CONSTRAINT task_occurrence_revision_fk
 FOREIGN KEY(owner_id,series_id,revision) REFERENCES task_series_revisions(owner_id,series_id,revision) ON DELETE CASCADE;
ALTER TABLE task_occurrence_states DROP CONSTRAINT IF EXISTS task_occurrence_display_valid;
ALTER TABLE task_occurrence_states ADD CONSTRAINT task_occurrence_display_valid
 CHECK(display_day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31' AND (NOT cancelled OR completed_at IS NULL));
CREATE INDEX IF NOT EXISTS task_occurrences_display ON task_occurrence_states(owner_id,series_id,display_day,original_day);
