-- Habits are independent plans, never automatically inserted into tasks or factual logs.
CREATE TABLE IF NOT EXISTS habits (
 owner_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 id uuid NOT NULL,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 details text CHECK(length(details) BETWEEN 1 AND 4000),
 time_zone text NOT NULL CHECK(length(time_zone) BETWEEN 1 AND 128),
 rule jsonb NOT NULL CHECK(jsonb_typeof(rule)='object'),
 mode text NOT NULL CHECK(mode IN ('active','paused','archived')),
 effective_from date NOT NULL CHECK(effective_from BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 version integer NOT NULL CHECK(version>0),
 state_epoch bigint NOT NULL DEFAULT 0 CHECK(state_epoch>=0),
 PRIMARY KEY(owner_id,id)
);
CREATE TABLE IF NOT EXISTS habit_revisions (
 owner_id uuid NOT NULL,
 habit_id uuid NOT NULL,
 revision integer NOT NULL CHECK(revision>0),
 from_day date NOT NULL CHECK(from_day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 through_day date CHECK(through_day>=from_day AND through_day<=DATE '9999-12-31'),
 active boolean NOT NULL DEFAULT true,
 title text NOT NULL CHECK(length(title) BETWEEN 1 AND 160),
 details text CHECK(length(details) BETWEEN 1 AND 4000),
 rule jsonb NOT NULL CHECK(jsonb_typeof(rule)='object'),
 mode text NOT NULL CHECK(mode IN ('active','paused','archived')),
 PRIMARY KEY(owner_id,habit_id,revision),
 FOREIGN KEY(owner_id,habit_id) REFERENCES habits(owner_id,id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS habit_revisions_active ON habit_revisions(owner_id,habit_id,from_day) WHERE active;
-- Virtual scheduled dates have no row and version zero. Explicit completion,
-- reopen, day off, restore and extra plan retain versioned state and original day.
CREATE TABLE IF NOT EXISTS habit_day_states (
 owner_id uuid NOT NULL,
 habit_id uuid NOT NULL,
 day date NOT NULL CHECK(day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 revision integer NOT NULL CHECK(revision>0),
 version integer NOT NULL CHECK(version>0),
 completed_at timestamptz,
 skipped boolean NOT NULL DEFAULT false,
 added boolean NOT NULL DEFAULT false,
 PRIMARY KEY(owner_id,habit_id,day),
 FOREIGN KEY(owner_id,habit_id,revision) REFERENCES habit_revisions(owner_id,habit_id,revision) ON DELETE CASCADE,
 CHECK(NOT skipped OR completed_at IS NULL)
);
