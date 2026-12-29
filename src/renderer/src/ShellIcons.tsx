const icons = {
  monitor: 'M3 4h18v13H3z M12 17v4 M8 21h8',
  workspace: 'M3 4h7v7H3z M14 4h7v7h-7z M3 15h7v5H3z M14 15h7v5h-7z',
  live: 'M5 4h14a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM10 8l6 4-6 4z',
  tasks: 'M9 6h12M9 12h12M9 18h12M2 5l1.5 1.5L6 4M2 11l1.5 1.5L6 10M3 18h2',
  activity: 'M2 12h4l3-8 5 16 3-8h5',
  connect: 'm8 12-2 2a3.5 3.5 0 1 0 5 5l3-3 M16 12l2-2a3.5 3.5 0 1 0-5-5l-3 3 M8.5 15.5l7-7',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0ZM15 15l6 6',
  sun: 'M16 12a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM12 2v2 M12 20v2 M2 12h2 M20 12h2 M5 5l1.5 1.5 M17.5 17.5 19 19 M5 19l1.5-1.5 M17.5 6.5 19 5',
  moon: 'M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z',
  shield: 'M12 2 4 5v6c0 5 4.5 9 8 11 3.5-2 8-6 8-11V5Z M8.5 12l2 2 5-5',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  close: 'M6 6l12 12M6 18 18 6',
  copy: 'M8 8h12v13H8z M4 16V4h11',
  check: 'm4 13 5 5 11-12',
  globe: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM2 12h20M12 2q-9 10 0 20 9-10 0-20Z',
  terminal: 'M4 6l6 6-6 6M13 18h7',
  window: 'M3 4h18v16H3ZM3 9h18',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0ZM9 9a3 3 0 1 1 5 2.5q-2 1-2 3M12 17v.2'
}

export function Icon({
  name,
  size = 17
}: {
  name: keyof typeof icons
  size?: number
}): React.JSX.Element {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d={icons[name]} />
    </svg>
  )
}

export function Mark(): React.JSX.Element {
  return (
    <svg viewBox="0 0 38 38" width="34" height="34" fill="none" aria-hidden="true">
      <path fill="currentColor" d="M2 5a3 3 0 0 1 3-3h21a3 3 0 0 1 3 3v5H5a3 3 0 0 1-3-3Z" />
      <path
        fill="currentColor"
        opacity=".72"
        d="M6 17a3 3 0 0 1 3-3h21a3 3 0 0 1 3 3v5H9a3 3 0 0 1-3-3Z"
      />
      <path
        fill="currentColor"
        opacity=".48"
        d="M10 29a3 3 0 0 1 3-3h21a3 3 0 0 1 3 3v5H13a3 3 0 0 1-3-3Z"
      />
    </svg>
  )
}
