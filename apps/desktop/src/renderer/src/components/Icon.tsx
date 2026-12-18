import type { SVGProps } from 'react';

/**
 * Jeu d'icônes de l'application : tracés maison sur une grille de 24, trait de 1,75.
 * Toujours décoratives (aria-hidden) : le nom accessible vient du texte ou du libellé du bouton.
 */
const paths = {
  chat: (
    <>
      <path d="M4 6.5A2.5 2.5 0 0 1 6.5 4h11A2.5 2.5 0 0 1 20 6.5v7a2.5 2.5 0 0 1-2.5 2.5H10l-4.5 3.5V16H6.5A2.5 2.5 0 0 1 4 13.5z" />
      <path d="M8.5 9h7M8.5 12h4" />
    </>
  ),
  phone: (
    <path d="M6.6 3.8h2.6l1.4 4-1.9 1.3a10.5 10.5 0 0 0 6.2 6.2l1.3-1.9 4 1.4v2.6a2 2 0 0 1-2.2 2A16.6 16.6 0 0 1 4.6 6a2 2 0 0 1 2-2.2z" />
  ),
  folder: (
    <>
      <path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h3.6l2 2.2h7.4a2 2 0 0 1 2 2v7.8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z" />
      <path d="M3.5 10.5h17" />
    </>
  ),
  devices: (
    <>
      <rect x="2.75" y="5" width="13.5" height="9.5" rx="1.5" />
      <path d="M6 18.5h7M9.5 14.5v4" />
      <rect x="17.75" y="8.5" width="4" height="10" rx="1.2" />
    </>
  ),
  remote: (
    <>
      <rect x="3" y="4" width="18" height="12" rx="1.8" />
      <path d="M8.5 20h7M12 16v4" />
      <path d="m10.5 7.5 5 2.2-2.2.8-.8 2.2z" />
    </>
  ),
  user: (
    <>
      <circle cx="12" cy="8.5" r="3.75" />
      <path d="M4.75 19.5a7.25 7.25 0 0 1 14.5 0" />
    </>
  ),
  settings: (
    <>
      <path d="M4 7h9M17 7h3M4 17h3M11 17h9" />
      <circle cx="15" cy="7" r="2" />
      <circle cx="9" cy="17" r="2" />
      <path d="M4 12h12M19.5 12h.5" />
      <circle cx="17.75" cy="12" r="1.75" />
    </>
  ),
  logout: (
    <>
      <path d="M14 4.5H7A2.5 2.5 0 0 0 4.5 7v10A2.5 2.5 0 0 0 7 19.5h7" />
      <path d="M10.5 12h9M16.5 8.5 20 12l-3.5 3.5" />
    </>
  ),
  mail: (
    <>
      <rect x="3.25" y="5.25" width="17.5" height="13.5" rx="2" />
      <path d="m4 7 8 6 8-6" />
    </>
  ),
  check: <path d="m5 12.5 4.5 4.5L19 7.5" />,
  checkCircle: (
    <>
      <circle cx="12" cy="12" r="8.75" />
      <path d="m8.25 12.25 2.6 2.6 5-5.2" />
    </>
  ),
  plus: <path d="M12 5v14M5 12h14" />,
  close: <path d="M6 6l12 12M18 6 6 18" />,
  search: (
    <>
      <circle cx="10.75" cy="10.75" r="6" />
      <path d="m15.5 15.5 4 4" />
    </>
  ),
  send: <path d="M4 12 20 4.5 15.5 20l-3.2-6.3zM12.3 13.7 20 4.5" />,
  paperclip: (
    <path d="m19 11.5-6.9 6.9a4.25 4.25 0 0 1-6-6l7.3-7.3a2.8 2.8 0 0 1 4 4l-7.2 7.2a1.4 1.4 0 0 1-2-2l6.6-6.6" />
  ),
  download: <path d="M12 4v11M7.5 10.5 12 15l4.5-4.5M5 19.5h14" />,
  upload: <path d="M12 15V4M7.5 8.5 12 4l4.5 4.5M5 19.5h14" />,
  share: (
    <>
      <circle cx="17.5" cy="6" r="2.5" />
      <circle cx="6.5" cy="12" r="2.5" />
      <circle cx="17.5" cy="18" r="2.5" />
      <path d="m8.7 10.8 6.6-3.6M8.7 13.2l6.6 3.6" />
    </>
  ),
  trash: <path d="M4.5 7h15M9.5 7V4.75h5V7M6.5 7l.9 12.25h9.2L17.5 7M10.25 10.5v5.5M13.75 10.5v5.5" />,
  edit: (
    <path d="M14.5 5.5 18.5 9.5M5 19l1-4.5L15.8 4.7a1.4 1.4 0 0 1 2 0l1.5 1.5a1.4 1.4 0 0 1 0 2L9.5 18z" />
  ),
  mic: (
    <>
      <rect x="9" y="3.5" width="6" height="11" rx="3" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v2.5" />
    </>
  ),
  micOff: (
    <>
      <path d="M15 10V6.5a3 3 0 0 0-5.6-1.5M9 9v2.5a3 3 0 0 0 4.6 2.5" />
      <path d="M5.5 11.5a6.5 6.5 0 0 0 10.7 5M18.5 11.5a6.4 6.4 0 0 1-.6 2.7M12 18v2.5M4 4l16 16" />
    </>
  ),
  video: (
    <>
      <rect x="3" y="6.5" width="12.5" height="11" rx="2" />
      <path d="m15.5 10.5 5.5-3v9l-5.5-3" />
    </>
  ),
  videoOff: (
    <path d="M8 6.5h5.5a2 2 0 0 1 2 2v3M15.5 15.5a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-7a2 2 0 0 1 1.5-1.9M15.5 10.5l5.5-3v9l-2.5-1.4M3 3l18 18" />
  ),
  screen: (
    <>
      <rect x="3" y="4" width="18" height="12.5" rx="1.8" />
      <path d="M8.5 20h7M12 16.5V20M12 13V7.5M9.5 10 12 7.5l2.5 2.5" />
    </>
  ),
  hangup: <path d="M3.2 13.6a13 13 0 0 1 17.6 0l-.9 2.6-3.6-.8-.4-2.4a9.6 9.6 0 0 0-6.8 0l-.4 2.4-3.6.8z" />,
  shield: (
    <>
      <path d="M12 3.5 19 6v5.5c0 4.2-2.9 7.6-7 9-4.1-1.4-7-4.8-7-9V6z" />
      <path d="m9 12 2.2 2.2L15.5 10" />
    </>
  ),
  refresh: <path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4h-4" />,
  link: (
    <path d="M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1.2 1.2M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1.2-1.2" />
  ),
  file: (
    <>
      <path d="M6.5 3.5h7l4 4v11.5a1.5 1.5 0 0 1-1.5 1.5H6.5A1.5 1.5 0 0 1 5 19V5a1.5 1.5 0 0 1 1.5-1.5z" />
      <path d="M13.5 3.5v4h4" />
    </>
  ),
  users: (
    <>
      <circle cx="9" cy="8.5" r="3.25" />
      <path d="M3 19a6 6 0 0 1 12 0M15.5 5.6a3.25 3.25 0 0 1 0 5.8M17.5 13.6A6 6 0 0 1 21 19" />
    </>
  ),
  history: (
    <>
      <path d="M4.5 12a7.5 7.5 0 1 0 2.2-5.3L4.5 9" />
      <path d="M4.5 4.5V9H9M12 8v4.25l3 1.75" />
    </>
  ),
  stop: <rect x="6.5" y="6.5" width="11" height="11" rx="1.5" />,
  pause: <path d="M8.5 5.5v13M15.5 5.5v13" />,
  play: <path d="M8 5.5v13l10.5-6.5z" />,
  record: (
    <>
      <circle cx="12" cy="12" r="8" />
      <circle cx="12" cy="12" r="3.5" fill="currentColor" />
    </>
  ),
  bell: <path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 2H4.5zM10 20.5a2.2 2.2 0 0 0 4 0" />,
  bellOff: (
    <>
      <path d="M8.2 6.4A6 6 0 0 1 18 11v4.2M16.5 18.5h-12l1.5-2V11c0-.9.2-1.7.5-2.5M10 20.5a2.2 2.2 0 0 0 4 0" />
      <path d="M4 4l16 16" />
    </>
  ),
  home: <path d="M4 10.5 12 4l8 6.5V20h-5.5v-6h-5v6H4z" />,
  reply: <path d="M10 6.5 4.5 12l5.5 5.5M5 12h9.5a5 5 0 0 1 5 5v1.5" />,
  smile: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M8.8 14.2a4 4 0 0 0 6.4 0M9.3 10h.01M14.7 10h.01" />
    </>
  ),
  pin: <path d="M9 4h6l-1 5 3.5 3.5h-11L10 9zM12 12.5V20" />,
  copy: (
    <>
      <rect x="8.5" y="8.5" width="11" height="11" rx="2" />
      <path d="M15.5 8.5V6a1.5 1.5 0 0 0-1.5-1.5H6A1.5 1.5 0 0 0 4.5 6v8A1.5 1.5 0 0 0 6 15.5h2.5" />
    </>
  ),
  forward: <path d="M14 6.5 19.5 12 14 17.5M19 12H9.5a5 5 0 0 0-5 5v1.5" />,
  phoneIn: (
    <path d="M20 14.6v3.1a1.8 1.8 0 0 1-2 1.8A15.4 15.4 0 0 1 4.5 6a1.8 1.8 0 0 1 1.8-2h3.1l1.4 3.6-2 1.4a11 11 0 0 0 4.2 4.2l1.4-2zM20 4l-5.5 5.5M14.5 5v4.5H19" />
  ),
  phoneOut: (
    <path d="M20 14.6v3.1a1.8 1.8 0 0 1-2 1.8A15.4 15.4 0 0 1 4.5 6a1.8 1.8 0 0 1 1.8-2h3.1l1.4 3.6-2 1.4a11 11 0 0 0 4.2 4.2l1.4-2zM14.5 9.5 20 4M15.5 4H20v4.5" />
  ),
  phoneMissed: (
    <path d="M20 14.6v3.1a1.8 1.8 0 0 1-2 1.8A15.4 15.4 0 0 1 4.5 6a1.8 1.8 0 0 1 1.8-2h3.1l1.4 3.6-2 1.4a11 11 0 0 0 4.2 4.2l1.4-2zM14.5 4.5l5 5M19.5 4.5l-5 5" />
  ),
  volume: <path d="M4.5 9.5h3l4.5-4v13l-4.5-4h-3zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11" />,
  moon: <path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z" />,
  power: <path d="M12 4v7M7.2 7a7 7 0 1 0 9.6 0" />,
  list: (
    <>
      <path d="M9 6.5h11M9 12h11M9 17.5h11" />
      <circle cx="4.75" cy="6.5" r="0.9" />
      <circle cx="4.75" cy="12" r="0.9" />
      <circle cx="4.75" cy="17.5" r="0.9" />
    </>
  ),
  grid: (
    <>
      <rect x="4.5" y="4.5" width="6" height="6" rx="1.5" />
      <rect x="13.5" y="4.5" width="6" height="6" rx="1.5" />
      <rect x="4.5" y="13.5" width="6" height="6" rx="1.5" />
      <rect x="13.5" y="13.5" width="6" height="6" rx="1.5" />
    </>
  ),
  more: <path d="M6 12h.01M12 12h.01M18 12h.01" />,
  info: (
    <>
      <circle cx="12" cy="12" r="8" />
      <path d="M12 11v5M12 8h.01" />
    </>
  ),
  eye: (
    <>
      <path d="M2.5 12s3.5-6.5 9.5-6.5S21.5 12 21.5 12s-3.5 6.5-9.5 6.5S2.5 12 2.5 12Z" />
      <circle cx="12" cy="12" r="3" />
    </>
  ),
  eyeOff: (
    <>
      <path d="M10.6 5.6A9.7 9.7 0 0 1 12 5.5c6 0 9.5 6.5 9.5 6.5a17 17 0 0 1-2.6 3.4M6.4 6.9C3.9 8.6 2.5 12 2.5 12s3.5 6.5 9.5 6.5c1.9 0 3.5-.6 4.9-1.5" />
      <path d="M9.9 9.9a3 3 0 0 0 4.2 4.2" />
      <path d="M3.5 3.5l17 17" />
    </>
  ),
} as const;

export type IconName = keyof typeof paths;

interface IconProps extends Omit<SVGProps<SVGSVGElement>, 'name'> {
  name: IconName;
  size?: number;
}

export function Icon({ name, size = 20, className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={className ? `icon ${className}` : 'icon'}
      {...rest}
    >
      {paths[name]}
    </svg>
  );
}
