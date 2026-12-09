import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { SettingsNav } from '@/components/settings/settings-nav';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SearchablePicker } from '@/components/ui/searchable-picker';
import { EmptyState } from '@/components/ui/states';
import { AUDIT_PAGE_SIZE } from '@/db/repo';
import { Link } from '@/i18n/navigation';
import { isEntryDate } from '@/lib/date';
import { getCtx, tenantDb } from '@/server/auth/ctx';
import { settingsNavVisibility } from '@/server/settings/nav-visibility';

type Query = Record<string, string | string[] | undefined>;
const value = (query: Query, key: string, limit: number) =>
  typeof query[key] === 'string' ? query[key].trim().slice(0, limit) : '';
const dayStart = (value: string) => new Date(`${value}T00:00:00+06:00`);

export default async function InstitutionAuditPage({ params, searchParams }: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Query>;
}) {
  const { slug } = await params;
  const ctx = await getCtx(slug);
  if (ctx.role !== 'inst_admin') notFound();

  const query = await searchParams;
  const actor = value(query, 'actor', 64);
  const action = value(query, 'action', 100);
  const from = value(query, 'from', 10);
  const to = value(query, 'to', 10);
  const cursor = value(query, 'cursor', 64);
  const invalidDates = Boolean((from && !isEntryDate(from)) || (to && !isEntryDate(to)) || (from && to && from > to));

  const repo = tenantDb(ctx);
  const [events, members, actions, t, format, access] = await Promise.all([
    invalidDates ? [] : repo.listAudit({
      actor, action, cursor,
      from: from ? dayStart(from) : undefined,
      through: to ? new Date(dayStart(to).getTime() + 86_400_000) : undefined,
    }),
    repo.listTenantMembers(), repo.listAuditActions(), getTranslations('settings.audit'), getFormatter(), getTranslations('adminAccess'),
  ]);
  const route = `/t/${ctx.tenant.slug}/settings/audit`;
  const next = events.length > AUDIT_PAGE_SIZE ? events[AUDIT_PAGE_SIZE - 1]?.id : undefined;
  const dateLabel = (date: Date) => format.dateTime(date, {
    dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Dhaka',
  });
  const actionLabel = (code: string) => code === 'tenant.profile.update' ? t('profileUpdated') : code;
  const fieldValue = (v: unknown) => String(v ?? t('emptyValue'));

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-5 p-4 sm:p-6">
      <h1 className="text-xl font-semibold text-slate-900">{t('title')}</h1>
      <SettingsNav slug={ctx.tenant.slug} visible={settingsNavVisibility(ctx)} />
      <Link href={`${route}?action=impersonation`} className="inline-flex min-h-11 items-center text-brand underline">{access('log')}</Link>
      <form method="get" className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2">
        <SearchablePicker label={t('actor')} name="actor" defaultValue={actor} testId="audit-actor-picker"
          options={[
            { id: '', label: t('allActors') },
            ...(actor && !members.some((member) => member.userId === actor) ? [{ id: actor, label: actor }] : []),
            ...[...members].sort((a, b) => a.name.localeCompare(b.name))
              .map((member) => ({ id: member.userId, label: member.name, detail: member.mobile })),
          ]} />
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          {t('action')}
          <select name="action" defaultValue={action} className="min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-base">
            <option value="">{t('allActions')}</option>
            {action && !actions.includes(action) && <option value={action}>{actionLabel(action)}</option>}
            {actions.map((code) => <option key={code} value={code}>{actionLabel(code)}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          {t('from')}
          <Input type="date" name="from" defaultValue={from} />
        </label>
        <label className="grid min-w-0 gap-1 text-sm font-medium">
          {t('to')}
          <Input type="date" name="to" defaultValue={to} />
        </label>
        <div className="flex flex-wrap items-center gap-3 sm:col-span-2">
          <Button type="submit">{t('apply')}</Button>
          <Link href={route} className="inline-flex min-h-11 items-center text-sm text-brand underline underline-offset-4">{t('clear')}</Link>
        </div>
      </form>
      {invalidDates ? <p role="alert" className="text-sm text-rose-700">{t('invalidDates')}</p> : events.length === 0 ? (
        <EmptyState title={t('empty')} />
      ) : (
        <ol className="grid gap-3">
          {events.slice(0, AUDIT_PAGE_SIZE).map((event) => {
            const before = event.profileBefore;
            const after = event.profileAfter;
            const changed = before && after ? Object.keys(after).filter((key) => before[key] !== after[key]) : [];
            return (
              <li key={event.id} className="min-w-0 rounded-xl border border-slate-200 bg-white p-4">
                <article className="grid gap-2 break-words">
                  <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                    <h2 className="font-semibold">{actionLabel(event.action)}</h2>
                    <time dateTime={event.createdAt.toISOString()} className="text-sm text-slate-600">{dateLabel(event.createdAt)}</time>
                  </div>
                  <p className="text-sm text-slate-700">{event.actorName ?? t('unattributed')}</p>
                  {event.entityId && <p className="text-xs text-slate-600">{t('reference', { id: event.entityId })}</p>}
                  {changed.length > 0 && (
                    <dl className="grid gap-2 border-t border-slate-200 pt-2 text-sm">
                      {changed.map((key) => (
                        <div key={key}>
                          <dt className="font-medium">{t(`fields.${key}`)}</dt>
                          <dd>{t('before', { value: fieldValue(before?.[key]) })}</dd>
                          <dd>{t('after', { value: fieldValue(after?.[key]) })}</dd>
                        </div>
                      ))}
                    </dl>
                  )}
                </article>
              </li>
            );
          })}
        </ol>
      )}
      {next && <Link href={{ pathname: route, query: { actor, action, from, to, cursor: next } }} className="inline-flex min-h-11 items-center self-start font-medium text-brand underline underline-offset-4">{t('older')}</Link>}
    </main>
  );
}
