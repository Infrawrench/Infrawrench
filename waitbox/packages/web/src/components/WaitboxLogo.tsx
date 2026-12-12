export function WaitboxLogo({ size = 24 }: { readonly size?: number }) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 512 512"
      width={size}
      height={size}
      className="shrink-0"
      aria-hidden="true"
    >
      <defs>
        <linearGradient
          id="wb-logo-grad"
          x1="0"
          y1="512"
          x2="512"
          y2="0"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0" stopColor="#047857" />
          <stop offset="0.5" stopColor="#0d9488" />
          <stop offset="1" stopColor="#34d399" />
        </linearGradient>
      </defs>
      <rect width="512" height="512" rx="114" fill="url(#wb-logo-grad)" />
      <g fill="#fff">
        <path
          d="M 116 184 A 68 68 0 0 1 184 116 H 328 A 68 68 0 0 1 396 184 V 328 A 68 68 0 0 1 328 396 H 184 A 68 68 0 0 1 116 328 Z M 176 196 V 316 A 20 20 0 0 0 196 336 H 316 A 20 20 0 0 0 336 316 V 196 A 20 20 0 0 0 316 176 H 196 A 20 20 0 0 0 176 196 Z"
          fillRule="evenodd"
        />
        <rect x="220" y="220" width="72" height="72" rx="16" transform="rotate(45 256 256)" />
      </g>
    </svg>
  );
}
