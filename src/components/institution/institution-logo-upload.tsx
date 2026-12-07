'use client';

import { ImagePlus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { institutionLogoUrl } from '@/lib/institution-logo';
import { uploadInstitutionLogoAction } from '@/server/tenants/actions';

export function InstitutionLogoUpload({ slug, hasLogo, writable }: { slug: string; hasLogo: boolean; writable: boolean }) {
  const t = useTranslations('institution.profile');
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<'logoSaved' | 'logoFailed' | null>(null);
  const [version, setVersion] = useState(0);

  async function upload(file: File) {
    setBusy(true);
    setResult(null);
    try {
      const { compressLogo } = await import('@/lib/compress');
      const { file: logo } = await compressLogo(file);
      const data = new FormData();
      data.set('logo', logo);
      if (!await uploadInstitutionLogoAction(slug, data)) {
        setResult('logoFailed');
        return;
      }
      setVersion((n) => n + 1);
      setResult('logoSaved');
      router.refresh();
    } catch {
      setResult('logoFailed');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mb-5 grid gap-2">
      <h2 className="text-sm font-semibold">{t('logo')}</h2>
      <input ref={input} type="file" accept="image/*" data-testid="institution-logo-file"
        aria-label={t('uploadLogo')} className="hidden" tabIndex={-1} disabled={!writable || busy}
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void upload(file);
        }} />
      <button type="button" onClick={() => input.current?.click()} disabled={!writable || busy}
        className="flex min-h-20 items-center gap-3 rounded-xl border border-dashed border-slate-300 p-3 text-left text-sm font-medium text-brand focus-visible:outline-2 focus-visible:outline-brand disabled:opacity-65">
        {hasLogo || version > 0 ? (
          // eslint-disable-next-line @next/next/no-img-element -- The logo is already compressed.
          <img src={`${institutionLogoUrl(slug)}?v=${version}`} alt="" data-testid="institution-logo-preview"
            width={56} height={56} className="size-14 rounded-lg object-contain" />
        ) : <ImagePlus aria-hidden="true" className="size-9" />}
        <span>{t(busy ? 'logoUploading' : hasLogo || version > 0 ? 'replaceLogo' : 'uploadLogo')}</span>
      </button>
      {result && <p className="text-sm" role={result === 'logoFailed' ? 'alert' : 'status'}>{t(result)}</p>}
    </div>
  );
}
