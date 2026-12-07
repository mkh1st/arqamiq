'use client';

import { useRouter } from 'next/navigation';
import type { ComponentProps } from 'react';
import { useNavLoading } from './nav-progress';

export function WorkspaceLink({ href, target, ...props }: ComponentProps<'a'> & { href: string }) {
  const router = useRouter();
  const { startNavigation } = useNavLoading();
  return (
    <a {...props} href={href} target={target} onClick={(event) => {
      props.onClick?.(event);
      if (event.defaultPrevented || event.button !== 0 || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
          (target && target !== '_self') || props.download != null || !href.startsWith('/') || href.startsWith('//')) return;
      event.preventDefault();
      startNavigation(href);
      router.push(href);
    }} />
  );
}
