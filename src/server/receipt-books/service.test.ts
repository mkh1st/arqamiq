import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { migrate } from 'drizzle-orm/libsql/migrator';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { migrateDb } from '@/db/migrate';
import { resolveCtx } from '@/db/repo';
import * as schema from '@/db/schema';
import { linkReceiptPage } from '@/server/ledger/receipt-book-link';
import { assignBook, completeBook, createBook, readRegister, returnBook } from './service';

const dir = mkdtempSync(join(tmpdir(), 'aq-receipt-books-'));
const client = createClient({ url: `file:${join(dir, 'register.db').replaceAll('\\', '/')}` });
const db = drizzle(client, { schema });
const deps = { client, db };
const NOW = Date.now();
const exec = (sql: string, args: (string | number)[] = []) => client.execute({ sql, args });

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
