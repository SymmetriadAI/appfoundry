const icons = {
  'add': <><path d="M12 5v14M5 12h14"/></>,
  'arrow': <><path d="M4 12h15m-6-6 6 6-6 6"/></>,
  'back': <><path d="M20 12H5m6 6-6-6 6-6"/></>,
  'chevron': <><path d="m9 6 6 6-6 6"/></>,
  'down': <><path d="m6 9 6 6 6-6"/></>,
  'search': <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m16 16 4 4"/></>,
  'inbox': <><path d="M4 4h16l2 10v5a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1v-5L4 4Z"/><path d="M2 14h6l2 2h4l2-2h6"/></>,
  'clock': <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  'history': <><path d="M3 11a9 9 0 1 1 3 7m-3-7V5m0 6h6m3-4v5l3 2"/></>,
  'pause': <><path d="M9 7v10m6-10v10"/><circle cx="12" cy="12" r="9"/></>,
  'info': <><circle cx="12" cy="12" r="9"/><path d="M12 11v5m0-8h.01"/></>,
  'alert': <><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5m0 3.5h.01"/></>,
  'check': <><path d="m5 12 4 4L19 6"/></>,
  'check-circle': <><circle cx="12" cy="12" r="9"/><path d="m8 12 2.5 2.5L16 9"/></>,
  'active': <><path d="M12 3a9 9 0 1 1-9 9"/><path d="m8.5 12 2.5 2.5 4.5-4.5"/></>,
  'pending': <><circle cx="12" cy="12" r="4.5"/></>,
  'skipped': <><path d="M6 12h12"/></>,
  'cancel': <><circle cx="12" cy="12" r="9"/><path d="m9 9 6 6m0-6-6 6"/></>,
  'retry': <><path d="M20 11a8 8 0 1 0-2 6m2-11v5h-5"/></>,
  'pulse': <><path d="M2 12h5l3-6 4 12 3-6h5"/></>,
  'offline': <><path d="m4 4 16 16M2 12h5l1.5-3M13 15l1 3 3-6h5"/></>,
  'lock': <><rect x="5" y="10" width="14" height="11" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3m-4 5v2"/></>,
  'folder': <><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1Z"/></>,
  'desktop': <><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8m-4-4v4"/></>,
  'phone': <><rect x="7" y="3" width="10" height="18" rx="2"/><path d="M11 17h2"/></>,
  'sliders': <><path d="M4 7h16M4 12h16M4 17h16M9 5v4m6 1v4m-4 1v4"/></>,
  'file': <><path d="M6 3h8l4 4v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1ZM14 3v5h4M9 13h6m-6 4h6"/></>,
  'branch': <><circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="5" r="2"/><path d="M6 7v10m12-10v2a4 4 0 0 1-4 4H6"/></>,
  'copy': <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 4H6a2 2 0 0 0-2 2v10"/></>,
  'link': <><path d="M10 13.5a4 4 0 0 0 5.7 0l3.2-3.2a4 4 0 0 0-5.7-5.7l-1.5 1.5m2.3 4.4a4 4 0 0 0-5.7 0l-3.2 3.2a4 4 0 0 0 5.7 5.7l1.5-1.5"/></>,
  'download': <><path d="M12 3v12m-4-4 4 4 4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></>,
};

export type IconName = keyof typeof icons;

export function Icon({ name, className = "" }: { name: IconName; className?: string }) {
  return <svg className={`icon ${className}`} viewBox="0 0 24 24" aria-hidden="true">{icons[name]}</svg>;
}
