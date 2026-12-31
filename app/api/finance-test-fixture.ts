import type { Database } from "./database";
/** Historical reset in disposable test schemas only; never application code. */
export async function dropFinanceFixture(db:Database) {
  if(process.env.NODE_ENV==="production")throw Error("DEV fixture only");
  await db.transaction(async tx=>{
    const info=(await tx.query<{schema:string}>("SELECT current_schema() AS schema")).rows[0];
    if(!info||!(/^(public|test_[a-f0-9]{32})$/.test(info.schema)))throw Error("Unexpected fixture schema");
    // All historical migration resets are performed before finance data. Do
    // not remove a populated ledger even in DEV; lock against late inserts.
    await tx.exec("LOCK TABLE finance_accounts,finance_events,finance_postings IN ACCESS EXCLUSIVE MODE");
    const present=(await tx.query<{has_data:boolean}>(`SELECT
      EXISTS(SELECT 1 FROM finance_accounts) OR EXISTS(SELECT 1 FROM finance_events)
      OR EXISTS(SELECT 1 FROM finance_postings) AS has_data`)).rows[0];
    if(!present||present.has_data)throw Error("Finance fixture is not empty");
    await tx.exec(`
    DROP FUNCTION finance_deny_rewrite(),finance_account_opened(uuid,uuid,int),finance_account_live(uuid,uuid,date,int),
      finance_admit_event(),finance_expected_postings(finance_events),finance_assert_event(uuid,uuid),
      finance_event_complete(),finance_posting_complete() CASCADE;
    DROP TABLE finance_postings,finance_events,finance_accounts;
    `);
  });
}
