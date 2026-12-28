export function Brand({
  width = 32,
  height = 24,
  grayscale = false,
  surface = "var(--sidebar)",
  className,
}: {
  width?: number
  height?: number
  grayscale?: boolean
  surface?: string
  className?: string
}) {
  const c1 = grayscale ? "var(--logo-gray-1)" : "#587fdd"
  const c2 = grayscale ? "var(--logo-gray-2)" : "#8663d3"
  const c3 = grayscale ? "var(--logo-gray-3)" : "#7052ca"
  return (
    <svg aria-hidden="true" className={className} width={width} height={height} viewBox="0 0 48 36" fill="none">
      <circle cx="14" cy="18" r="11" stroke={c1} strokeWidth="4" />
      <circle cx="34" cy="18" r="11" stroke={c2} strokeWidth="4" />
      <circle cx="14" cy="7" r="3.6" fill={c1} stroke={surface} strokeWidth="1.6" />
      <circle cx="34" cy="29" r="3.6" fill={c2} stroke={surface} strokeWidth="1.6" />
      <rect x="19.5" y="13.5" width="9" height="9" rx="2" transform="rotate(45 24 18)" fill={c3} stroke={surface} strokeWidth="1.5" />
    </svg>
  )
}
