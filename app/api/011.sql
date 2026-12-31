-- DEV finance fact ledger. No inherited balances, destructive edits or new
-- runtime grants. A transfer has exactly two postings plus an optional fee.
CREATE TABLE finance_accounts (
 owner_id uuid NOT NULL REFERENCES users(id) CHECK(owner_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
 id uuid NOT NULL CHECK(id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
 currency text NOT NULL CHECK(currency IN ('RUB','USD','EUR','GBP','CNY','JPY','KZT','CHF','KWD')),
 opened_day date NOT NULL CHECK(opened_day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 initial_name text NOT NULL CHECK(length(initial_name) BETWEEN 1 AND 100 AND btrim(initial_name)=initial_name AND initial_name !~ '[[:cntrl:]]'),
 opening_action text NOT NULL DEFAULT 'open_account' CHECK(opening_action='open_account'),
 PRIMARY KEY(owner_id,id),
 UNIQUE(owner_id,id,currency)
);
CREATE TABLE finance_events (
 owner_id uuid NOT NULL REFERENCES users(id) CHECK(owner_id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
 id uuid NOT NULL CHECK(id::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
 version int NOT NULL CHECK(version>0),
 request_key uuid NOT NULL CHECK(request_key::text ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'),
 day date NOT NULL CHECK(day BETWEEN DATE '0001-01-01' AND DATE '9999-12-31'),
 recorded_at timestamptz NOT NULL CHECK(recorded_at >= TIMESTAMPTZ '0001-01-01T00:00:00Z' AND recorded_at < TIMESTAMPTZ '10000-01-01T00:00:00Z' AND recorded_at=date_trunc('milliseconds',recorded_at)),
 source text NOT NULL CHECK(source IN ('web','mcp')),
 action text NOT NULL CHECK(action IN ('open_account','rename_account','archive_account','reopen_account','income','expense','transfer','refund','adjust_balance','reverse')),
 account_id uuid,
 currency text,
 counter_account_id uuid,
 counter_currency text,
 related_id uuid,
 related_action text,
 name text CHECK(length(name) BETWEEN 1 AND 100 AND btrim(name)=name AND name !~ '[[:cntrl:]]'),
 amount_minor bigint CHECK(amount_minor>=-9223372036854775807),
 counter_minor bigint CHECK(counter_minor>0),
 fee_minor bigint CHECK(fee_minor>0),
 memo text CHECK(length(memo) BETWEEN 1 AND 240 AND btrim(memo)=memo AND memo !~ '[[:cntrl:]]'),
 reason text CHECK(length(reason) BETWEEN 1 AND 240 AND btrim(reason)=reason AND reason !~ '[[:cntrl:]]'),
 PRIMARY KEY(owner_id,id),
 UNIQUE(owner_id,version),
 UNIQUE(owner_id,request_key),
 UNIQUE(owner_id,id,action),
 UNIQUE(owner_id,id,action,currency),
 FOREIGN KEY(owner_id,account_id,currency) REFERENCES finance_accounts(owner_id,id,currency),
 FOREIGN KEY(owner_id,counter_account_id,counter_currency) REFERENCES finance_accounts(owner_id,id,currency),
 FOREIGN KEY(owner_id,related_id,related_action) REFERENCES finance_events(owner_id,id,action),
 -- NULL currency only for reversal; refund must match the original expense currency.
 FOREIGN KEY(owner_id,related_id,related_action,currency) REFERENCES finance_events(owner_id,id,action,currency),
 FOREIGN KEY(owner_id,request_key) REFERENCES receipts(owner_id,key) DEFERRABLE INITIALLY DEFERRED,
 CHECK((account_id IS NOT NULL)=(action<>'reverse') AND (currency IS NOT NULL)=(action<>'reverse')),
 CHECK((counter_account_id IS NOT NULL)=(action='transfer') AND (counter_currency IS NOT NULL)=(action='transfer')),
 CHECK((related_id IS NOT NULL)=(action IN ('refund','reverse')) AND (related_action IS NOT NULL)=(action IN ('refund','reverse'))),
 CHECK((name IS NOT NULL)=(action IN ('open_account','rename_account'))),
 CHECK((amount_minor IS NOT NULL)=(action IN ('open_account','income','expense','transfer','refund','adjust_balance'))),
 CHECK((counter_minor IS NOT NULL)=(action='transfer')),
 CHECK(fee_minor IS NULL OR action='transfer'),
 CHECK(memo IS NULL OR action IN ('income','expense','transfer','refund')),
 CHECK((reason IS NOT NULL)=(action IN ('adjust_balance','reverse'))),
 CHECK(action<>'open_account' OR account_id=id),
 CHECK(action NOT IN ('income','expense','transfer','refund') OR amount_minor>0),
 CHECK(action<>'adjust_balance' OR amount_minor<>0),
 CHECK(action<>'transfer' OR (account_id<>counter_account_id AND (currency<>counter_currency OR amount_minor=counter_minor))),
 CHECK(action<>'refund' OR related_action='expense'),
 CHECK(action<>'reverse' OR related_action IN ('income','expense','transfer','refund','adjust_balance'))
);
ALTER TABLE finance_accounts ADD CONSTRAINT finance_account_opening
 FOREIGN KEY(owner_id,id,opening_action) REFERENCES finance_events(owner_id,id,action)
 DEFERRABLE INITIALLY DEFERRED;
CREATE UNIQUE INDEX finance_one_reversal ON finance_events(owner_id,related_id) WHERE action='reverse';
CREATE INDEX finance_owner_days ON finance_events(owner_id,day,version);
CREATE INDEX finance_account_events ON finance_events(owner_id,account_id,version DESC);
CREATE INDEX finance_counter_events ON finance_events(owner_id,counter_account_id,version DESC);
CREATE INDEX finance_linked_events ON finance_events(owner_id,related_id,action,day,version);
CREATE TABLE finance_postings (
 owner_id uuid NOT NULL,
 event_id uuid NOT NULL,
 leg int NOT NULL CHECK(leg BETWEEN 1 AND 3),
 account_id uuid NOT NULL,
 currency text NOT NULL,
 delta_minor bigint NOT NULL CHECK(delta_minor>=-9223372036854775807),
 kind text NOT NULL CHECK(kind IN ('opening','income','expense','transfer_in','transfer_out','fee','refund','correction')),
 PRIMARY KEY(owner_id,event_id,leg),
 FOREIGN KEY(owner_id,event_id) REFERENCES finance_events(owner_id,id),
 FOREIGN KEY(owner_id,account_id,currency) REFERENCES finance_accounts(owner_id,id,currency),
 CHECK(kind='opening' OR delta_minor<>0)
);
CREATE INDEX finance_account_postings ON finance_postings(owner_id,account_id,event_id);

-- Append-only in DEV too. No SECURITY DEFINER and no public function grants.
CREATE FUNCTION finance_deny_rewrite() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'Finance ledger is append-only' USING ERRCODE='23514';
END;
$$;
CREATE TRIGGER finance_accounts_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON finance_accounts
 FOR EACH STATEMENT EXECUTE FUNCTION finance_deny_rewrite();
CREATE TRIGGER finance_events_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON finance_events
 FOR EACH STATEMENT EXECUTE FUNCTION finance_deny_rewrite();
CREATE TRIGGER finance_postings_append_only BEFORE UPDATE OR DELETE OR TRUNCATE ON finance_postings
 FOR EACH STATEMENT EXECUTE FUNCTION finance_deny_rewrite();

-- Account row can be inserted before a deferred opening FK. A later
-- non-opening operation must observe the exact complete earlier opening,
-- not merely the preinserted account identity. This also covers direct SQL
-- multiple events in one transaction (no causal inversion).
CREATE FUNCTION finance_account_opened(p_owner uuid,p_account uuid,p_before int) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(
   SELECT 1 FROM finance_accounts a
   JOIN finance_events opening ON opening.owner_id=a.owner_id AND opening.id=a.id
      AND opening.action='open_account' AND opening.account_id=a.id
      AND opening.currency=a.currency AND opening.name=a.initial_name AND opening.day=a.opened_day
      AND opening.version<p_before
   JOIN finance_postings leg ON leg.owner_id=opening.owner_id AND leg.event_id=opening.id
      AND leg.leg=1 AND leg.account_id=a.id AND leg.currency=a.currency
      AND leg.kind='opening' AND leg.delta_minor=opening.amount_minor
   JOIN receipts r ON r.owner_id=opening.owner_id AND r.key=opening.request_key
      AND jsonb_typeof(r.payload)='string' AND length(r.payload #>> '{}')=64
      AND (r.payload #>> '{}') ~ '^[0-9a-f]{64}$'
      AND r.result=jsonb_build_object('type','finance_ledger.v1','event_id',opening.id::text,'version',opening.version)
   WHERE a.owner_id=p_owner AND a.id=p_account
   AND NOT EXISTS(SELECT 1 FROM finance_postings extra
     WHERE extra.owner_id=opening.owner_id AND extra.event_id=opening.id AND extra.leg<>1)
 );
$$;
CREATE FUNCTION finance_account_live(p_owner uuid,p_account uuid,p_day date,p_before int) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT finance_account_opened(p_owner,p_account,p_before) AND coalesce((
   SELECT coalesce(lifecycle.action<>'archive_account',true)
      AND p_day>=coalesce(lifecycle.day,a.opened_day)
   FROM finance_accounts a
   LEFT JOIN LATERAL (
     SELECT e.action,e.day FROM finance_events e
     WHERE e.owner_id=a.owner_id AND e.account_id=a.id AND e.action IN ('archive_account','reopen_account')
     ORDER BY e.version DESC LIMIT 1
   ) lifecycle ON true
   WHERE a.owner_id=p_owner AND a.id=p_account
 ),false);
$$;

-- DB admission also serializes direct INSERT and verifies linked refund
-- prefixes. The service uses the same lock and returns typed business errors
-- before writing; direct SQL cannot bypass the invariants.
CREATE FUNCTION finance_admit_event() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
 prior bigint;
 prior_id uuid;
 a finance_accounts%ROWTYPE;
 target finance_events%ROWTYPE;
 lifecycle text;
 latest date;
 cap bigint;
BEGIN
 -- Same lock order as service: lock active identity before owner ledger
 -- advisory lock, so deactivation cannot race direct admission.
 PERFORM 1 FROM users WHERE id=NEW.owner_id AND active FOR SHARE;
 IF NOT FOUND THEN RAISE EXCEPTION 'Finance owner unavailable' USING ERRCODE='23514'; END IF;
 PERFORM pg_advisory_xact_lock(hashtextextended('finance_ledger:' || NEW.owner_id::text,0));
 SELECT id,version INTO prior_id,prior FROM finance_events WHERE owner_id=NEW.owner_id ORDER BY version DESC LIMIT 1;
 IF FOUND THEN
   -- Another event in the same transaction must be complete before a later
   -- event can observe its state (e.g. original/archival/refund). Otherwise
   -- delayed postings could invalidate an intervening admission.
   PERFORM finance_assert_event(NEW.owner_id,prior_id);
 ELSE prior:=0; END IF;
 IF NEW.version::bigint<>prior+1 THEN
   RAISE EXCEPTION 'Finance revision not contiguous' USING ERRCODE='23514';
 END IF;
 IF NEW.action='open_account' THEN
   SELECT * INTO a FROM finance_accounts WHERE owner_id=NEW.owner_id AND id=NEW.account_id;
   IF NOT FOUND OR a.initial_name IS DISTINCT FROM NEW.name OR a.opened_day IS DISTINCT FROM NEW.day OR a.currency IS DISTINCT FROM NEW.currency THEN
      RAISE EXCEPTION 'Finance opening does not match account' USING ERRCODE='23514';
   END IF;
 ELSIF NEW.action IN ('rename_account','archive_account','reopen_account') THEN
   SELECT * INTO a FROM finance_accounts WHERE owner_id=NEW.owner_id AND id=NEW.account_id;
   IF NOT FOUND OR NOT finance_account_opened(NEW.owner_id,NEW.account_id,NEW.version) THEN
      RAISE EXCEPTION 'Finance opening unavailable' USING ERRCODE='23514'; END IF;
   SELECT greatest(a.opened_day,
     (SELECT max(day) FROM finance_events WHERE owner_id=NEW.owner_id AND account_id=NEW.account_id),
     (SELECT max(day) FROM finance_events WHERE owner_id=NEW.owner_id AND counter_account_id=NEW.account_id),
     (SELECT max(e.day) FROM finance_postings p JOIN finance_events e ON e.owner_id=p.owner_id AND e.id=p.event_id WHERE p.owner_id=NEW.owner_id AND p.account_id=NEW.account_id)
   ) INTO latest;
   IF NEW.day<latest THEN RAISE EXCEPTION 'Finance metadata date invalid' USING ERRCODE='23514'; END IF;
   SELECT action INTO lifecycle FROM finance_events
     WHERE owner_id=NEW.owner_id AND account_id=NEW.account_id AND action IN ('archive_account','reopen_account')
     ORDER BY version DESC LIMIT 1;
   IF NEW.action='archive_account' AND (
     lifecycle='archive_account' OR
     (SELECT coalesce(sum(delta_minor),0) FROM finance_postings WHERE owner_id=NEW.owner_id AND account_id=NEW.account_id)<>0
   ) THEN RAISE EXCEPTION 'Finance archive not permitted' USING ERRCODE='23514'; END IF;
   IF NEW.action='reopen_account' AND lifecycle IS DISTINCT FROM 'archive_account' THEN
     RAISE EXCEPTION 'Finance reopen not permitted' USING ERRCODE='23514';
   END IF;
 ELSIF NEW.action='reverse' THEN
   SELECT * INTO target FROM finance_events WHERE owner_id=NEW.owner_id AND id=NEW.related_id;
   IF NOT FOUND OR target.action IS DISTINCT FROM NEW.related_action OR NEW.day<target.day THEN
     RAISE EXCEPTION 'Finance reversal origin invalid' USING ERRCODE='23514';
   END IF;
   IF EXISTS(SELECT 1 FROM finance_postings p WHERE p.owner_id=NEW.owner_id AND p.event_id=target.id
     AND NOT finance_account_live(p.owner_id,p.account_id,NEW.day,NEW.version)) THEN
     RAISE EXCEPTION 'Finance reversal account inactive' USING ERRCODE='23514';
   END IF;
   IF target.action='expense' AND EXISTS(
     SELECT 1 FROM finance_events q
     LEFT JOIN finance_events r ON r.owner_id=q.owner_id AND r.related_id=q.id AND r.action='reverse'
     WHERE q.owner_id=NEW.owner_id AND q.related_id=target.id AND q.action='refund'
       AND (r.id IS NULL OR q.day>NEW.day OR r.day>NEW.day)
   ) THEN RAISE EXCEPTION 'Finance reversal has related refunds' USING ERRCODE='23514'; END IF;
 ELSIF NEW.action IN ('income','expense','transfer','refund','adjust_balance') THEN
   IF NOT finance_account_live(NEW.owner_id,NEW.account_id,NEW.day,NEW.version) OR
      (NEW.action='transfer' AND NOT finance_account_live(NEW.owner_id,NEW.counter_account_id,NEW.day,NEW.version)) THEN
     RAISE EXCEPTION 'Finance account inactive' USING ERRCODE='23514';
   END IF;
   IF NEW.action='refund' THEN
     SELECT * INTO target FROM finance_events WHERE owner_id=NEW.owner_id AND id=NEW.related_id AND action='expense';
     IF NOT FOUND OR target.currency IS DISTINCT FROM NEW.currency OR target.day>NEW.day OR
       EXISTS(SELECT 1 FROM finance_events r WHERE r.owner_id=NEW.owner_id AND r.action='reverse' AND r.related_id=NEW.related_id)
       THEN RAISE EXCEPTION 'Finance refund origin invalid' USING ERRCODE='23514'; END IF;
     cap := target.amount_minor;
     IF EXISTS(
       WITH movement AS (
         SELECT q.day,q.version,q.amount_minor::numeric AS delta FROM finance_events q
           WHERE q.owner_id=NEW.owner_id AND q.action='refund' AND q.related_id=NEW.related_id
         UNION ALL
         SELECT r.day,r.version,-q.amount_minor::numeric FROM finance_events q JOIN finance_events r
           ON r.owner_id=q.owner_id AND r.related_id=q.id AND r.action='reverse'
           WHERE q.owner_id=NEW.owner_id AND q.action='refund' AND q.related_id=NEW.related_id
         UNION ALL SELECT NEW.day,NEW.version,NEW.amount_minor::numeric
       ), prefix AS (
         SELECT sum(delta) OVER(ORDER BY day,version ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS outstanding FROM movement
       ) SELECT 1 FROM prefix WHERE outstanding<0 OR outstanding>cap
     ) THEN RAISE EXCEPTION 'Finance refund exceeds original' USING ERRCODE='23514'; END IF;
   END IF;
 END IF;
 RETURN NEW;
END;
$$;
CREATE TRIGGER finance_event_admission BEFORE INSERT ON finance_events FOR EACH ROW EXECUTE FUNCTION finance_admit_event();

-- Exact expected posting set, derived from typed immutable entry. Deferred
-- checks on both parent and child prevent partial/mismatched/more legs even
-- if a direct INSERT is attempted after a previously committed event.
CREATE FUNCTION finance_expected_postings(entry finance_events)
 RETURNS TABLE(leg int,account_id uuid,currency text,delta_minor bigint,kind text) LANGUAGE plpgsql STABLE AS $$
BEGIN
 CASE entry.action
 WHEN 'open_account' THEN RETURN QUERY SELECT 1,entry.account_id,entry.currency,entry.amount_minor,'opening'::text;
 WHEN 'income' THEN RETURN QUERY SELECT 1,entry.account_id,entry.currency,entry.amount_minor,'income'::text;
 WHEN 'expense' THEN RETURN QUERY SELECT 1,entry.account_id,entry.currency,-entry.amount_minor,'expense'::text;
 WHEN 'refund' THEN RETURN QUERY SELECT 1,entry.account_id,entry.currency,entry.amount_minor,'refund'::text;
 WHEN 'adjust_balance' THEN RETURN QUERY SELECT 1,entry.account_id,entry.currency,entry.amount_minor,'correction'::text;
 WHEN 'transfer' THEN
   RETURN QUERY SELECT 1,entry.account_id,entry.currency,-entry.amount_minor,'transfer_out'::text;
   RETURN QUERY SELECT 2,entry.counter_account_id,entry.counter_currency,entry.counter_minor,'transfer_in'::text;
   IF entry.fee_minor IS NOT NULL THEN RETURN QUERY SELECT 3,entry.account_id,entry.currency,-entry.fee_minor,'fee'::text; END IF;
 WHEN 'reverse' THEN
   RETURN QUERY SELECT p.leg,p.account_id,p.currency,-p.delta_minor,p.kind FROM finance_postings p
     WHERE p.owner_id=entry.owner_id AND p.event_id=entry.related_id;
 ELSE RETURN;
 END CASE;
END;
$$;
CREATE FUNCTION finance_assert_event(p_owner uuid,p_event uuid) RETURNS void LANGUAGE plpgsql AS $$
DECLARE e finance_events%ROWTYPE;
BEGIN
 SELECT * INTO e FROM finance_events WHERE owner_id=p_owner AND id=p_event;
 IF NOT FOUND OR NOT EXISTS(
   SELECT 1 FROM receipts r WHERE r.owner_id=e.owner_id AND r.key=e.request_key
     AND jsonb_typeof(r.payload)='string' AND length(r.payload #>> '{}')=64 AND (r.payload #>> '{}') ~ '^[0-9a-f]{64}$'
     AND r.result=jsonb_build_object('type','finance_ledger.v1','event_id',e.id::text,'version',e.version)
 ) THEN RAISE EXCEPTION 'Finance event lacks exact receipt' USING ERRCODE='23514'; END IF;
 IF EXISTS(
   (SELECT leg,account_id,currency,delta_minor,kind FROM finance_postings WHERE owner_id=p_owner AND event_id=p_event
    EXCEPT ALL SELECT x.leg,x.account_id,x.currency,x.delta_minor,x.kind FROM finance_expected_postings(e) x)
   UNION ALL
   (SELECT x.leg,x.account_id,x.currency,x.delta_minor,x.kind FROM finance_expected_postings(e) x
    EXCEPT ALL SELECT leg,account_id,currency,delta_minor,kind FROM finance_postings WHERE owner_id=p_owner AND event_id=p_event)
 ) THEN RAISE EXCEPTION 'Finance posting set mismatch' USING ERRCODE='23514'; END IF;
END;
$$;
CREATE FUNCTION finance_event_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM finance_assert_event(NEW.owner_id,NEW.id);
 RETURN NEW;
END;
$$;
CREATE FUNCTION finance_posting_complete() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 PERFORM finance_assert_event(NEW.owner_id,NEW.event_id);
 RETURN NEW;
END;
$$;
CREATE CONSTRAINT TRIGGER finance_complete_event AFTER INSERT ON finance_events
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_event_complete();
CREATE CONSTRAINT TRIGGER finance_complete_posting AFTER INSERT ON finance_postings
 DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION finance_posting_complete();

REVOKE ALL ON finance_accounts,finance_events,finance_postings FROM PUBLIC;
REVOKE ALL ON FUNCTION finance_deny_rewrite(),finance_account_opened(uuid,uuid,int),finance_account_live(uuid,uuid,date,int),
 finance_admit_event(),finance_expected_postings(finance_events),finance_assert_event(uuid,uuid),
 finance_event_complete(),finance_posting_complete() FROM PUBLIC;
