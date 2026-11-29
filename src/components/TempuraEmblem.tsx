export function TempuraEmblem({ size = 48 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect x="4" y="4" width="56" height="56" rx="14" fill="#10172A" stroke="#2B3B5C" strokeWidth="2" />
      <path d="M16 44V24" stroke="#51DED1" strokeWidth="3.5" strokeLinecap="round" />
      <path d="M26.5 48V18" stroke="#69B2FF" strokeWidth="3.5" strokeLinecap="round" />
      <path d="M37.5 44V14" stroke="#A88DFF" strokeWidth="3.5" strokeLinecap="round" />
      <path d="M48 40V26" stroke="#FFCD6F" strokeWidth="3.5" strokeLinecap="round" />
      <circle cx="16" cy="24" r="3.5" fill="#0B0F1A" stroke="#51DED1" strokeWidth="2.5" />
      <circle cx="37.5" cy="14" r="3.5" fill="#0B0F1A" stroke="#A88DFF" strokeWidth="2.5" />
      <path d="M12 44H52" stroke="#EBF1FD" strokeOpacity="0.4" strokeWidth="1.5" strokeLinecap="round" />
    </svg>
  );
}
