/**
 * Ledger invariant smoke test: fresh SQLite file → migrations + triggers → assert every rule.
 * Run: npm run test:ledger
 */
import { readFileSync, rmSync } from 'node:fs';
import { createClient, type InStatement, type Transaction } from '@libsql/client';
import { migrateDb } from '../src/db/migrate';
import { beginWrite } from '../src/db/pragmas';
import { WS_SQL } from '../src/db/ws';

const FILE = './ledger-smoke.db';
rmSync(FILE, { force: true });
const db = createClient({ url: `file:${FILE}` });
await migrateDb(db);

let pass = 0;
let fail = 0;
const ok = (name: string) => (pass++, console.log(`  ✔ ${name}`));
const bad = (name: string, why: string) => (fail++, console.log(`  ✘ ${name} — ${why}`));

async function run(stmts: InStatement[]) {
  const tx: Transaction = await beginWrite(db);
  try {
    for (const s of stmts) await tx.execute(s);
    await tx.commit();
  } catch (e) {
    await tx.rollback();
    throw e;
  }
}
async function expectOk(name: string, stmts: InStatement[]) {
  try {
    await run(stmts);
    ok(name);
  } catch (e) {
    bad(name, String((e as Error).message));
  }
}
async function expectErr(name: string, code: string, stmts: InStatement[]) {
  try {
    await run(stmts);
    bad(name, `expected ${code}, but succeeded`);
  } catch (e) {
    const msg = String((e as Error).message);
    msg.includes(code) ? ok(`${name} → ${code}`) : bad(name, `expected ${code}, got: ${msg}`);
  }
}
const one = async (sql: string, args: unknown[] = []) =>
  (await db.execute({ sql, args: args as never })).rows[0]!;

// ── fixtures ──
const now = Date.now();
let seq = 0;
const nid = (p: string) => `${p}_${++seq}`;
await run([
  `INSERT INTO users (id,name,email,is_super_admin,created_at,updated_at) VALUES
     ('u_admin','Admin','a@x.com',0,${now},${now}),('u_cash','Cashier','c@x.com',0,${now},${now}),
     ('u_sa','Super','s@x.com',1,${now},${now}),('u_sa2','Super2','s2@x.com',1,${now},${now})`,
  `INSERT INTO tenants (id,slug,name,mobile,address,created_by,created_at,updated_at) VALUES
     ('t1','t1','Madrasa 1','+8801700000000','Dhaka','u_admin',${now},${now}),
     ('t2','t2','Madrasa 2','+8801700000001','Sylhet','u_admin',${now},${now})`,
  `INSERT INTO memberships (id,tenant_id,user_id,role,created_at,updated_at) VALUES
     ('m1','t1','u_admin','inst_admin',${now},${now}),('m2','t1','u_cash','cashier',${now},${now})`,
  `INSERT INTO funds (id,tenant_id,code,name,is_restricted,created_at,updated_at) VALUES
     ('GF','t1','GF','General',0,${now},${now}),('MF','t1','MF','Miskin',1,${now},${now}),
     ('GF2','t2','GF','General',0,${now},${now})`,
  `INSERT INTO heads (id,tenant_id,kind,code,name,created_at,updated_at) VALUES
     ('h_don','t1','income','DONATION','Donation',${now},${now}),('h_food','t1','expense','FOOD','Food',${now},${now}),
     ('h_don2','t2','income','DONATION','Donation',${now},${now})`,
  `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,key,name,created_at) VALUES
     ('a_gf_cash','t1','GF','asset_cash',NULL,'GF:asset_cash:-','GF Cash',${now}),
     ('a_gf_inv','t1','GF','asset_inventory',NULL,'GF:asset_inventory:-','GF Inventory',${now}),
     ('a_gf_don','t1','GF','income','h_don','GF:income:h_don','GF Donation',${now}),
     ('a_gf_food','t1','GF','expense','h_food','GF:expense:h_food','GF Food',${now}),
     ('a_gf_ifc','t1','GF','equity_interfund',NULL,'GF:equity_interfund:-','GF Interfund',${now}),
     ('a_mf_cash','t1','MF','asset_cash',NULL,'MF:asset_cash:-','MF Cash',${now}),
     ('a_mf_don','t1','MF','income','h_don','MF:income:h_don','MF Donation',${now}),
     ('a_mf_ifc','t1','MF','equity_interfund',NULL,'MF:equity_interfund:-','MF Interfund',${now}),
     ('a_t2_cash','t2','GF2','asset_cash',NULL,'GF2:asset_cash:-','T2 Cash',${now})`,
  `INSERT INTO donors (id,tenant_id,donor_code,name,created_by,created_at,updated_at)
     VALUES ('d1','t1','D7K3M9QX','Karim','u_cash',${now},${now})`,
]);

type Line = [account: string, fund: string, head: string | null, debit: number, credit: number];
function entry(
  o: { id?: string; tenant?: string; type?: string; date?: string; fundId?: string | null; amount: number; reverses?: string },
  lines: Line[],
  post = true,
): InStatement[] {
  const id = o.id ?? nid('je');
  const t = o.tenant ?? 't1';
  const date = o.date ?? '2026-11-20';
  const s: InStatement[] = [
    {
      sql: `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,reverses_entry_id,reversal_reason,idempotency_key,created_by,actor_user_id,created_at)
            VALUES (?,?,?,'draft',?,?,?,?,?,?,?,'u_cash','u_cash',?)`,
      args: [id, t, o.type ?? 'income', date, Number(date.slice(0, 4)), o.fundId ?? null, o.amount, o.reverses ?? null,
        o.reverses ? 'wrong entry' : null, nid('idem'), now],
    },
    ...lines.map(([acc, fund, head, dr, cr], i) => ({
      sql: `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)`,
      args: [nid('jl'), t, id, i + 1, acc, fund, head, dr, cr],
    })),
  ];
  if (post) s.push({ sql: `UPDATE journal_entries SET status='posted', posted_at=? WHERE id=?`, args: [now, id] });
  return s;
}
const bal = async (acc: string) => Number((await one(`SELECT balance FROM ledger_accounts WHERE id=?`, [acc])).balance);

console.log('\nLedger invariants');

await expectOk('I1 balanced income posts', entry({ id: 'je_inc', amount: 100000 }, [
  ['a_gf_cash', 'GF', null, 100000, 0], ['a_gf_don', 'GF', 'h_don', 0, 100000]]));
(await bal('a_gf_cash')) === 100000 ? ok('I5 cash balance updated on post (৳1000)') : bad('I5', String(await bal('a_gf_cash')));

await expectErr('I1 unbalanced entry', 'LEDGER:UNBALANCED', entry({ amount: 5000 }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 4000]]));
await expectErr('I1 single-line entry', 'LEDGER:TOO_FEW_LINES', entry({ amount: 0 }, []));
await expectErr('header amount ≠ Σdebit', 'LEDGER:AMOUNT_MISMATCH', entry({ amount: 1 }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('line with both debit & credit', 'CHECK constraint failed', entry({ amount: 5 }, [
  ['a_gf_cash', 'GF', null, 5, 5], ['a_gf_don', 'GF', 'h_don', 0, 5]]));
await expectErr('I3 insert directly as posted', 'LEDGER:INSERT_MUST_BE_DRAFT', [
  `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,created_at)
   VALUES ('x','t1','income','posted','2026-11-20',2026,0,'k','u_cash','u_cash',${now})`]);
await expectErr('I4 update posted entry', 'LEDGER:POSTED_IMMUTABLE', [`UPDATE journal_entries SET memo='x' WHERE id='je_inc'`]);
await expectErr('I4 delete posted entry', 'LEDGER:POSTED_IMMUTABLE', [`DELETE FROM journal_entries WHERE id='je_inc'`]);
await expectErr('I4 update posted line', 'LEDGER:LINES_IMMUTABLE', [`UPDATE journal_lines SET debit=1 WHERE entry_id='je_inc'`]);
await expectErr('I4 add line to posted entry', 'LEDGER:ENTRY_NOT_DRAFT', [
  { sql: `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,debit,credit) VALUES ('z','t1','je_inc',9,'a_gf_cash','GF',1,0)`, args: [] }]);
await expectErr('I2 cross-tenant account', 'LEDGER:ACCOUNT_MISMATCH', entry({ amount: 100 }, [
  ['a_t2_cash', 'GF', null, 100, 0], ['a_gf_don', 'GF', 'h_don', 0, 100]]));
await expectErr('I2 fund mismatch vs account', 'LEDGER:ACCOUNT_MISMATCH', entry({ amount: 100 }, [
  ['a_gf_cash', 'MF', null, 100, 0], ['a_gf_don', 'GF', 'h_don', 0, 100]]));
await expectErr('fiscal_year ≠ year(entry_date)', 'CHECK constraint failed', [
  `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,created_at)
   VALUES ('y','t1','income','draft','2026-11-20',2025,0,'k2','u_cash','u_cash',${now})`]);

await expectErr('I6 overspend GF cash', 'LEDGER:NEGATIVE_BALANCE', entry({ type: 'expense', amount: 150000 }, [
  ['a_gf_food', 'GF', 'h_food', 150000, 0], ['a_gf_cash', 'GF', null, 0, 150000]]));
(await bal('a_gf_cash')) === 100000 ? ok('I6 balance untouched after rejected spend') : bad('I6 rollback', String(await bal('a_gf_cash')));
await expectOk('expense within balance', entry({ type: 'expense', amount: 40000 }, [
  ['a_gf_food', 'GF', 'h_food', 40000, 0], ['a_gf_cash', 'GF', null, 0, 40000]]));
await run([`UPDATE funds SET allow_overdraft=1 WHERE id='GF'`]);
await expectOk('I6 overdraft allowed when fund.allow_overdraft=1', entry({ type: 'expense', amount: 70000 }, [
  ['a_gf_food', 'GF', 'h_food', 70000, 0], ['a_gf_cash', 'GF', null, 0, 70000]]));
await run([`UPDATE funds SET allow_overdraft=0 WHERE id='GF'`]);
await expectOk('deposit into overdrawn account still allowed', entry({ amount: 50000 }, [
  ['a_gf_cash', 'GF', null, 50000, 0], ['a_gf_don', 'GF', 'h_don', 0, 50000]]));

await expectErr('I10 reversal amount mismatch', 'LEDGER:BAD_REVERSAL', entry({ type: 'reversal', amount: 1, reverses: 'je_inc' }, [
  ['a_gf_don', 'GF', 'h_don', 1, 0], ['a_gf_cash', 'GF', null, 0, 1]]));
await expectErr('CR02 reversal reason of Unicode whitespace only', 'CHECK constraint failed', [
  `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,amount,reverses_entry_id,reversal_reason,idempotency_key,created_by,actor_user_id,created_at)
   VALUES ('je_ws_rev','t1','reversal','draft','2026-11-20',2026,100000,'je_inc','\u00A0\u200B\n\t','k_ws_rev','u_cash','u_cash',${now})`]);
await expectOk('I10 full reversal of MF donation', [
  ...entry({ id: 'je_mf', amount: 30000 }, [['a_mf_cash', 'MF', null, 30000, 0], ['a_mf_don', 'MF', 'h_don', 0, 30000]]),
  ...entry({ type: 'reversal', amount: 30000, reverses: 'je_mf' }, [
    ['a_mf_don', 'MF', 'h_don', 30000, 0], ['a_mf_cash', 'MF', null, 0, 30000]]),
]);
await expectErr('I10 double reversal', 'UNIQUE constraint failed', entry({ type: 'reversal', amount: 30000, reverses: 'je_mf' }, [
  ['a_mf_don', 'MF', 'h_don', 30000, 0], ['a_mf_cash', 'MF', null, 0, 30000]], false));

await run([`INSERT INTO period_locks (tenant_id,period,locked_by,locked_at) VALUES ('t1','2026-10','u_admin',${now})`]);
await expectErr('I9 post into locked month', 'LEDGER:PERIOD_LOCKED', entry({ amount: 100, date: '2026-10-15' }, [
  ['a_gf_cash', 'GF', null, 100, 0], ['a_gf_don', 'GF', 'h_don', 0, 100]]));

await expectOk('unvalued goods memo receipt (0 lines)', entry({ id: 'je_land', type: 'goods_receipt', amount: 0 }, []));
await expectOk('valued goods receipt → inventory', entry({ id: 'je_dhan', type: 'goods_receipt', amount: 200000 }, [
  ['a_gf_inv', 'GF', null, 200000, 0], ['a_gf_don', 'GF', 'h_don', 0, 200000]]));
await expectErr('I6 inventory cannot go negative', 'LEDGER:NEGATIVE_INVENTORY', entry({ type: 'goods_sale', amount: 300000 }, [
  ['a_gf_cash', 'GF', null, 300000, 0], ['a_gf_inv', 'GF', null, 0, 300000]]));

await expectErr('idempotency key reuse', 'UNIQUE constraint failed', [
  `INSERT INTO journal_entries (id,tenant_id,type,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,created_at)
   VALUES ('i1','t1','income','2026-11-20',2026,0,'same',  'u_cash','u_cash',${now})`,
  `INSERT INTO journal_entries (id,tenant_id,type,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,created_at)
   VALUES ('i2','t1','income','2026-11-20',2026,0,'same','u_cash','u_cash',${now})`]);

console.log('\nPledges');
await run([
  `INSERT INTO pledges (id,tenant_id,donor_id,fund_id,head_id,frequency,amount,start_period,created_by,created_at,updated_at)
   VALUES ('p1','t1','d1','GF','h_don','monthly',50000,'2026-11','u_cash',${now},${now})`,
  `INSERT INTO pledge_periods (id,tenant_id,pledge_id,period,due_amount) VALUES ('pp1','t1','p1','2026-11',50000),('pp2','t1','p1','2026-12',50000)`,
]);
const ppStatus = async (id: string) => (await one(`SELECT status,paid_amount FROM pledge_periods WHERE id=?`, [id]));
await expectOk('I12 partial payment ৳200', [`INSERT INTO pledge_allocations (id,tenant_id,pledge_period_id,entry_id,amount,created_at) VALUES ('pa1','t1','pp1','je_inc',20000,${now})`]);
(await ppStatus('pp1')).status === 'partial' ? ok('period status = partial') : bad('partial', JSON.stringify(await ppStatus('pp1')));
await expectOk('I12 remaining ৳300', [`INSERT INTO pledge_allocations (id,tenant_id,pledge_period_id,entry_id,amount,created_at) VALUES ('pa2','t1','pp1','je_inc',30000,${now})`]);
(await ppStatus('pp1')).status === 'paid' ? ok('period status = paid') : bad('paid', JSON.stringify(await ppStatus('pp1')));
await expectErr('I12 overpay a period', 'CHECK constraint failed', [`INSERT INTO pledge_allocations (id,tenant_id,pledge_period_id,entry_id,amount,created_at) VALUES ('pa3','t1','pp1','je_inc',1,${now})`]);
await expectOk('I12 un-allocation (reversal) ৳-300', [`INSERT INTO pledge_allocations (id,tenant_id,pledge_period_id,entry_id,amount,created_at) VALUES ('pa4','t1','pp1','je_inc',-30000,${now})`]);
(await ppStatus('pp1')).status === 'partial' ? ok('period back to partial') : bad('unalloc', JSON.stringify(await ppStatus('pp1')));
await expectErr('I12 allocation is immutable', 'LEDGER:ALLOC_IMMUTABLE', [`DELETE FROM pledge_allocations WHERE id='pa1'`]);

console.log('\nInter-fund transfers');
await run(entry({ amount: 80000 }, [['a_mf_cash', 'MF', null, 80000, 0], ['a_mf_don', 'MF', 'h_don', 0, 80000]]));
const NOTE = 'Tamleek: handed to poor recipient Rahim';
const xfer = (id: string, o: { note?: string | null; att?: string | null; amount?: number } = {}): InStatement => ({
  sql: `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,tamleek_attachment_id,requested_by,created_at)
        VALUES (?, 't1','MF','GF','a_mf_cash','a_gf_cash',?,'Teacher salary shortfall',?,?,'u_admin',?)`,
  args: [id, o.amount ?? 50000, o.note === undefined ? NOTE : o.note, o.att ?? null, now],
});
// 4-line transfer entry (entry.amount = 2 × transfer) + the status update that posts the transfer
const post = (ift: string, je: string, by: string, mode: string, admins: number, amt = 50000): InStatement[] => [
  ...entry({ id: je, type: 'transfer', amount: amt * 2 }, [
    ['a_gf_cash', 'GF', null, amt, 0], ['a_mf_ifc', 'MF', null, amt, 0],
    ['a_mf_cash', 'MF', null, 0, amt], ['a_gf_ifc', 'GF', null, 0, amt]]),
  {
    sql: `UPDATE interfund_transfers SET status='posted', approved_by=?, approval_mode=?, admin_count_at_approval=?, entry_id=? WHERE id=?`,
    args: [by, mode, admins, je, ift],
  },
];

await expectErr('I13a restricted source without tamleek note', 'LEDGER:TAMLEEK_REQUIRED', [xfer('x1', { note: null })]);
await expectErr('I13a restricted source with short tamleek note', 'LEDGER:TAMLEEK_REQUIRED', [xfer('x2', { note: 'short' })]);
await run([`INSERT INTO attachments (id,tenant_id,entity_type,entity_id,r2_key,mime,size_bytes,uploaded_by,created_at) VALUES ('att_t2','t2','transfer','x','t2/a.webp','image/webp',1000,'u_admin',${now})`]);
await expectErr('I13a tamleek attachment from another tenant', 'LEDGER:TRANSFER_TENANT_MISMATCH', [xfer('x3', { att: 'att_t2' })]);
await expectErr('tamleek note under 10 chars on unrestricted source', 'CHECK constraint failed', [
  `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at) VALUES ('x4','t1','GF','MF','a_gf_cash','a_mf_cash',100,'Return of loan','tiny','u_admin',${now})`]);
// H: trim() strips spaces only, so tabs/newlines must not count as a note or a reason
await expectErr('H tamleek note of 10 newlines', 'LEDGER:TAMLEEK_REQUIRED', [xfer('h1', { note: '\n'.repeat(10) })]);
await expectErr('H tamleek note of 10 tabs', 'LEDGER:TAMLEEK_REQUIRED', [xfer('h2', { note: '\t'.repeat(10) })]);
await expectErr('H reason of 5 newlines', 'CHECK constraint failed', [
  `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at) VALUES ('h3','t1','MF','GF','a_mf_cash','a_gf_cash',100,'${'\n'.repeat(5)}','${NOTE}','u_admin',${now})`]);
// G: the accounts must belong to the stated fund/tenant and be liquid
await expectErr('G from_account of another tenant', 'LEDGER:TRANSFER_TENANT_MISMATCH', [
  `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at) VALUES ('g1','t1','MF','GF','a_t2_cash','a_gf_cash',100,'Account mismatch','${NOTE}','u_admin',${now})`]);
await expectErr('G from_account belongs to a different fund', 'LEDGER:TRANSFER_TENANT_MISMATCH', [
  `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at) VALUES ('g2','t1','MF','GF','a_gf_cash','a_gf_cash',100,'Account mismatch','${NOTE}','u_admin',${now})`]);
await expectErr('G to_account is not liquid', 'LEDGER:TRANSFER_TENANT_MISMATCH', [
  `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at) VALUES ('g3','t1','MF','GF','a_mf_cash','a_gf_ifc',100,'Account mismatch','${NOTE}','u_admin',${now})`]);
// A: a transfer can only be created as a pending request
await expectErr('A insert already posted (self-approved, fake mode)', 'LEDGER:TRANSFER_STATE', [
  ...entry({ id: 'je_a1', type: 'transfer', amount: 100000 }, [
    ['a_gf_cash', 'GF', null, 50000, 0], ['a_mf_ifc', 'MF', null, 50000, 0], ['a_mf_cash', 'MF', null, 0, 50000], ['a_gf_ifc', 'GF', null, 0, 50000]]),
  `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at,status,approved_by,approval_mode,admin_count_at_approval,entry_id)
   VALUES ('a1','t1','MF','GF','a_mf_cash','a_gf_cash',50000,'Teacher salary shortfall','${NOTE}','u_admin',${now},'posted','u_cash','direct',99,'je_a1')`]);
await expectErr('A insert pending but pre-filled approver', 'LEDGER:TRANSFER_STATE', [
  `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at,approved_by)
   VALUES ('a2','t1','MF','GF','a_mf_cash','a_gf_cash',50000,'Teacher salary shortfall','${NOTE}','u_admin',${now},'u_admin')`]);

await run([xfer('ift1')]);
// B: a pending request cannot be re-pointed or re-priced
await expectErr('B pending transfer moved to another tenant fund', 'LEDGER:TRANSFER_FIELDS_IMMUTABLE', [`UPDATE interfund_transfers SET from_fund_id='GF2', from_account_id='a_t2_cash' WHERE id='ift1'`]);
await expectErr('B pending transfer amount changed', 'LEDGER:TRANSFER_FIELDS_IMMUTABLE', [`UPDATE interfund_transfers SET amount=1 WHERE id='ift1'`]);
await expectErr('B pending transfer requester changed', 'LEDGER:TRANSFER_FIELDS_IMMUTABLE', [`UPDATE interfund_transfers SET requested_by='u_cash' WHERE id='ift1'`]);
// D: the posted entry must really be this transfer
await expectErr('D link to an income entry', 'LEDGER:TRANSFER_ENTRY_MISMATCH', [
  `UPDATE interfund_transfers SET status='posted', approved_by='u_admin', approval_mode='solo_admin', admin_count_at_approval=1, entry_id='je_inc' WHERE id='ift1'`]);
await expectErr('D transfer entry with a different amount', 'LEDGER:TRANSFER_ENTRY_MISMATCH', post('ift1', 'je_d2', 'u_admin', 'solo_admin', 1, 40000));

// the tenant has exactly 1 active inst_admin (u_admin)
await expectErr('I13b approver is not an inst_admin', 'LEDGER:APPROVER_NOT_ADMIN', post('ift1', 'je_x5', 'u_cash', 'maker_checker', 1));
await expectErr('I13b admin count snapshot is a lie', 'LEDGER:ADMIN_COUNT_MISMATCH', post('ift1', 'je_x6', 'u_admin', 'solo_admin', 2));
await expectErr('I13b maker_checker claimed with 1 admin', 'LEDGER:APPROVAL_MODE_INVALID', post('ift1', 'je_x7', 'u_admin', 'maker_checker', 1));
await expectErr('I13b direct mode on a restricted source', 'LEDGER:APPROVAL_MODE_INVALID', post('ift1', 'je_x8', 'u_admin', 'direct', 1));
await expectOk('I13b solo_admin self-approval with exactly 1 admin (4-line entry)', post('ift1', 'je_tr', 'u_admin', 'solo_admin', 1));
const ifc = Number((await one(`SELECT SUM(balance) s FROM ledger_accounts WHERE type='equity_interfund' AND tenant_id='t1'`)).s);
ifc === 0 ? ok('interfund clearing nets to 0 across funds') : bad('interfund', String(ifc));
await expectErr('transfer is final once posted', 'LEDGER:TRANSFER_FINAL', [`UPDATE interfund_transfers SET reason='changed reason' WHERE id='ift1'`]);

await expectErr('D one entry cannot settle two transfers', 'UNIQUE constraint failed', [
  xfer('ift_dup'),
  `UPDATE interfund_transfers SET status='posted', approved_by='u_admin', approval_mode='solo_admin', admin_count_at_approval=1, entry_id='je_tr' WHERE id='ift_dup'`]);

// E: an admin cannot be demoted/disabled/removed while a restricted transfer is pending (maker-checker dodge)
const NOTE_FREE_XFER = `INSERT INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,requested_by,created_at) VALUES ('ift_free','t1','GF','MF','a_gf_cash','a_mf_cash',100,'Return of loan','u_admin',${now})`;
await expectOk('E admin demotion allowed while no restricted transfer is pending', [`UPDATE memberships SET role='inst_admin' WHERE id='m2'`, `UPDATE memberships SET role='cashier' WHERE id='m2'`]);
await expectOk('E pending transfer from an UNRESTRICTED fund does not block demotion', [
  `UPDATE memberships SET role='inst_admin' WHERE id='m2'`, NOTE_FREE_XFER, `UPDATE memberships SET role='cashier' WHERE id='m2'`]);
await expectErr('E demote the other admin while a restricted transfer is pending', 'LEDGER:ADMIN_CHANGE_BLOCKED', [
  `UPDATE memberships SET role='inst_admin' WHERE id='m2'`, xfer('ift_e1', { amount: 100 }), `UPDATE memberships SET role='cashier' WHERE id='m2'`]);
await expectOk('E cancel the pending request first, then demotion is allowed', [
  `UPDATE memberships SET role='inst_admin' WHERE id='m2'`, xfer('ift_e2', { amount: 100 }),
  `UPDATE interfund_transfers SET status='cancelled' WHERE id='ift_e2'`, `UPDATE memberships SET role='cashier' WHERE id='m2'`]);

// a second admin joins: maker-checker now applies
await run([`UPDATE memberships SET role='inst_admin' WHERE id='m2'`, xfer('ift2', { amount: 30000 })]);
// E (ift2 is pending, 2 admins): every way of removing an admin is blocked
await expectErr('E probe: demote the other admin, self-approve as solo_admin (same tx)', 'LEDGER:ADMIN_CHANGE_BLOCKED', [
  `UPDATE memberships SET role='cashier' WHERE id='m2'`, ...post('ift2', 'je_x11', 'u_admin', 'solo_admin', 1, 30000)]);
await expectErr('E disable the other admin while pending', 'LEDGER:ADMIN_CHANGE_BLOCKED', [`UPDATE memberships SET status='disabled' WHERE id='m2'`]);
await expectErr('E hand the admin seat to another user while pending', 'LEDGER:ADMIN_CHANGE_BLOCKED', [`UPDATE memberships SET user_id='u_sa' WHERE id='m2'`]);
await expectErr('E delete an admin membership while pending', 'LEDGER:ADMIN_CHANGE_BLOCKED', [`DELETE FROM memberships WHERE id='m2'`]);
await expectOk('E promoting/editing without removing an admin is fine while pending', [`UPDATE memberships SET updated_at=${now} WHERE id='m2'`]);
await expectErr('I13b solo_admin claimed with 2 admins', 'LEDGER:APPROVAL_MODE_INVALID', post('ift2', 'je_x9', 'u_admin', 'solo_admin', 2, 30000));
await expectErr('I13b maker_checker self-approval with 2 admins', 'LEDGER:MAKER_CHECKER_REQUIRED', post('ift2', 'je_x10', 'u_admin', 'maker_checker', 2, 30000));
await expectOk('I13b maker_checker approved by the second admin', post('ift2', 'je_tr2', 'u_cash', 'maker_checker', 2, 30000));
const ifc2 = Number((await one(`SELECT SUM(balance) s FROM ledger_accounts WHERE type='equity_interfund' AND tenant_id='t1'`)).s);
ifc2 === 0 ? ok('interfund clearing still nets to 0') : bad('interfund2', String(ifc2));

console.log('\nHardening: delete / REPLACE / unicode space / fund flip');
{
  const tx = await beginWrite(db);
  const on = Number((await tx.execute('PRAGMA recursive_triggers')).rows[0]?.recursive_triggers) === 1;
  await tx.rollback();
  on ? ok('beginWrite() runs the transaction with recursive_triggers=ON (REPLACE fires delete triggers)') : bad('beginWrite', 'recursive_triggers is off inside the write transaction');
}
// a pending request from an unrestricted fund (left by an earlier case) would legitimately freeze that fund: clear it
await run([`UPDATE interfund_transfers SET status='cancelled' WHERE id='ift_free'`]);
const replaceTransfer: InStatement = { sql: `INSERT OR REPLACE INTO interfund_transfers (id,tenant_id,from_fund_id,to_fund_id,from_account_id,to_account_id,amount,reason,tamleek_note,requested_by,created_at)
  VALUES ('ift1','t1','MF','GF','a_mf_cash','a_gf_cash',50000,'Teacher salary shortfall','${NOTE}','u_admin',${now})`, args: [] };
await expectErr('R1 delete a posted transfer', 'LEDGER:TRANSFER_NO_DELETE', [`DELETE FROM interfund_transfers WHERE id='ift1'`]);
await expectErr('R2 INSERT OR REPLACE over a posted transfer', 'LEDGER:TRANSFER_NO_DELETE', [replaceTransfer]);
await expectErr('R3 delete a pending transfer (cancel by status instead)', 'LEDGER:TRANSFER_NO_DELETE', [xfer('hp1', { amount: 100 }), `DELETE FROM interfund_transfers WHERE id='hp1'`]);
await expectErr('R4 change the id of a pending transfer', 'LEDGER:TRANSFER_FIELDS_IMMUTABLE', [xfer('hp2', { amount: 100 }), `UPDATE interfund_transfers SET id='hp2b' WHERE id='hp2'`]);
await expectErr('R5 tamleek note of 10 non-breaking spaces', 'LEDGER:TAMLEEK_REQUIRED', [xfer('n1', { note: '\u00a0'.repeat(10) })]);
await expectErr('R5 tamleek note of 10 zero-width spaces', 'LEDGER:TAMLEEK_REQUIRED', [xfer('n2', { note: '\u200b'.repeat(10) })]);
await expectErr('R5 tamleek note of 10 ideographic spaces', 'LEDGER:TAMLEEK_REQUIRED', [xfer('n3', { note: '\u3000'.repeat(10) })]);
await expectErr('R5 tamleek note of mixed whitespace', 'LEDGER:TAMLEEK_REQUIRED', [xfer('n4', { note: ' \t\n\r\u00a0\u2003\u200b\ufeff \t\n\r' })]);
await expectOk('R5 a real Bangla tamleek note is accepted', [xfer('hb', { note: 'তামলীক: রহিমকে হস্তান্তর করা হয়েছে', amount: 100 }), `UPDATE interfund_transfers SET status='cancelled' WHERE id='hb'`]);
await expectErr('R7 flip the source fund to unrestricted while its transfer is pending', 'LEDGER:FUND_CHANGE_BLOCKED', [
  xfer('hf', { amount: 100 }), `UPDATE funds SET is_restricted=0 WHERE id='MF'`]);
// CR03 (decided by the user): a fund's restricted flag is editable ONLY while the fund has no ledger entries.
await expectErr('CR03 restricted -> unrestricted blocked once the fund has entries (nothing pending)', 'LEDGER:FUND_CHANGE_BLOCKED', [`UPDATE funds SET is_restricted=0 WHERE id='MF'`]);
await expectErr('CR03 unrestricted -> restricted blocked once the fund has entries', 'LEDGER:FUND_CHANGE_BLOCKED', [`UPDATE funds SET is_restricted=1 WHERE id='GF'`]);
await expectOk('CR03 saving a fund with the SAME restricted value is fine (form re-save)', [`UPDATE funds SET is_restricted=1, name='Miskin fund' WHERE id='MF'`]);
await run([
  `INSERT INTO funds (id,tenant_id,code,name,is_restricted,created_at,updated_at) VALUES ('XF','t1','XF','Empty fund',0,${now},${now})`,
  `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,key,name,created_at) VALUES
     ('a_xf_cash','t1','XF','asset_cash',NULL,'XF:asset_cash:-','XF Cash',${now}),
     ('a_xf_don','t1','XF','income','h_don','XF:income:h_don','XF Donation',${now})`]);
await expectOk('CR03 a fund with zero entries may flip freely (accounts alone do not count)', [
  `UPDATE funds SET is_restricted=1 WHERE id='XF'`, `UPDATE funds SET is_restricted=0 WHERE id='XF'`, `UPDATE funds SET is_restricted=1 WHERE id='XF'`]);
await expectErr('CR03 flip and first entry in one transaction: flag set after the entry is blocked', 'LEDGER:FUND_CHANGE_BLOCKED', [
  ...entry({ id: 'je_xf0', amount: 1000 }, [['a_xf_cash', 'XF', null, 1000, 0], ['a_xf_don', 'XF', 'h_don', 0, 1000]]),
  `UPDATE funds SET is_restricted=0 WHERE id='XF'`]);
await run(entry({ id: 'je_xf', amount: 1000 }, [['a_xf_cash', 'XF', null, 1000, 0], ['a_xf_don', 'XF', 'h_don', 0, 1000]]));
await expectErr('CR03 a fund that has received its first entry is frozen', 'LEDGER:FUND_CHANGE_BLOCKED', [`UPDATE funds SET is_restricted=0 WHERE id='XF'`]);
await expectErr('CR03 even a REVERSED entry keeps the fund frozen (history stays)', 'LEDGER:FUND_CHANGE_BLOCKED', [
  ...entry({ id: 'je_xf_rev', type: 'reversal', amount: 1000, reverses: 'je_xf' }, [['a_xf_cash', 'XF', null, 0, 1000], ['a_xf_don', 'XF', 'h_don', 1000, 0]]),
  `UPDATE funds SET is_restricted=0 WHERE id='XF'`]);
await run([`INSERT INTO audit_logs (id,tenant_id,actor_user_id,action,created_at) VALUES ('al_r','t1','u_sa','x.test',${now})`]);
await expectErr('R9 INSERT OR REPLACE over an audit log row', 'LEDGER:AUDIT_IMMUTABLE', [
  `INSERT OR REPLACE INTO audit_logs (id,tenant_id,actor_user_id,action,created_at) VALUES ('al_r','t1','u_sa','forged',${now})`]);
await expectErr('R9 INSERT OR REPLACE over a ledger account', 'LEDGER:ACCOUNT_IMMUTABLE', [
  `INSERT OR REPLACE INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,key,name,created_at) VALUES ('a_gf_food','t1','GF','expense','h_food','GF:expense:h_food','renamed',${now})`]);
await run(entry({ id: 'je_memo', type: 'goods_receipt', amount: 0 }, []));
await expectErr('R9 INSERT OR REPLACE over a posted entry that has no lines (memo)', 'LEDGER:POSTED_IMMUTABLE', [
  `INSERT OR REPLACE INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,amount,idempotency_key,created_by,actor_user_id,created_at) VALUES ('je_memo','t1','income','draft','2026-11-20',2026,1,'replaced','u_cash','u_cash',${now})`]);
// the whitespace set lives in two places (schema CHECKs and triggers.sql): keep them identical
(readFileSync(new URL('../src/db/triggers.sql', import.meta.url), 'utf8').includes(WS_SQL))
  ? ok('triggers.sql uses the same whitespace set as schema.ts')
  : bad('whitespace set', 'WS_SQL in src/db/ws.ts differs from triggers.sql');

console.log('\nSecurity');
const imp = (target: string, actor = 'u_sa', mins = 30): InStatement => ({
  sql: `INSERT INTO impersonation_sessions (id,actor_user_id,target_user_id,tenant_id,reason,mode,started_at,expires_at) VALUES (?,?,?,'t1','Support ticket #123 check','read',?,?)`,
  args: [nid('imp'), actor, target, now, now + mins * 60000],
});
await expectOk('super admin impersonates inst admin (read, 30 min)', [imp('u_admin')]);
await expectErr('impersonate another super admin', 'SECURITY:TARGET_IS_SUPER_ADMIN', [imp('u_sa2')]);
await expectErr('non-super-admin impersonates', 'SECURITY:NOT_SUPER_ADMIN', [imp('u_cash', 'u_admin')]);
await expectErr('impersonation > 30 min', 'SECURITY:IMPERSONATION_TOO_LONG', [imp('u_admin', 'u_sa', 31)]);
await expectErr('write mode without elevation reason', 'CHECK constraint failed', [
  `INSERT INTO impersonation_sessions (id,actor_user_id,target_user_id,tenant_id,reason,mode,started_at,expires_at) VALUES ('w','u_sa','u_admin','t1','Support ticket #123','write',${now},${now + 60000})`]);
await expectErr('imp_reason_ck rejects 10+ whitespace/ZWSP characters', 'CHECK constraint failed', [{
  sql: `INSERT INTO impersonation_sessions (id,actor_user_id,target_user_id,tenant_id,reason,mode,started_at,expires_at) VALUES ('w_ws','u_sa','u_admin','t1',?,'read',?,?)`,
  args: [`\n\t\u200B\u00A0${' '.repeat(8)}`, now, now + 60000],
}]);
await expectOk('insert read impersonation session for elevation whitespace test', [{
  sql: `INSERT INTO impersonation_sessions (id,actor_user_id,target_user_id,tenant_id,reason,mode,started_at,expires_at) VALUES ('imp_elev_ws','u_sa','u_admin','t1','Support ticket #456 check','read',?,?)`,
  args: [now, now + 60000],
}]);
await expectErr('imp_write_ck rejects 10+ whitespace/ZWSP elevation reason', 'CHECK constraint failed', [{
  sql: `UPDATE impersonation_sessions SET mode = 'write', elevated_at = ?, elevation_reason = ? WHERE id = 'imp_elev_ws'`,
  args: [now, `\r\n\t\u200B\u00A0${' '.repeat(8)}`],
}]);
await run([`INSERT INTO audit_logs (id,tenant_id,actor_user_id,action,created_at) VALUES ('al1','t1','u_sa','impersonation.start',${now})`]);
await expectErr('audit log delete', 'LEDGER:AUDIT_IMMUTABLE', [`DELETE FROM audit_logs WHERE id='al1'`]);
await expectErr('ledger account delete', 'LEDGER:ACCOUNT_IMMUTABLE', [`DELETE FROM ledger_accounts WHERE id='a_gf_food'`]);

console.log('\nLoans & intra-fund cash/bank moves');
await run([
  `INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES ('pm_gf_bank','t1','bank','Islami Bank',1,${now})`,
  `INSERT INTO parties (id,tenant_id,type,name,name_bn,mobile,is_active,created_at,updated_at) VALUES
     ('party_lender','t1','person','Haji Rahim','হাজী রহিম','+8801711111111',1,${now},${now}),
     ('party_borrower','t1','org','Alor Pothe','আলোর পথে',NULL,1,${now},${now})`,
  `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,payment_method_id,key,name,created_at) VALUES
     ('a_gf_bank','t1','GF','asset_bank','pm_gf_bank','GF:asset_bank:pm_gf_bank','GF Islami Bank',${now})`,
  `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,party_id,key,name,created_at) VALUES
     ('a_gf_liab','t1','GF','liability_loan','party_lender','GF:liability_loan:party_lender','GF Loan Payable (Haji Rahim)',${now}),
     ('a_gf_recv','t1','GF','asset_receivable','party_borrower','GF:asset_receivable:party_borrower','GF Loan Receivable (Alor Pothe)',${now})`,
]);
await expectErr('la_party_ck requires party_id on liability_loan', 'CHECK constraint failed', [
  `INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,party_id,key,name,created_at) VALUES ('a_bad_liab','t1','GF','liability_loan',NULL,'GF:liability_loan:-','Bad',${now})`]);
await expectErr('I7 party_id is immutable on ledger_accounts', 'LEDGER:ACCOUNT_IMMUTABLE', [
  `UPDATE ledger_accounts SET party_id='party_borrower' WHERE id='a_gf_liab'`]);

// 1. loan_receive: borrow ৳1,000 into GF cash
await expectOk('loan_receive (borrow ৳1,000)', [
  ...entry({ id: 'je_loan_rec', type: 'loan_receive', fundId: 'GF', amount: 100000 }, [
    ['a_gf_cash', 'GF', null, 100000, 0],
    ['a_gf_liab', 'GF', null, 0, 100000],
  ]),
  `INSERT INTO loans (id,tenant_id,direction,party_id,fund_id,principal,repaid_amount,opened_on,status,open_entry_id,created_by,created_at,updated_at)
   VALUES ('loan_b1','t1','borrow','party_lender','GF',100000,0,'2026-11-20','open','je_loan_rec','u_admin',${now},${now})`,
]);
(await bal('a_gf_liab')) === -100000 ? ok('liability_loan balance = -100000') : bad('loan_receive bal', String(await bal('a_gf_liab')));

// 2. loan_repay: partial repay ৳400, then block over-repay ৳700
await expectOk('loan_repay (repay ৳400)', [
  ...entry({ id: 'je_loan_rep1', type: 'loan_repay', fundId: 'GF', amount: 40000 }, [
    ['a_gf_liab', 'GF', null, 40000, 0],
    ['a_gf_cash', 'GF', null, 0, 40000],
  ]),
  `UPDATE loans SET repaid_amount=40000, updated_at=${now} WHERE id='loan_b1'`,
]);
await expectErr('I6 loan over-repay blocked', 'LEDGER:LOAN_OVERREPAID', entry({ type: 'loan_repay', fundId: 'GF', amount: 70000 }, [
  ['a_gf_liab', 'GF', null, 70000, 0],
  ['a_gf_cash', 'GF', null, 0, 70000],
]));
await expectErr('loans_repaid_ck blocks repaid_amount > principal', 'CHECK constraint failed', [
  `UPDATE loans SET repaid_amount=100001 WHERE id='loan_b1'`]);

// 3. loan_give: lend ৳500 from GF cash
await expectOk('loan_give (lend ৳500)', [
  ...entry({ id: 'je_loan_give', type: 'loan_give', fundId: 'GF', amount: 50000 }, [
    ['a_gf_recv', 'GF', null, 50000, 0],
    ['a_gf_cash', 'GF', null, 0, 50000],
  ]),
  `INSERT INTO loans (id,tenant_id,direction,party_id,fund_id,principal,repaid_amount,opened_on,status,open_entry_id,created_by,created_at,updated_at)
   VALUES ('loan_l1','t1','lend','party_borrower','GF',50000,0,'2026-11-20','open','je_loan_give','u_admin',${now},${now})`,
]);
(await bal('a_gf_recv')) === 50000 ? ok('asset_receivable balance = +50000') : bad('loan_give bal', String(await bal('a_gf_recv')));

// 4. loan_collect: collect ৳200, then block over-collect ৳400
await expectOk('loan_collect (collect ৳200)', [
  ...entry({ id: 'je_loan_col1', type: 'loan_collect', fundId: 'GF', amount: 20000 }, [
    ['a_gf_cash', 'GF', null, 20000, 0],
    ['a_gf_recv', 'GF', null, 0, 20000],
  ]),
  `UPDATE loans SET repaid_amount=20000, updated_at=${now} WHERE id='loan_l1'`,
]);
await expectErr('I6 loan over-collect blocked', 'LEDGER:LOAN_OVERCOLLECTED', entry({ type: 'loan_collect', fundId: 'GF', amount: 40000 }, [
  ['a_gf_cash', 'GF', null, 40000, 0],
  ['a_gf_recv', 'GF', null, 0, 40000],
]));

// 5. cash_move: intra-fund cash -> bank ৳300, plus invalid cash_move guards
const gfCashBeforeMove = await bal('a_gf_cash');
await expectOk('cash_move (GF cash -> GF bank ৳300)', entry({ id: 'je_cm1', type: 'cash_move', fundId: 'GF', amount: 30000 }, [
  ['a_gf_bank', 'GF', null, 30000, 0],
  ['a_gf_cash', 'GF', null, 0, 30000],
]));
(await bal('a_gf_cash')) === gfCashBeforeMove - 30000 && (await bal('a_gf_bank')) === 30000
  ? ok('cash_move moved ৳300 from cash to bank')
  : bad('cash_move balances', `cash=${await bal('a_gf_cash')} bank=${await bal('a_gf_bank')}`);

await expectErr('cash_move across two funds blocked', 'LEDGER:CASH_MOVE_INVALID', entry({ type: 'cash_move', amount: 10000 }, [
  ['a_mf_cash', 'MF', null, 10000, 0],
  ['a_gf_cash', 'GF', null, 0, 10000],
]));
await expectErr('cash_move header fund_id mismatch blocked', 'LEDGER:CASH_MOVE_INVALID', entry({ type: 'cash_move', fundId: 'MF', amount: 10000 }, [
  ['a_gf_bank', 'GF', null, 10000, 0],
  ['a_gf_cash', 'GF', null, 0, 10000],
]));
await expectErr('cash_move touching non-liquid account blocked', 'LEDGER:CASH_MOVE_INVALID', entry({ type: 'cash_move', fundId: 'GF', amount: 10000 }, [
  ['a_gf_inv', 'GF', null, 10000, 0],
  ['a_gf_cash', 'GF', null, 0, 10000],
]));

// 6. Reversals of loan_repay, loan_collect, and cash_move
await expectOk('reverse loan_repay restores liability', entry({ type: 'reversal', fundId: 'GF', amount: 40000, reverses: 'je_loan_rep1' }, [
  ['a_gf_cash', 'GF', null, 40000, 0],
  ['a_gf_liab', 'GF', null, 0, 40000],
]));
await expectOk('reverse loan_collect restores receivable', entry({ type: 'reversal', fundId: 'GF', amount: 20000, reverses: 'je_loan_col1' }, [
  ['a_gf_recv', 'GF', null, 20000, 0],
  ['a_gf_cash', 'GF', null, 0, 20000],
]));
await expectOk('reverse cash_move restores cash and bank', entry({ type: 'reversal', fundId: 'GF', amount: 30000, reverses: 'je_cm1' }, [
  ['a_gf_cash', 'GF', null, 30000, 0],
  ['a_gf_bank', 'GF', null, 0, 30000],
]));

// 7. v_fund_balances check: liquid, inventory, payable, receivable & net (liquid - payable + receivable)
const vfbGf = await one(`SELECT liquid, inventory, payable, receivable FROM v_fund_balances WHERE tenant_id='t1' AND fund_id='GF'`);
const expectedGfLiquid = (await bal('a_gf_cash')) + (await bal('a_gf_bank'));
Number(vfbGf.liquid) === expectedGfLiquid &&
Number(vfbGf.inventory) === 200000 &&
Number(vfbGf.payable) === 100000 &&
Number(vfbGf.receivable) === 50000 &&
Number(vfbGf.liquid) - Number(vfbGf.payable) + Number(vfbGf.receivable) === expectedGfLiquid - 100000 + 50000
  ? ok(`v_fund_balances GF matches (liquid=${vfbGf.liquid}, inv=${vfbGf.inventory}, payable=${vfbGf.payable}, recv=${vfbGf.receivable})`)
  : bad('v_fund_balances GF', JSON.stringify(vfbGf));

console.log('\nPaper receipt books');
await run([
  `INSERT INTO receipt_books (id,tenant_id,book_no,page_from,page_to,created_by,status,created_at,updated_at)
   VALUES ('rb_01','t1','01',101,150,'u_admin','assigned',${now},${now})`,
  `INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at)
   VALUES ('rba_01','t1','rb_01','m1',101,150,'active','u_admin',${now})`,
  `INSERT INTO memberships (id,tenant_id,user_id,role,created_at,updated_at) VALUES ('m_t2','t2','u_admin','inst_admin',${now},${now})`,
  `INSERT INTO receipt_books (id,tenant_id,book_no,page_from,page_to,created_by,status,created_at,updated_at)
   VALUES ('rb_t2','t2','01',101,150,'u_admin','assigned',${now},${now})`,
  `INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at)
   VALUES ('rba_t2','t2','rb_t2','m_t2',101,150,'active','u_admin',${now})`,
]);

function bookEntry(o: {
  id?: string;
  type?: string;
  createdBy?: string;
  slip?: string | null;
  bookId?: string | null;
  assignmentId?: string | null;
  reverses?: string;
}, lines: Line[], amount = 5000): InStatement[] {
  const id = o.id ?? nid('je_rb');
  const who = o.createdBy ?? 'u_admin';
  return [
    {
      sql: `INSERT INTO journal_entries (id,tenant_id,type,status,entry_date,fiscal_year,fund_id,amount,slip_number,receipt_book_id,receipt_book_assignment_id,reverses_entry_id,reversal_reason,idempotency_key,created_by,actor_user_id,created_at)
            VALUES (?,?,?,'draft','2026-11-20',2026,'GF',?,?,?,?,?,?,?,?,'u_admin',?)`,
      args: [
        id, 't1', o.type ?? 'income', amount,
        o.slip === undefined ? '105' : o.slip,
        o.bookId === undefined ? 'rb_01' : o.bookId,
        o.assignmentId === undefined ? 'rba_01' : o.assignmentId,
        o.reverses ?? null,
        o.reverses ? 'wrong page' : null,
        nid('idem_rb'),
        who,
        now,
      ],
    },
    ...lines.map(([acc, fund, head, dr, cr], i) => ({
      sql: `INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit) VALUES (?,?,?,?,?,?,?,?,?)`,
      args: [nid('jl_rb'), 't1', id, i + 1, acc, fund, head, dr, cr],
    })),
    { sql: `UPDATE journal_entries SET status='posted', posted_at=? WHERE id=?`, args: [now, id] },
  ];
}

await expectOk('paper book valid page 105 posts', bookEntry({ id: 'je_rb_105', slip: '105' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('paper book page below range (100)', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({ slip: '100' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('paper book page above range (151)', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({ slip: '151' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('paper book non-canonical leading zero (0106)', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({ slip: '0106' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('paper book non-digit slip (BK-106)', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({ slip: 'BK-106' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('paper book expense rejected', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({ type: 'expense', slip: '106' }, [
  ['a_gf_food', 'GF', 'h_food', 5000, 0], ['a_gf_cash', 'GF', null, 0, 5000]]));
await expectErr('paper book assigned to another member', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({ createdBy: 'u_cash', slip: '106' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('paper book cross-tenant assignment rejected', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({ bookId: 'rb_t2', assignmentId: 'rba_t2', slip: '106' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('paper book duplicate page 105 blocked by unique index', 'UNIQUE constraint failed', bookEntry({ slip: '105' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectOk('reversing page-105 entry succeeds', bookEntry({
  id: 'je_rb_105_rev', type: 'reversal', reverses: 'je_rb_105', slip: null, bookId: null, assignmentId: null,
}, [['a_gf_don', 'GF', 'h_don', 5000, 0], ['a_gf_cash', 'GF', null, 0, 5000]]));
await expectErr('reused page 105 remains blocked after reversal', 'UNIQUE constraint failed', bookEntry({ slip: '105' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));

await expectOk('expense without a book posts before linking', bookEntry({
  id: 'je_rb_expense', type: 'expense', slip: null, bookId: null, assignmentId: null,
}, [['a_gf_food', 'GF', 'h_food', 5000, 0], ['a_gf_cash', 'GF', null, 0, 5000]]));
const linkExpense = (page: number, actor = 'u_admin') => ({
  sql: `INSERT INTO receipt_book_links (id,tenant_id,entry_id,book_id,assignment_id,page,linked_by,created_at)
        VALUES ('late-expense','t1','je_rb_expense','rb_01','rba_01',?,?,?)`,
  args: [page, actor, now],
});
await expectErr('late link cannot reuse a reversed entry’s page', 'LEDGER:RECEIPT_PAGE_ALREADY_USED', [linkExpense(105)]);
await expectErr('late link must fall within the active assignment', 'LEDGER:RECEIPT_BOOK_INVALID', [linkExpense(100)]);
await expectOk('late expense link consumes a page without rewriting the entry', [linkExpense(106, 'u_cash')]);
await expectErr('late links are immutable', 'LEDGER:POSTED_IMMUTABLE', ["UPDATE receipt_book_links SET page=107 WHERE id='late-expense'"]);
await expectErr('late links cannot be deleted', 'LEDGER:POSTED_IMMUTABLE', ["DELETE FROM receipt_book_links WHERE id='late-expense'"]);
await expectErr('posting cannot reuse a late-linked page', 'LEDGER:RECEIPT_PAGE_ALREADY_USED', bookEntry({ slip: '106' }, [
  ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));

await expectOk('unlinked income posts and reverses before late-link attempt', [
  ...bookEntry({ id: 'je_rb_unlinked', slip: null, bookId: null, assignmentId: null }, [
    ['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]),
  ...bookEntry({ id: 'je_rb_unlinked_rev', type: 'reversal', reverses: 'je_rb_unlinked', slip: null, bookId: null, assignmentId: null }, [
    ['a_gf_don', 'GF', 'h_don', 5000, 0], ['a_gf_cash', 'GF', null, 0, 5000]]),
]);
await expectErr('late link rejects reversed entry', 'LEDGER:RECEIPT_BOOK_INVALID', [{
  sql: `INSERT INTO receipt_book_links (id,tenant_id,entry_id,book_id,assignment_id,page,linked_by,created_at)
        VALUES ('late-reversed','t1','je_rb_unlinked','rb_01','rba_01',107,'u_admin',?)`,
  args: [now],
}]);

// Return rba_01 at page 120 and reassign 121..150 to u_cash (m2)
await run([
  `UPDATE receipt_book_assignments SET status='returned', amount_collected=0, last_used_page=120, returned_by='u_admin', returned_at=${now} WHERE id='rba_01'`,
  `UPDATE receipt_books SET status='assigned', updated_at=${now} WHERE id='rb_01'`,
  `INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at)
   VALUES ('rba_02','t1','rb_01','m2',121,150,'active','u_admin',${now})`,
]);
await expectErr('old holder cannot post on returned assignment', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({
  createdBy: 'u_admin', slip: '110', bookId: 'rb_01', assignmentId: 'rba_01',
}, [['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('new holder cannot use page <= 120', 'LEDGER:RECEIPT_BOOK_INVALID', bookEntry({
  createdBy: 'u_cash', slip: '120', bookId: 'rb_01', assignmentId: 'rba_02',
}, [['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectOk('new holder can use reassigned page 121', bookEntry({
  id: 'je_rb_121', createdBy: 'u_cash', slip: '121', bookId: 'rb_01', assignmentId: 'rba_02',
}, [['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));

await expectOk('unlinked income posts for returned-assignment late-link guard', bookEntry({
  id: 'je_rb_late_after_ret', slip: null, bookId: null, assignmentId: null,
}, [['a_gf_cash', 'GF', null, 5000, 0], ['a_gf_don', 'GF', 'h_don', 0, 5000]]));
await expectErr('late link rejects returned assignment', 'LEDGER:RECEIPT_BOOK_INVALID', [{
  sql: `INSERT INTO receipt_book_links (id,tenant_id,entry_id,book_id,assignment_id,page,linked_by,created_at)
        VALUES ('late-returned','t1','je_rb_late_after_ret','rb_01','rba_01',108,'u_admin',?)`,
  args: [now],
}]);
await expectErr('book cannot close permanently while an assignment is active', 'LEDGER:RECEIPT_BOOK_INVALID', [
  `UPDATE receipt_books SET status='completed', updated_at=${now} WHERE id='rb_01'`,
]);
await expectOk('returning active assignment allows permanent book closure', [
  `UPDATE receipt_book_assignments SET status='returned', amount_collected=5000, last_used_page=121, returned_by='u_admin', returned_at=${now} WHERE id='rba_02'`,
  `UPDATE receipt_books SET status='completed', updated_at=${now} WHERE id='rb_01'`,
]);
await expectErr('completed book cannot reopen', 'LEDGER:RECEIPT_BOOK_INVALID', [
  `UPDATE receipt_books SET status='available', updated_at=${now} WHERE id='rb_01'`,
]);
await expectErr('completed book cannot receive a new assignment', 'LEDGER:RECEIPT_BOOK_INVALID', [
  `INSERT INTO receipt_book_assignments (id,tenant_id,book_id,membership_id,page_from,page_to,status,assigned_by,assigned_at)
   VALUES ('rba_03','t1','rb_01','m2',122,150,'active','u_admin',${now})`,
]);

console.log('\nRole permissions triggers');
await expectOk('inst_admin inserts grantable role_permission override', [
  `INSERT INTO role_permissions (id,tenant_id,role,capability,allowed,unconditional,updated_by,updated_at)
   VALUES ('rp_1','t1','cashier','receipt_book.manage',1,0,'u_admin',${now})`,
]);
await expectOk('inst_admin updates existing role_permission override', [
  `UPDATE role_permissions SET allowed=0, updated_by='u_admin', updated_at=${now} WHERE id='rp_1'`,
]);
await expectErr('non-admin member cannot insert role_permission', 'SECURITY:ROLE_PERMISSION_INVALID', [
  `INSERT INTO role_permissions (id,tenant_id,role,capability,allowed,unconditional,updated_by,updated_at)
   VALUES ('rp_bad1','t1','cashier','fund.manage',1,0,'u_col',${now})`,
]);
await expectErr('cross-tenant admin cannot insert role_permission', 'SECURITY:ROLE_PERMISSION_INVALID', [
  `INSERT INTO role_permissions (id,tenant_id,role,capability,allowed,unconditional,updated_by,updated_at)
   VALUES ('rp_bad2','t1','cashier','fund.manage',1,0,'u_t2_admin',${now})`,
]);
await expectErr('locked capability user.manage rejected by trigger', 'SECURITY:ROLE_PERMISSION_INVALID', [
  `INSERT INTO role_permissions (id,tenant_id,role,capability,allowed,unconditional,updated_by,updated_at)
   VALUES ('rp_bad3','t1','cashier','user.manage',1,0,'u_admin',${now})`,
]);
await expectErr('locked capability transfer.manage rejected by trigger', 'SECURITY:ROLE_PERMISSION_INVALID', [
  `INSERT INTO role_permissions (id,tenant_id,role,capability,allowed,unconditional,updated_by,updated_at)
   VALUES ('rp_bad4','t1','collector','transfer.manage',1,0,'u_admin',${now})`,
]);
await expectErr('updating role_permission identity columns rejected by trigger', 'SECURITY:ROLE_PERMISSION_INVALID', [
  `UPDATE role_permissions SET role='collector', updated_by='u_admin', updated_at=${now} WHERE id='rp_1'`,
]);

// final reconciliation: cached balances == Σ posted lines
const drift = await one(`SELECT COUNT(*) n FROM ledger_accounts a WHERE a.balance <> COALESCE((SELECT SUM(l.debit-l.credit) FROM journal_lines l JOIN journal_entries e ON e.id=l.entry_id AND e.status='posted' WHERE l.account_id=a.id),0)`);
Number(drift.n) === 0 ? ok('reconciliation: cached balances == Σ posted lines') : bad('reconciliation', `${drift.n} accounts drifted`);
const tb = Number((await one(`SELECT SUM(balance) s FROM ledger_accounts WHERE tenant_id='t1'`)).s);
tb === 0 ? ok('trial balance: Σ all account balances = 0') : bad('trial balance', String(tb));

db.close(); // file is removed at next run start (Windows keeps the handle briefly)
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
