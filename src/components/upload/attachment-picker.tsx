'use client';

import { useTranslations } from 'next-intl';
import {
  LocalizedAttachmentPicker,
  type UploadPickerLabels,
  type UploadedAttachment,
} from './attachment-picker-core';
import { UPLOAD_ERROR_CODES, type UploadErrorCode } from './upload-client';

export type { UploadedAttachment };

interface AttachmentPickerProps {
  slug: string;
  entryKey?: string;
  expenseEntryKey?: string;
  disabled?: boolean;
  maxFiles?: number;
  onUploadingChange?: (uploading: boolean) => void;
  onUploaded?: (items: UploadedAttachment[]) => Promise<void> | void;
  onRemoved?: (r2Key: string) => void;
}

export function AttachmentPicker({ maxFiles = 5, ...rest }: AttachmentPickerProps) {
  const t = useTranslations('uploads');
  const errors = Object.fromEntries(UPLOAD_ERROR_CODES.map((code) => [code, t(`errors.${code}`)])) as Record<
    UploadErrorCode,
    string
  >;
  const labels: UploadPickerLabels = {
    pickLabel: t('pickLabel'),
    takePhoto: t('takePhoto'),
    cameraHint: t('cameraHint'),
    compressing: t('compressing'),
    uploading: t('uploading'),
    remove: t('remove'),
    tooManyFiles: t('errors.TOO_MANY_FILES', { max: maxFiles }),
    errors,
  };
  return <LocalizedAttachmentPicker {...rest} maxFiles={maxFiles} labels={labels} />;
}
