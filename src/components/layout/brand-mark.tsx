export function BrandMark({ className, testId, src = '/icons/arqamiq-mark.svg' }: { className?: string; testId?: string; src?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- The app mark is already a vector asset.
  return <img alt="" aria-hidden="true" src={src} width={32} height={32} className={className} data-testid={testId} />;
}
