export interface InviteTemplateValues {
  name: string;
  login: string;
  credential: string;
  apk: string;
  loginUrl?: string;
}

/**
 * Resolves the localized sign-in URL used as the invitation link so link previews show ArqamiQ branding.
 */
export function resolveLoginUrl(locale: 'bn' | 'en', origin: string): string {
  return new URL(`/${locale}/login`, origin).href;
}

/**
 * Resolves the APK download URL from a Super Admin override, accepting only HTTPS URLs
 * and falling back to the app's bundled APK path on the given origin.
 */
export function resolveApkDownloadUrl(customUrl: string | null | undefined, origin: string): string {
  const trimmed = customUrl?.trim() ?? '';
  if (trimmed) {
    try {
      const parsed = new URL(trimmed);
      if (parsed.protocol === 'https:') {
        return trimmed;
      }
    } catch {
      // Invalid URL falls back to bundled APK path
    }
  }
  return new URL('/downloads/ArqamiQ.apk', origin).href;
}

/**
 * Formats a staff invitation message from a Super Admin custom template using single-pass
 * placeholder substitution, falling back to `fallback` when the template is blank.
 */
export function formatInviteMessage(opts: {
  template: string | null | undefined;
  fallback: string;
  values: InviteTemplateValues;
}): string {
  const trimmed = opts.template?.trim() ?? '';
  if (!trimmed) {
    return opts.fallback;
  }
  return trimmed.replace(
    /\{(name|login|credential|apk|loginUrl)\}/g,
    (_, key: keyof InviteTemplateValues) => opts.values[key] ?? '',
  );
}
