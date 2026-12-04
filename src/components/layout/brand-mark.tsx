export function BrandMark({ className, testId }: { className?: string; testId?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- The app mark is already a vector asset.
  return <img alt="" aria-hidden="true" src="/icons/arqamiq-mark.svg" width={32} height={32} className={className} data-testid={testId} />;
}
