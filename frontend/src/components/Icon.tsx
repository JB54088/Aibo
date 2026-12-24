const paths = {
  undo: 'M8 5L3 10l5 5M3 10h11a6 6 0 0 1 6 6v2',
  redo: 'M16 5l5 5-5 5M21 10H10a6 6 0 0 0-6 6v2',
  point: 'M4 20l5.5-5.5M14.5 9.5L20 4M15.2 12a3.2 3.2 0 1 1-6.4 0 3.2 3.2 0 0 1 6.4 0',
  curve: 'M3 18C5 -6 15 30 21 5',
  margin: 'M5 6C8 3 16 3 19 6l1 11q-8 5-16 0zM2 12q10 5 20 0M3 10v4m18-4v4',
  tooth:
    'M12 5C7 2 3 3 3 8c0 3 2 5 2.3 8C6 23 9 23 10 17q2-8 4 0c1 6 4 6 4.7-1C19 13 21 11 21 8c0-5-4-6-9-3ZM9 7l3 1',
  eye: 'M2 12Q12-3 22 12Q12 27 2 12ZM15 12a3 3 0 1 1-6 0 3 3 0 1 1 6 0',
  hide: 'M3 3l18 18M9 5q8-2 13 7l-3 4M5 7l-3 5q5 8 14 6M10 10a3 3 0 0 0 4 4',
  add: 'M12 5v14M5 12h14',
  close: 'M6 6l12 12M6 18L18 6',
  next: 'M9 5l7 7-7 7',
  back: 'M15 5l-7 7 7 7',
  arrow: 'M4 12h16m-6-6 6 6-6 6',
  upload: 'M4 15v5h16v-5M12 16V3m-5 5 5-5 5 5',
  download: 'M4 15v5h16v-5M12 3v12m-5-5 5 5 5-5',
  reset: 'M4 10a8 8 0 1 1 1 7M4 4v6h6',
  layers: 'M2 8l10-5 10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5',
  full: 'M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5',
  sliders: 'M3 6h4m4 0h10M3 12h11m4 0h3M3 18h4m4 0h10M7 4v4h4V4zM14 10v4h4v-4zM7 16v4h4v-4z',
  edit: 'M4 20l4-1L21 6l-3-3L5 16zM14 7l3 3M4 4h7M4 8h3M13 20h7',
  check: 'M4 12l5 5 11-11',
  target: 'M20 12a8 8 0 1 1-16 0 8 8 0 1 1 16 0M2 12h5m10 0h5M12 2v5m0 10v5',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h5',
  inspect: 'M16 10a6 6 0 1 1-12 0 6 6 0 1 1 12 0M15 15l6 6M7 10h6m-3-3v6',
  cube: 'M3 7l9-5 9 5v10l-9 5-9-5zM3 7l9 5 9-5M12 12v10',
  arch: 'M3 17C3-2 21-2 21 17c0 5-5 4-5 0C16 5 8 5 8 17c0 4-5 5-5 0Z',
  axis: 'M12 21V3m-4 4 4-4 4 4M3 14l9 5 9-5M3 10l4-2m10 0 4 2',
  cut: 'M5 5h14v14H5zM2 12h20M8 16l3-3m2 3 3-3',
};
export type IconName = keyof typeof paths;
export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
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
      <path d={paths[name]} />
    </svg>
  );
}
