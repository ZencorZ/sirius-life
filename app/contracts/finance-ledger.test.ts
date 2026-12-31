import { test } from "node:test";
import assert from "node:assert/strict";
import {
  currencyDigits, MAX_MINOR, minor, localFinanceDay, parseFinanceCommand,
  financeCommandCanonicalBytes, emptyFinanceLedger, applyFinanceCommand,
  financeBalances, financeSummary,
  type FinanceLedger, type FinanceContext, type FinanceCommand, type FinanceEvent,
  type LedgerError, type Currency,
} from "./finance-ledger";

// Fully synthetic deterministic RFC UUIDs. No personal data, money, or IO.
const uuid = (n: number) => "10000000-0000-4000-8000-" + n.toString(16).padStart(12, "0");
const A = uuid(1), B = uuid(2);
const day = "2026-01-20", start = "2026-01-01";
function context(owner: string, n: number, today = day, source: "web" | "mcp" = "web"): FinanceContext {
  return { owner, event_id: uuid(n), today, recorded_at: today + "T12:00:00.000Z", source };
}
type Body = FinanceCommand extends infer T
  ? T extends FinanceCommand ? Omit<T,"key"|"version"> : never : never;
class Fixture {
  ledger: FinanceLedger;
  n = 100;
  constructor(owner = A) { this.ledger = emptyFinanceLedger(owner); }
  make(body: Body, key = uuid(this.n + 100000), version = this.ledger.version) {
    return { ...body, key, version };
  }
  accept(body: Body, today = day): FinanceEvent {
    const input = this.make(body), result = applyFinanceCommand(this.ledger, context(this.ledger.owner, this.n++, today), input);
    if (result.status !== "accepted") assert.fail("Expected acceptance, got " + result.status);
    this.ledger = result.ledger;
    return result.event;
  }
  reject(body: Body, status: LedgerError, today = day) {
    const before = this.ledger, result = applyFinanceCommand(before, context(before.owner, this.n++, today), this.make(body));
    assert.equal(result.status, status);
    assert.equal(result.ledger, before);
  }
  open(name: string, currency: Currency = "RUB", opening_minor = "0", date = start) {
    return this.accept({ action: "open_account", name, currency, day: date, opening_minor }).id;
  }
  balances(through?: string) { return financeBalances(this.ledger, this.ledger.owner, through); }
  balance(id: string, through?: string) { return this.balances(through).find(x => x.id === id)?.balance_minor; }
  summary(from = start, through = day) { return financeSummary(this.ledger, this.ledger.owner, from, through); }
}
const expense = (account_id: string, amount_minor: string, day = start) =>
  ({ action: "expense", account_id, amount_minor, day } as const);
const income = (account_id: string, amount_minor: string, day = start) =>
  ({ action: "income", account_id, amount_minor, day } as const);
const refund = (expense_id: string, account_id: string, amount_minor: string, day = start) =>
  ({ action: "refund", expense_id, account_id, amount_minor, day } as const);
const reverse = (operation_id: string, day = start) =>
  ({ action: "reverse", operation_id, day, reason: "Synthetic correction" } as const);
const transfer = (from_account_id: string, to_account_id: string, from_minor: string,
  to_minor = from_minor, day = start, fee_minor?: string) =>
  ({ action: "transfer", from_account_id, to_account_id, from_minor, to_minor, day,
    ...(fee_minor === undefined ? {} : { fee_minor }) } as const);

test("strict exact JSON money, currency, UUID and calendar inputs", () => {
  for (const bad of [0, 5, 1.5, 9007199254740992, 1n, null, "", "00", "01", "-0", "+1", "1.0", "1e2",
    " 1", "1 ", "1\n", "1\r", "1\u2028", "١", "Infinity", MAX_MINOR + "0", (MAX_MINOR + 1n).toString(),
    (-MAX_MINOR - 1n).toString(), "9".repeat(10000)]) assert.throws(() => minor(bad), TypeError);
  for (const good of ["0", "1", "-1", MAX_MINOR.toString(), (-MAX_MINOR).toString(), "9007199254740993"])
    assert.equal(minor(good), good);
  for (const bad of ["0", "-1"]) assert.throws(() => minor(bad, "positive"), TypeError);
  assert.throws(() => minor("0", "nonzero"), TypeError);
  assert.equal(currencyDigits.JPY, 0); assert.equal(currencyDigits.KWD, 3);
  assert.equal(localFinanceDay("2024-02-29"), "2024-02-29");
  assert.equal(localFinanceDay("0001-01-01"), "0001-01-01");
  for (const bad of ["0000-12-31","2026-02-29","2024-02-30","2026-13-01","2026-1-01","2026-01-01\n",
    "2026-01-01T00:00:00Z","+12345-01-01"]) assert.throws(() => localFinanceDay(bad), TypeError);
  const base = { action: "open_account", key: uuid(30), version: 0, name: "Synthetic", currency: "RUB", day: start, opening_minor: "0" };
  assert.equal(parseFinanceCommand(base).action, "open_account");
  for (const bad of [{currency:"rub"},{currency:"XXX"},{currency:"toString"},{currency:"__proto__"},
    {key:uuid(30)+"\n"},{key:"ABCD0000-0000-4000-8000-000000000001"},{key:"00000000-0000-0000-0000-000000000000"},
    {version:-0},{version:-1},{version:1.5},{version:2147483648},{version:"0"},{owner:A},{balance_minor:"5"},
    {name:"  "},{name:"abc\u0000def"},{opening_minor:0}])
    assert.throws(() => parseFinanceCommand({...base,...bad}), TypeError);
  const proto = JSON.parse(JSON.stringify(base).replace(/}$/, ',"__proto__":false}'));
  assert.equal(Object.hasOwn(proto,"__proto__"), true);
  assert.throws(() => parseFinanceCommand(proto), TypeError);
  assert.throws(() => parseFinanceCommand(Object.assign(Object.create({ owner:B }),base)), TypeError);
  let called = false;
  const accessor = {...base};
  Object.defineProperty(accessor,"name",{get:()=>{called=true;return "bad"},enumerable:true});
  assert.throws(() => parseFinanceCommand(accessor), TypeError); assert.equal(called,false);
});

test("roadmap synthetic RUB invariant: 100000 + 20000 - 5000 and 30000 internal transfer", () => {
  const f = new Fixture(), wallet = f.open("Wallet","RUB","10000000"), saving = f.open("Savings");
  f.accept(income(wallet,"2000000"));
  f.accept(expense(wallet,"500000"));
  const t = f.accept(transfer(wallet,saving,"3000000"));
  assert.deepEqual(t.postings.map(p=>[p.account_id,p.delta_minor,p.kind]),[
    [wallet,"-3000000","transfer_out"],[saving,"3000000","transfer_in"]]);
  assert.equal(f.balance(wallet),"8500000");
  assert.equal(f.balance(saving),"3000000");
  const [r] = f.summary();
  assert.equal(r.income_minor,"2000000");assert.equal(r.expense_minor,"500000");
  assert.equal(r.operating_minor,"1500000");assert.equal(r.cash_change_minor,"11500000");
  assert.equal(r.opening_minor,"10000000");
  assert.equal(r.transfer_in_minor,r.transfer_out_minor);
  assert.deepEqual(f.balances(), f.balances());
  assert.equal(f.ledger.events.length,5);
});

test("large minor amounts are never rounded; negative/zero opening and overdraft explicit", () => {
  const f=new Fixture(), x=f.open("Large","RUB","9007199254740993"), y=f.open("Negative","RUB","-4");
  f.accept(income(x,MAX_MINOR.toString()));
  f.accept(expense(y,"1"));
  assert.equal(f.balance(x),(9007199254740993n+MAX_MINOR).toString());
  assert.equal(f.balance(y),"-5");
  assert.equal(f.summary()[0].cash_change_minor,(9007199254740993n+MAX_MINOR-5n).toString());
  assert.doesNotThrow(()=>JSON.stringify(f.ledger));
});

test("FX transfer records both actual amounts; source fee separate; no mixed-currency aggregate", () => {
  const f=new Fixture(), rub=f.open("RUB","RUB","100000"), usd=f.open("USD","USD"), jpy=f.open("JPY","JPY");
  f.reject(transfer(rub,rub,"1"),"same_account");
  const rub2=f.open("Second RUB","RUB");
  f.reject(transfer(rub,rub2,"200","201"),"currency_mismatch");
  f.accept(transfer(rub,usd,"9000","100",start,"50"));
  f.accept(transfer(usd,jpy,"10","1500"));
  assert.equal(f.balance(rub),"90950"); assert.equal(f.balance(usd),"90"); assert.equal(f.balance(jpy),"1500");
  const r=f.summary();
  assert.deepEqual(r.map(x=>x.currency),["JPY","RUB","USD"]);
  assert.deepEqual(r.map(x=>[x.currency,x.operating_minor,x.transfer_out_minor,x.transfer_in_minor,x.fee_minor]),[
    ["JPY","0","0","1500","0"],["RUB","-50","9000","0","50"],["USD","0","10","100","0"]]);
  const event=f.ledger.events.find(e=>e.command.action==="transfer")!;
  f.accept(reverse(event.id));
  assert.equal(f.balance(rub),"100000");assert.equal(f.balance(usd),"-10");
  assert.equal(f.summary().find(x=>x.currency==="RUB")!.expense_minor,"0");
});

test("refund is linked to original expense, capped and currency-checked; refund is not income", () => {
  const f=new Fixture(), a=f.open("A","RUB","100"), b=f.open("B"), usd=f.open("USD","USD");
  const original=f.accept(expense(a,"80","2026-01-02"));
  f.reject(refund(original.id,b,"5","2026-01-01"),"invalid_day");
  f.reject(refund(original.id,usd,"5","2026-01-02"),"currency_mismatch");
  f.reject(refund(uuid(999),b,"5"),"not_found");
  f.reject(refund(a,b,"5"),"not_expense");
  f.accept(refund(original.id,b,"30","2026-01-03"));
  f.accept(refund(original.id,a,"50","2026-01-04"));
  f.reject(refund(original.id,b,"1","2026-01-05"),"refund_exceeds");
  assert.equal(f.balance(a),"70");assert.equal(f.balance(b),"30");
  const r=f.summary()[0];assert.equal(r.income_minor,"0");assert.equal(r.expense_minor,"0");
  assert.equal(r.refund_minor,"80");assert.equal(r.operating_minor,"0");
  assert.equal(f.summary("2026-01-03","2026-01-03")[0].expense_minor,"-30");
});

test("refunds may unwind by exact reversal; original cannot reverse before dependencies unwind", () => {
  const f=new Fixture(), a=f.open("A","RUB","500"), b=f.open("B");
  const e=f.accept(expense(a,"100","2026-01-02"));
  const r=f.accept(refund(e.id,b,"20","2026-01-03"));
  f.reject(reverse(e.id,"2026-01-04"),"has_refunds");
  f.accept(reverse(r.id,"2026-01-05"));
  f.reject(reverse(r.id,"2026-01-05"),"already_reversed");
  f.reject(reverse(e.id,"2026-01-04"),"invalid_day");
  const r2=f.accept(refund(e.id,b,"100","2026-01-06"));
  f.accept(reverse(r2.id,"2026-01-07"));
  const undo=f.accept(reverse(e.id,"2026-01-07"));
  assert.equal(undo.postings[0].delta_minor,"100");
  assert.equal(f.balance(a),"500");assert.equal(f.balance(b),"0");
  f.reject(refund(e.id,a,"1","2026-01-08"),"already_reversed");
  f.reject(reverse(e.id,"2026-01-08"),"already_reversed");
  f.reject(reverse(undo.id,"2026-01-08"),"not_reversible");
  assert.equal(f.summary()[0].expense_minor,"0");
});

test("historical refund cap cannot be bypassed by a backdated refund before a later refund reversal", () => {
  const f=new Fixture(), a=f.open("A","RUB","500");
  const e=f.accept(expense(a,"100","2026-01-02"));
  const r=f.accept(refund(e.id,a,"80","2026-01-04"));
  f.accept(reverse(r.id,"2026-01-10"));
  // Current unrefunded amount is 100; historical prefix has only 20 left.
  f.reject(refund(e.id,a,"21","2026-01-05"),"refund_exceeds");
  f.accept(refund(e.id,a,"20","2026-01-05"));
  f.accept(refund(e.id,a,"80","2026-01-10"));
  assert.equal(f.balance(a,"2026-01-05"),"500");
  assert.equal(f.balance(a,"2026-01-09"),"500");
  assert.equal(f.balance(a,"2026-01-10"),"500");
  f.reject(refund(e.id,a,"1","2026-01-10"),"refund_exceeds");
});

test("posting reversal preserves exact classes and uses its own date; correction/opening never operating flows", () => {
  const f=new Fixture(), a=f.open("A","RUB","1000");
  const e=f.accept(income(a,"100","2026-01-02"));
  const adj=f.accept({action:"adjust_balance",account_id:a,day:"2026-01-03",delta_minor:"-10",reason:"Synthetic balance check"});
  f.accept(reverse(e.id,"2026-01-04"));
  f.accept(reverse(adj.id,"2026-01-05"));
  assert.equal(f.balance(a),"1000");
  assert.equal(f.summary("2026-01-02","2026-01-02")[0].operating_minor,"100");
  assert.equal(f.summary("2026-01-04","2026-01-04")[0].operating_minor,"-100");
  assert.equal(f.summary("2026-01-03","2026-01-03")[0].operating_minor,"0");
  assert.equal(f.summary("2026-01-03","2026-01-03")[0].cash_change_minor,"-10");
  assert.equal(f.summary()[0].correction_minor,"0");
  f.reject(reverse(a,"2026-01-05"),"not_reversible");
});

test("archival preserves UUID/history; exactly zero balance; reopen excludes closed interval", () => {
  const f=new Fixture(), a=f.open("A","RUB","100"), b=f.open("B");
  f.reject({action:"archive_account",account_id:a},"nonzero_balance");
  const t=f.accept(transfer(a,b,"100","100","2026-01-02"));
  f.accept({action:"archive_account",account_id:a},"2026-01-03");
  assert.equal(f.balances().find(x=>x.id===a)!.archived,true);
  assert.equal(f.balances("2026-01-02").find(x=>x.id===a)!.archived,false);
  f.reject(income(a,"1","2026-01-03"),"account_archived");
  f.reject(reverse(t.id,"2026-01-03"),"account_archived");
  f.reject({action:"archive_account",account_id:a},"account_archived");
  f.accept({action:"rename_account",account_id:a,name:"Renamed archived"},"2026-01-05");
  f.accept({action:"reopen_account",account_id:a},"2026-01-06");
  f.reject(income(a,"1","2026-01-05"),"invalid_day");
  f.accept(reverse(t.id,"2026-01-06"));
  assert.equal(f.balance(a),"100");assert.equal(f.balance(b),"0");
  assert.equal(f.balances().find(x=>x.id===a)!.name,"Renamed archived");
  assert.equal(f.balances("2026-01-04").find(x=>x.id===a)!.name,"A");
  f.reject({action:"reopen_account",account_id:a},"account_active");
  assert.equal(f.ledger.events[0].id,a);
});

test("no future facts, no pre-opening dates, no old-date archive or reversal", () => {
  const f=new Fixture(), a=f.open("A","RUB","0","2026-01-05"), b=f.open("B");
  f.reject(income(a,"5","2026-01-04"),"invalid_day");
  f.reject(transfer(b,a,"1","1","2026-01-04"),"invalid_day");
  f.reject(expense(a,"5","2026-01-21"),"invalid_day");
  f.reject({action:"open_account",name:"Future",currency:"RUB",day:"2026-01-21",opening_minor:"0"},"invalid_day");
  const e=f.accept(income(a,"1","2026-01-10"));
  f.reject(reverse(e.id,"2026-01-09"),"invalid_day");
  f.accept(reverse(e.id,"2026-01-10"));
  f.reject({action:"archive_account",account_id:a},"invalid_day","2026-01-09");
  assert.equal(f.balance(a,"2026-01-04"),undefined);
  assert.equal(f.balance(a,"2026-01-10"),"0");
});

test("owner isolation, exact replay before stale, event ID uniqueness and immutable history", () => {
  const f=new Fixture(), a=f.open("A");
  const command=f.make(income(a,"10"));
  const accepted=applyFinanceCommand(f.ledger,context(A,300),command);
  if(accepted.status!=="accepted")assert.fail(accepted.status);
  const before=accepted.ledger;f.ledger=before;f.n++;
  f.accept(income(a,"2"));
  const retry=applyFinanceCommand(f.ledger,context(A,301,day,"mcp"),command);
  if(retry.status!=="replay")assert.fail(retry.status);
  assert.equal(retry.event,accepted.event);assert.equal(retry.ledger,f.ledger);
  assert.equal(retry.event.source,"web");
  const conflict=applyFinanceCommand(f.ledger,context(A,302),{...command,amount_minor:"20"});
  assert.equal(conflict.status,"key_conflict");assert.equal(conflict.ledger,f.ledger);
  assert.equal(applyFinanceCommand(f.ledger,context(A,303),{...command,key:uuid(303)}).status,"stale");
  assert.equal(applyFinanceCommand(f.ledger,context(A,300),f.make(income(a,"1"))).status,"event_conflict");
  assert.equal(applyFinanceCommand(f.ledger,context(B,304),command).status,"forbidden");
  assert.throws(()=>financeBalances(f.ledger,B),/Forbidden/);
  assert.throws(()=>financeSummary(f.ledger,B,start,day),/Forbidden/);
  const other=new Fixture(B), b=other.open("Other");
  const own=applyFinanceCommand(other.ledger,context(B,305),{...command,account_id:b,version:other.ledger.version});
  assert.equal(own.status,"accepted"); // same key independently owned
  other.reject(income(uuid(999),"1"),"not_found");
  other.reject(refund(uuid(998),b,"1"),"not_found");
  const foreign=new Fixture(B);
  foreign.n=999;
  const fb=foreign.open("Foreign");
  const foreignExpense=foreign.accept(expense(fb,"1"));
  f.reject(transfer(a,fb,"1"),"not_found");
  f.reject(refund(foreignExpense.id,a,"1"),"not_found");
  f.reject(reverse(foreignExpense.id),"not_found");
  assert.equal(f.balance(a),"12");assert.equal(before.events.length,2);
  assert.ok(Object.isFrozen(before.events)&&Object.isFrozen(accepted.event.postings[0])&&Object.isFrozen(accepted.event.command));
  assert.throws(()=>{(accepted.event.command as {amount_minor:string}).amount_minor="30"},TypeError);
  assert.equal(financeCommandCanonicalBytes(command),financeCommandCanonicalBytes({amount_minor:"10",day:start,account_id:a,version:1,key:uuid(555),action:"income"}));
});

test("failed versions and malformed context/keys never create receipts or state", () => {
  const f=new Fixture(), a=f.open("A");
  const initial=f.ledger, body=f.make(income(a,"1"));
  for (const ctx of [{...context(A,900),today:"2026-99-99"},{...context(A,900),recorded_at:"2026-01-01T24:00:00.000Z"},
    {...context(A,900),event_id:"bad"},{...context(A,900),source:"unknown"}]) {
    const r=applyFinanceCommand(initial,ctx as FinanceContext,body);
    assert.equal(r.status,"invalid_context");assert.equal(r.ledger,initial);
  }
  const inheritedOwner=Object.assign(Object.create({owner:A}), {
    today:day,event_id:uuid(900),recorded_at:day+"T12:00:00.000Z",source:"web",
  });
  assert.equal(applyFinanceCommand(initial,inheritedOwner,body).status,"forbidden");
  const inheritedDay=Object.assign(Object.create({today:day}), {
    owner:A,event_id:uuid(900),recorded_at:day+"T12:00:00.000Z",source:"web",
  });
  assert.equal(applyFinanceCommand(initial,inheritedDay,body).status,"invalid_context");
  let called=false;
  const getterContext={...context(A,900)};
  Object.defineProperty(getterContext,"today",{get:()=>{called=true;return day},enumerable:true});
  assert.equal(applyFinanceCommand(initial,getterContext,body).status,"invalid_context");
  assert.equal(called,false);
  const rejected=applyFinanceCommand(initial,context(A,900),{...body,owner:B});
  assert.equal(rejected.status,"invalid_input");assert.equal(rejected.ledger,initial);
  const permitted=applyFinanceCommand(initial,context(A,900),body);
  assert.equal(permitted.status,"accepted");
  const exhausted={...initial,version:2147483647} as FinanceLedger;
  assert.equal(applyFinanceCommand(exhausted,context(A,901),{...body,version:2147483647}).status,"version_exhausted");
});

test("synthetic seeded property oracle: 480 append transitions, mixed currencies, backdates, fees and reversals", () => {
  let rng=0x5badb002;
  const next=(n:number)=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return rng%n;};
  for(let trial=0;trial<8;trial++){
    const f=new Fixture(), accounts=[f.open("A","RUB","100"),f.open("B","RUB","-20"),f.open("C","JPY","7")];
    const expected=new Map([[accounts[0],100n],[accounts[1],-20n],[accounts[2],7n]]);
    const active: {id:string, postings:[string,bigint][], kind:string, operating:Map<Currency,bigint>}[]=[];
    const operating=new Map<Currency,bigint>([["RUB",0n],["JPY",0n]]);
    const cur=(id:string)=>id===accounts[2]?"JPY" as const:"RUB" as const;
    for(let i=0;i<60;i++){
      const account=accounts[next(3)], amount=BigInt(next(10000)+1), type=next(4);
      const effective="2026-01-"+String(next(19)+1).padStart(2,"0");
      let event:FinanceEvent, postings:[string,bigint][], flow=new Map<Currency,bigint>();
      if(type===0){
        event=f.accept(income(account,amount.toString(),effective));postings=[[account,amount]];flow.set(cur(account),amount);
      }else if(type===1){
        event=f.accept(expense(account,amount.toString(),effective));postings=[[account,-amount]];flow.set(cur(account),-amount);
      }else if(type===2){
        const destination=accounts[(accounts.indexOf(account)+1+next(2))%3];
        const dest=cur(account)===cur(destination)?amount:BigInt(next(10000)+1);
        const fee=BigInt(next(99)+1);
        event=f.accept(transfer(account,destination,amount.toString(),dest.toString(),effective,fee.toString()));
        postings=[[account,-amount],[destination,dest],[account,-fee]];flow.set(cur(account),-fee);
      }else if(active.length){
        const prior=active.splice(next(active.length),1)[0];
        event=f.accept(reverse(prior.id,day)); postings=prior.postings.map(([id,n])=>[id,-n]);
        flow=new Map([...prior.operating].map(([c,n])=>[c,-n]));
      }else{
        event=f.accept({action:"adjust_balance",account_id:account,day:effective,delta_minor:amount.toString(),reason:"Synthetic reconcile"});
        postings=[[account,amount]];
      }
      if(event.command.action!=="reverse") active.push({id:event.id,postings,kind:event.command.action,operating:flow});
      for(const [id,n] of postings)expected.set(id,expected.get(id)!+n);
      for(const [c,n] of flow)operating.set(c,operating.get(c)!+n);
      assert.deepEqual(f.balances().map(a=>[a.id,a.balance_minor]),[...expected].map(([id,n])=>[id,n.toString()]));
      for(const r of f.summary()){
        const sum=[...expected].filter(([id])=>cur(id)===r.currency).reduce((s,[,n])=>s+n,0n);
        assert.equal(BigInt(r.cash_change_minor),sum);
        assert.equal(BigInt(r.operating_minor),operating.get(r.currency));
      }
      assert.equal(f.ledger.events.length,f.ledger.version);assert.equal(f.ledger.receipts.length,f.ledger.version);
    }
    // Inclusive windows partition all postings; report algebra independently
    // of final balances and original append order.
    for(const c of ["RUB","JPY"] as const){
      const read=(from:string,through:string)=>BigInt(f.summary(from,through).find(r=>r.currency===c)?.cash_change_minor??"0");
      assert.equal(read(start,"2026-01-10")+read("2026-01-11",day),read(start,day));
    }
  }
});

test("seeded independent refund-prefix oracle checks backdated caps and reversal dependencies", () => {
  let rng=987654321;
  const next=(n:number)=>{rng=(Math.imul(rng,1664525)+1013904223)>>>0;return (rng>>>8)%n;};
  for(let trial=0;trial<10;trial++){
    const f=new Fixture(), a=f.open("Synthetic","RUB","1000");
    const e=f.accept(expense(a,"100"));
    type Flow={id:string;delta:number;d:number;seq:number;reversed:boolean};
    const flows:Flow[]=[];
    const d=(n:number)=>"2026-01-"+String(n).padStart(2,"0");
    const oracle=(candidate:Flow)=>{
      let sum=0;
      for(const row of [...flows,candidate].sort((a,b)=>a.d-b.d||a.seq-b.seq)){
        sum+=row.delta;
        if(sum<0||sum>100)return false;
      }
      return true;
    };
    for(let i=0;i<30;i++){
      const n=next(4), eligible=flows.filter(r=>r.delta>0&&!r.reversed);
      if(n===0&&eligible.length){
        const original=eligible[next(eligible.length)];
        const when=original.d+next(21-original.d);
        const flow={id:"",delta:-original.delta,d:when,seq:f.ledger.version+1,reversed:true};
        assert.equal(oracle(flow),true);
        const undo=f.accept(reverse(original.id,d(when)));
        flow.id=undo.id;flows.push(flow);original.reversed=true;
      }else{
        const amount=next(80)+1,when=next(20)+1;
        const flow={id:"",delta:amount,d:when,seq:f.ledger.version+1,reversed:false};
        if(oracle(flow)){
          flow.id=f.accept(refund(e.id,a,String(amount),d(when))).id;flows.push(flow);
        }else f.reject(refund(e.id,a,String(amount),d(when)),"refund_exceeds");
      }
      // Independently recompute the balance and net expense for each local day.
      for(let when=1;when<=20;when++){
        const total=flows.filter(r=>r.d<=when).reduce((sum,r)=>sum+r.delta,0);
        assert.equal(f.balance(a,d(when)),String(900+total));
        assert.equal(f.summary(start,d(when))[0].expense_minor,String(100-total));
      }
    }
  }
});

test("inherited optional fee/day and toJSON cannot change a valid command, money, metadata or receipt", () => {
  const f=new Fixture(), a=f.open("A","RUB","100"), b=f.open("B");
  const input=f.make(transfer(a,b,"100"));
  const bytes=financeCommandCanonicalBytes(input);
  const old=Object.getOwnPropertyDescriptors(Object.prototype);
  const keys=["fee_minor","day","toJSON"] as const;
  try {
    Object.defineProperty(Object.prototype,"fee_minor",{value:"17",configurable:true,writable:true});
    Object.defineProperty(Object.prototype,"day",{value:"0001-01-01",configurable:true,writable:true});
    Object.defineProperty(Object.prototype,"toJSON",{value:()=>({unexpected:"inherited"}),configurable:true,writable:true});
    const parsed=parseFinanceCommand(input);
    assert.equal(Object.getPrototypeOf(parsed),null);
    assert.equal(Object.hasOwn(parsed,"fee_minor"),false);
    assert.equal(financeCommandCanonicalBytes(input),bytes);
    const result=applyFinanceCommand(f.ledger,context(A,800),input);
    if(result.status!=="accepted")assert.fail(result.status);
    assert.equal(result.event.postings.length,2);
    f.ledger=result.ledger;f.n++;
    assert.equal(f.balance(a),"0");assert.equal(f.balance(b),"100");
    const archive=f.accept({action:"archive_account",account_id:a},"2026-01-03");
    assert.equal(archive.day,"2026-01-03");
    const renamed=f.accept({action:"rename_account",account_id:a,name:"Synthetic archived"},"2026-01-04");
    assert.equal(renamed.day,"2026-01-04");
    const replay=applyFinanceCommand(f.ledger,context(A,801),input);
    assert.equal(replay.status,"replay");
  } finally {
    for(const key of keys) {
      if(Object.hasOwn(old,key))Object.defineProperty(Object.prototype,key,old[key]);
      else Reflect.deleteProperty(Object.prototype,key);
    }
  }
});
