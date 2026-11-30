type Glyph = 'places' | 'pulse' | 'coffee' | 'paper' | 'camera' | 'career' | 'calendar' | 'home' | 'clock' | 'ticket' | 'target' | 'note' | 'market' | 'close'
  | 'exchange' | 'candles' | 'wallet' | 'transfer' | 'strategy' | 'check';

export function CityGlyph({ name }: { name: Glyph }) {
  const shapes = {
    places: <><path d="M3 7l6-3 6 3 6-3v13l-6 3-6-3-6 3V7Z" /><path d="M9 4v13m6-10v13" /></>,
    pulse: <><path d="M4 4h16a1 1 0 0 1 1 1v11a1 1 0 0 1-1 1H9l-5 4v-4a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1Z" /><path d="m7 11 2-1 2 2 2-4 2 3h2" /></>,
    coffee: <><path d="M4 9h12v4a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4V9Zm12 1h2a2 2 0 0 1 0 4h-2M3 20h17M8 3v3m4-3v3" /></>,
    paper: <><path d="M5 3h14v18H6a2 2 0 0 1-2-2V5a2 2 0 0 1 1-2Zm3 5h7m-7 4h7m-7 4h4" /></>,
    camera: <><rect x="3" y="6" width="18" height="13" rx="2" /><circle cx="12" cy="12.5" r="3" /><path d="M8 6l1.5-2h5L16 6" /></>,
    career: <><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M8 7V5a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2M3 12l9 3 9-3m-9 2v2" /></>,
    calendar: <><rect x="4" y="6" width="16" height="15" rx="2" /><path d="M8 3v5m8-5v5M4 11h16m-12 4h2m4 0h2m-8 3h2" /></>,
    home: <><path d="m3 11 9-7 9 7m-16-1v10h14V10m-10 10v-6h6v6" /></>,
    clock: <><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></>,
    ticket: <><path d="M3 7h18v3a2 2 0 0 0 0 4v3H3v-3a2 2 0 0 0 0-4V7Z" /><path d="M15 9v1m0 2v1m0 2v.5" /></>,
    target: <><circle cx="12" cy="12" r="4" /><path d="M12 2v4m0 12v4M2 12h4m12 0h4" /></>,
    note: <><path d="M5 5h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9l-5 3v-3a2 2 0 0 1-1-2V7a2 2 0 0 1 2-2Z" /><path d="M7 10h10m-10 4h6" /></>,
    market: <><path d="M5 8h14l1 12H4L5 8Zm4 2V6a3 3 0 0 1 6 0v4" /><path d="M9 15h6" /></>,
    exchange: <><path d="m3 8 9-5 9 5v2H3V8Zm0 12h18M5 17h14M7 10v7m5-7v7m5-7v7" /></>,
    candles: <><path d="M4 17h4V7H4v10Zm6-3h4V5h-4v9Zm6 5h4v-8h-4v8ZM6 4v3m0 10v3m6-17v2m0 9v3m6-8v2m0 8v2" /></>,
    wallet: <><path d="M20 8V7a2 2 0 0 0-2-2H6a3 3 0 0 0 0 6h13a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2H6a3 3 0 0 1-3-3V8m18 5h-5a1.5 1.5 0 0 0 0 3h5" /></>,
    transfer: <path d="M4 8h15l-4-4m5 12H5l4 4" />,
    strategy: <><path d="M12 3 5 6v5c0 4 3 7 7 10 4-3 7-6 7-10V6l-7-3Z" /><path d="m9 12 2 2 4-4" /></>,
    check: <path d="m5 12 4 4 10-9" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
  };
  return <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65"
    strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{shapes[name]}</svg>;
}
