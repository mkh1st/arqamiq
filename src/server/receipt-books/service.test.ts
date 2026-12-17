import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { createTenantDb, resolveCtx, tables } from '@/db/repo';
import * as schema from '@/db/schema';
import { linkReceiptPage } from '@/server/ledger/receipt-book-link';
import { assignBook, completeBook, createBook, readRegister, returnBook } from './service';

const dir = mkdtempSync(join(tmpdir(), 'aq-receipt-books-'));
const client = createClient({ url: `file:${join(dir, 'register.db').replaceAll('\\', '/')}` });
const db = drizzle(client, { schema });
const deps = { client, db };
const NOW = Date.now();
const exec = (sql: string, args: (string | number | null)[] = []) => client.execute({ sql, args });

async function user(userId: string) {
  const person = { id: userId, name: userId, email: `${userId}@example.com`, mobile: null, locale: 'en' as const };
  await exec('INSERT INTO users (id,name,email,created_at,updated_at) VALUES (?,?,?,?,?)', [
    person.id, person.name, person.email, NOW, NOW,
  ]);
  return person;
}

async function tenant(slug: string) {
  const person = await user(`admin-${slug}`);
  await exec('INSERT INTO tenants (id,slug,name,mobile,address,receipt_prefix,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    [slug, slug, slug, '+8801712345678', 'Dhaka', 'RB', person.id, NOW, NOW]);
  return member(slug, person, 'inst_admin');
}

async function member(slug: string, person: Awaited<ReturnType<typeof user>>, role: 'inst_admin' | 'collector') {
  await exec('INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)',
    [`${slug}-${person.id}`, slug, person.id, role, 'active', NOW, NOW]);
  const ctx = await resolveCtx(db, person, slug);
  if (!ctx) throw new Error('Failed to resolve fixture membership');
  return ctx;
}

beforeAll(async () => { await migrateDb(client); });
afterAll(() => {
  client.close();
  try { rmSync(dir, { recursive: true, force: true }); } catch { /* Windows can briefly retain the test file handle. */ }
});

it('upgrades an existing register and preserves historical journal slips and foreign keys', async () => {
  const migrationsFolder = join(dir, 'before-register');
  const meta = join(migrationsFolder, 'meta');
  mkdirSync(meta, { recursive: true });
  const journal = JSON.parse(readFileSync('drizzle/meta/_journal.json', 'utf8')) as {
    entries: { idx: number; tag: string }[];
  };
  journal.entries = journal.entries.filter(({ idx }) => idx < 17);
  for (const { tag } of journal.entries) copyFileSync(`drizzle/${tag}.sql`, join(migrationsFolder, `${tag}.sql`));
  writeFileSync(join(meta, '_journal.json'), JSON.stringify(journal));
  const old = createClient({ url: `file:${join(dir, 'upgrade.db').replaceAll('\\', '/')}` });
  try {
    await migrate(drizzle(old), { migrationsFolder });
    await old.executeMultiple(`
      INSERT INTO users (id,name,email,created_at,updated_at) VALUES ('old-user','Staff','old@example.com',1,1);
      INSERT INTO tenants (id,slug,name,mobile,address,created_by,created_at,updated_at)
        VALUES ('old-tenant','old','Old school','+8801712345678','Dhaka','old-user',1,1);
      INSERT INTO memberships (id,tenant_id,user_id,role,status,created_at,updated_at)
        VALUES ('old-member','old-tenant','old-user','inst_admin','active',1,1);
      INSERT INTO receipt_books (id,tenant_id,membership_id,book_number,page_from,page_to,assigned_by,created_at)
        VALUES ('old-book','old-tenant','old-member','Legacy',1,50,'old-user',1);
      INSERT INTO journal_entries (id,tenant_id,type,entry_date,fiscal_year,slip_number,idempotency_key,created_by,actor_user_id,created_at)
        VALUES ('old-slip','old-tenant','income','2026-01-01',2026,'PAPER-1','old-slip','old-user','old-user',1);
    `);
    await migrateDb(old);
    expect((await old.execute('SELECT id FROM receipt_books')).rows).toEqual([]);
    expect((await old.execute('SELECT slip_number, receipt_book_id FROM journal_entries')).rows)
      .toEqual([{ slip_number: 'PAPER-1', receipt_book_id: null }]);
    expect((await old.execute('PRAGMA foreign_key_check')).rows).toEqual([]);
  } finally {
    old.close();
  }
});

it('registers non-overlapping books, isolates members and tenants, and reassigns a returned book once', async () => {
  const admin = await tenant('register-a');
  const other = await tenant('register-b');
  const collector = await member(admin.tenant.slug, await user('collector-a'), 'collector');
  const successor = await member(admin.tenant.slug, await user('collector-b'), 'collector');
  const input = { bookNumber: 'ｂｏｏｋ-a', pageFrom: '১০১', pageTo: '১৫০' };

  expect(await createBook(admin, deps, input)).toBe('created');
  expect(await createBook(admin, deps, { ...input, bookNumber: 'book-A', pageFrom: 201, pageTo: 250 })).toBe('duplicate');
  expect(await createBook(admin, deps, { ...input, bookNumber: 'book-B', pageFrom: 150, pageTo: 175 })).toBe('overlap');
  expect(await createBook(admin, deps, { ...input, bookNumber: 'book-B', pageFrom: 151, pageTo: 175 })).toBe('created');
  expect(await createBook(other, deps, input)).toBe('created');
  await expect(createBook(collector, deps, input)).rejects.toMatchObject({ code: 'FORBIDDEN' });

  const { books: [first, second] } = await readRegister(admin, deps);
  const assign = (bookId: string, membershipId = collector.membership.id) => assignBook(admin, deps, { bookId, membershipId });
  expect(await assignBook(other, deps, { bookId: first!.id, membershipId: other.membership.id })).toBe('bookUnavailable');
  expect(await assign(first!.id, other.membership.id)).toBe('memberUnavailable');
  const raced = await Promise.all([assign(first!.id), assign(first!.id)]);
  expect(raced.sort()).toEqual(['assigned', 'bookUnavailable']);
  expect(await assign(second!.id)).toBe('assigned');
  const own = await readRegister(collector, deps);
  expect(own.viewAll).toBe(false);
  expect(own.books).toHaveLength(2);
  expect((await readRegister(successor, deps)).books).toEqual([]);
  const assignment = own.books[0]!.assignments[0]!;
  const returnedBook = { assignmentId: assignment.id, verification: assignment.verification, lastUsedPage: 120 };
  await expect(returnBook(collector, deps, returnedBook)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(await returnBook(other, deps, returnedBook)).toBe('invalid');
  expect(await returnBook(admin, deps, { ...returnedBook, lastUsedPage: 151 })).toBe('pageOutside');
  expect(await Promise.all([
    returnBook(admin, deps, returnedBook),
    returnBook(admin, deps, returnedBook),
  ])).toEqual(['returned', 'returned']);
  expect(await assign(first!.id, successor.membership.id)).toBe('assigned');
  expect((await readRegister(collector, deps)).books.map(({ id }) => id)).toEqual([second!.id]);

  const history = (await readRegister(admin, deps)).books[0]!;
  expect(history.assignments).toMatchObject([
    { pageFrom: 101, pageTo: 150, lastUsedPage: 120, returnNote: null, amountCollected: 0, status: 'returned' },
    { membershipId: successor.membership.id, pageFrom: 121, pageTo: 150, status: 'active' },
  ]);
  const audit = await exec("SELECT action FROM audit_logs WHERE entity_id = ? AND action = 'receipt_book.return'", [first!.id]);
  expect(audit.rows).toHaveLength(1);
});

it('returns an untouched book without consuming a page', async () => {
  const admin = await tenant('register-c');
  await createBook(admin, deps, { bookNumber: 'C', pageFrom: 1, pageTo: 50 });
  const [book] = (await readRegister(admin, deps)).books;
  const assign = () => assignBook(admin, deps, { bookId: book!.id, membershipId: admin.membership.id });
  await assign();
  const [assignment] = (await readRegister(admin, deps)).books[0]!.assignments;
  const input = { assignmentId: assignment!.id, verification: assignment!.verification };

  expect(await returnBook(admin, deps, { ...input, lastUsedPage: '' })).toBe('invalid');
  expect(await returnBook(admin, deps, { ...input, lastUsedPage: '', unused: true })).toBe('returned');
  await assign();
  expect((await readRegister(admin, deps)).books[0]).toMatchObject({
    status: 'assigned',
    assignments: [{ lastUsedPage: null, status: 'returned', pageFrom: 1 }, { pageFrom: 1, status: 'active' }],
  });
});

it('limits late links to eligible staff, unused pages and active assignments', async () => {
  const admin = await tenant('register-links');
  const other = await tenant('register-links-other');
  const holder = await member(admin.tenant.slug, await user('link-holder'), 'collector');
  const outsider = await member(admin.tenant.slug, await user('link-outsider'), 'collector');
  await createBook(admin, deps, { bookNumber: 'LINKS', pageFrom: 20, pageTo: 25 });
  const [book] = (await readRegister(admin, deps)).books;
  await assignBook(admin, deps, { bookId: book!.id, membershipId: holder.membership.id });
  expect(await completeBook(admin, deps, book!.id)).toBe('bookUnavailable');

  async function goods(id: string, createdBy: string) {
    await exec(`INSERT INTO journal_entries (id,tenant_id,type,entry_date,fiscal_year,amount,is_in_kind,idempotency_key,created_by,actor_user_id,created_at)
      VALUES (?,?,'goods_receipt','2026-12-18',2026,0,1,?,?,?,?)`, [id, admin.tenant.id, id, createdBy, createdBy, NOW]);
    await exec("UPDATE journal_entries SET status='posted', posted_at=? WHERE id=?", [NOW, id]);
  }

  await goods('link-own', holder.user.id);
  await goods('link-other', outsider.user.id);
  await goods('link-unassigned', admin.user.id);
  await expect(linkReceiptPage(other, deps, { entryId: 'link-own', page: '20' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(linkReceiptPage(outsider, deps, { entryId: 'link-own', page: '20' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  expect(await linkReceiptPage(outsider, deps, { entryId: 'link-other', page: '20' })).toBe('outside');
  expect(await linkReceiptPage(holder, deps, { entryId: 'link-own', page: '২০' })).toEqual({ page: 20, bookNumber: 'LINKS' });
  expect(await linkReceiptPage(admin, deps, { entryId: 'link-other', page: '20' })).toBe('used');
  expect(await linkReceiptPage(admin, deps, { entryId: 'link-other', page: '21' })).toEqual({ page: 21, bookNumber: 'LINKS' });
  const [assignment] = (await readRegister(admin, deps, book!.id)).books[0]!.assignments;
  expect(assignment?.summary?.pages).toEqual([20, 21]);
  expect(await returnBook(admin, deps, { assignmentId: assignment!.id, lastUsedPage: 21, verification: assignment!.verification })).toBe('returned');
  expect(await completeBook(admin, deps, book!.id)).toBe('completed');
  expect(await linkReceiptPage(admin, deps, { entryId: 'link-unassigned', page: '22' })).toBe('outside');
  expect(await assignBook(admin, deps, { bookId: book!.id, membershipId: holder.membership.id })).toBe('bookUnavailable');
  expect((await readRegister(outsider, deps, book!.id)).books).toEqual([]);
  expect((await readRegister(holder, deps, book!.id)).books[0]?.assignments[0]?.summary?.transactions.map(({ id }) => id)).toEqual(['link-own']);
  expect((await exec('SELECT slip_number, receipt_book_id FROM journal_entries WHERE id = ?', ['link-own'])).rows)
    .toEqual([{ slip_number: null, receipt_book_id: null }]);
});

it('enforces LEDGER_ONLY, PII redaction, error codes, reversal math and delegated completeBook', async () => {
  const admin = await tenant('register-links-extra');
  const other = await tenant('register-links-extra-other');
  const holderUser = await user('link-extra-holder');
  const outsiderUser = await user('link-extra-outsider');
  await exec('UPDATE users SET mobile = ? WHERE id = ?', ['+8801711112222', holderUser.id]);
  const holder = await member(admin.tenant.slug, holderUser, 'collector');
  const outsider = await member(admin.tenant.slug, outsiderUser, 'collector');

  await createBook(admin, deps, { bookNumber: 'EX-1', pageFrom: 1, pageTo: 10 });
  await createBook(admin, deps, { bookNumber: 'EX-2', pageFrom: 11, pageTo: 20 });
  const reg = await readRegister(admin, deps);
  const book1 = reg.books.find((b) => b.bookNumber === 'EX-1')!;
  const book2 = reg.books.find((b) => b.bookNumber === 'EX-2')!;
  await assignBook(admin, deps, { bookId: book1.id, membershipId: holder.membership.id });

  await exec(`INSERT INTO funds (id,tenant_id,code,name,is_restricted,allow_overdraft,is_active,sort_order,created_at,updated_at)
    VALUES ('f-ex',?,'GF','General',0,0,1,1,?,?)`, [admin.tenant.id, NOW, NOW]);
  await exec(`INSERT INTO heads (id,tenant_id,kind,code,name,scope,is_system,is_active,sort_order,created_at,updated_at)
    VALUES ('h-ex',?,'income','DON','Donation','global',0,1,1,?,?)`, [admin.tenant.id, NOW, NOW]);
  await exec(`INSERT INTO ledger_accounts (id,tenant_id,fund_id,type,head_id,key,name,balance,created_at)
    VALUES ('la-ex-cash',?,'f-ex','asset_cash',NULL,'f-ex:asset_cash:-','Cash',0,?),
           ('la-ex-inc',?,'f-ex','income','h-ex','f-ex:income:h-ex','Donation',0,?)`, [
    admin.tenant.id, NOW, admin.tenant.id, NOW,
  ]);
  await exec(`INSERT INTO payment_methods (id,tenant_id,type,label,is_active,created_at) VALUES ('pm-cash',?,'cash','Cash',1,?)`, [admin.tenant.id, NOW]);

  async function postWithLines(o: {
    id: string;
    type: string;
    amount: number;
    createdBy: string;
    pm?: string | null;
    reverses?: string | null;
    reason?: string | null;
    reverseOrder?: boolean;
  }) {
    await exec(`INSERT INTO journal_entries (id,tenant_id,type,entry_date,fiscal_year,fund_id,payment_method_id,amount,is_in_kind,reverses_entry_id,reversal_reason,idempotency_key,created_by,actor_user_id,created_at)
      VALUES (?,?,?,'2026-12-18',2026,'f-ex',?,?,0,?,?,?,?,?,?)`, [
      o.id, admin.tenant.id, o.type, o.pm ?? null, o.amount, o.reverses ?? null, o.reason ?? null, o.id, o.createdBy, o.createdBy, NOW,
    ]);
    const dr = o.reverseOrder ? ['la-ex-inc', 'h-ex'] : ['la-ex-cash', null];
    const cr = o.reverseOrder ? ['la-ex-cash', null] : ['la-ex-inc', 'h-ex'];
    await exec(`INSERT INTO journal_lines (id,tenant_id,entry_id,line_no,account_id,fund_id,head_id,debit,credit)
      VALUES (?,?,?,1,?,'f-ex',?,?,0),(?,?,?,2,?,'f-ex',?,0,?)`, [
      `${o.id}-1`, admin.tenant.id, o.id, dr[0]!, dr[1] ?? null, o.amount,
      `${o.id}-2`, admin.tenant.id, o.id, cr[0]!, cr[1] ?? null, o.amount,
    ]);
    await exec("UPDATE journal_entries SET status='posted', posted_at=? WHERE id=?", [NOW, o.id]);
  }

  await postWithLines({ id: 'ex-inc', type: 'income', amount: 50000, createdBy: holder.user.id, pm: 'pm-cash' });
  await postWithLines({ id: 'ex-trf', type: 'transfer', amount: 10000, createdBy: admin.user.id });
  await postWithLines({ id: 'ex-rev-src', type: 'income', amount: 10000, createdBy: holder.user.id, pm: 'pm-cash' });
  await postWithLines({ id: 'ex-rev-dst', type: 'reversal', amount: 10000, createdBy: admin.user.id, reverses: 'ex-rev-src', reason: 'err', reverseOrder: true });

  await exec(`INSERT INTO journal_entries (id,tenant_id,type,entry_date,fiscal_year,amount,is_in_kind,slip_number,receipt_book_id,receipt_book_assignment_id,idempotency_key,created_by,actor_user_id,created_at)
    VALUES ('ex-orig',?,'goods_receipt','2026-12-18',2026,0,1,'2',?,?,'ex-orig',?,?,?)`, [
    admin.tenant.id, book1.id, (await readRegister(admin, deps, book1.id)).books[0]!.assignments[0]!.id, holder.user.id, holder.user.id, NOW,
  ]);
  await exec("UPDATE journal_entries SET status='posted', posted_at=? WHERE id='ex-orig'", [NOW]);

  // Error classification: alreadyLinked, ineligible, forbidden
  expect(await linkReceiptPage(holder, deps, { entryId: 'ex-orig', page: '3' })).toBe('alreadyLinked');
  expect(await linkReceiptPage(admin, deps, { entryId: 'ex-trf', page: '3' })).toBe('ineligible');
  expect(await linkReceiptPage(holder, deps, { entryId: 'ex-rev-src', page: '3' })).toBe('ineligible');
  await expect(linkReceiptPage(other, deps, { entryId: 'ex-inc', page: '3' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await expect(linkReceiptPage(outsider, deps, { entryId: 'ex-inc', page: '3' })).rejects.toMatchObject({ code: 'FORBIDDEN' });

  // Late-linked cash income counts until reversed; reversed page stays permanently consumed
  expect(await linkReceiptPage(holder, deps, { entryId: 'ex-inc', page: '4' })).toEqual({ page: 4, bookNumber: 'EX-1' });
  expect((await readRegister(admin, deps, book1.id)).books[0]!.assignments[0]!.summary).toMatchObject({
    amount: 50000,
    pages: [2, 4],
  });

  await postWithLines({ id: 'ex-inc-rev', type: 'reversal', amount: 50000, createdBy: admin.user.id, reverses: 'ex-inc', reason: 'mistake', reverseOrder: true });

  const afterRev = (await readRegister(admin, deps, book1.id)).books[0]!.assignments[0]!;
  expect(afterRev.summary).toMatchObject({ amount: 0, pages: [2, 4] });
  expect(await linkReceiptPage(admin, deps, { entryId: 'ex-inc', page: '5' })).toBe('alreadyLinked');
  await postWithLines({ id: 'ex-inc2', type: 'income', amount: 1000, createdBy: holder.user.id, pm: 'pm-cash' });
  expect(await linkReceiptPage(holder, deps, { entryId: 'ex-inc2', page: '4' })).toBe('used');

  // Non-viewAll ledger read returns only referenced members with redacted mobile/email
  const holderView = await readRegister(holder, deps, book1.id);
  expect(holderView.members.map((m) => m.userId).sort()).toEqual([admin.user.id, holder.user.id].sort());
  for (const m of holderView.members) {
    expect(m.mobile).toBeNull();
    expect(m.email).toBeNull();
  }

  // LEDGER_OWNED rejects non-ledgerWriter inserts into receipt_book_links
  await expect(
    createTenantDb(admin, deps).write((tx) => tx.insert(tables.receiptBookLinks, {
      id: 'bad-direct-link', entryId: 'ex-inc2', bookId: book1.id, assignmentId: afterRev.id, page: 5, linkedBy: admin.user.id,
    })),
  ).rejects.toMatchObject({ code: 'LEDGER_ONLY' });

  // Delegated collector with receipt_book.manage can complete an available book
  await expect(completeBook(holder, deps, book2.id)).rejects.toMatchObject({ code: 'FORBIDDEN' });
  await exec(`INSERT INTO role_permissions (id,tenant_id,role,capability,allowed,unconditional,updated_by,updated_at)
    VALUES ('rp-col-rb',?,'collector','receipt_book.manage',1,1,?,?)`, [admin.tenant.id, admin.user.id, NOW]);
  const delegatedHolder = await resolveCtx(db, { ...holderUser, mobile: '+8801711112222' }, admin.tenant.slug);
  expect(await completeBook(delegatedHolder!, deps, book2.id)).toBe('completed');
});
