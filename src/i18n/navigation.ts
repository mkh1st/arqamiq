import { createNavigation } from 'next-intl/navigation';
import { routing } from './routing';

// Locale-aware Link / redirect / useRouter / usePathname. Use these instead of next/link.
export const { Link, redirect, usePathname, useRouter, getPathname } = createNavigation(routing);
