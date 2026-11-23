import { notFound } from 'next/navigation';

// Any path under a locale that no route claims renders the localized not-found page (with a real 404 status).
export default function CatchAll() {
  notFound();
}
