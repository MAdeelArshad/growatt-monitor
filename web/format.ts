export const powerFreshMs = 10_000;
export const energyFreshMs = 75_000;
export const faultFreshMs = 32_000;

export const clock = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit'});
export const preciseClock = new Intl.DateTimeFormat(undefined, {hour: 'numeric', minute: '2-digit', second: '2-digit'});
export const longDate = new Intl.DateTimeFormat(undefined, {weekday: 'long', month: 'long', day: 'numeric', year: 'numeric'});
export const shortDate = new Intl.DateTimeFormat(undefined, {month: 'short', day: 'numeric', year: 'numeric'});

export function within(timestamp: string | null | undefined, now: number, lifetime: number) {
  if (!timestamp) return false;
  const age = now - Date.parse(timestamp);
  return age >= -3000 && age <= lifetime;
}

export function observed(timestamp: string, now: number, seconds = false) {
  const time = new Date(timestamp);
  const local = (seconds ? preciseClock : clock).format(time);
  return time.toDateString() === new Date(now).toDateString() ? local : shortDate.format(time) + ', ' + local;
}

export function operatingState(code: number) {
  switch (code) {
    case 0: return 'Waiting';
    case 1: return 'Operating normally';
    case 3: return 'Fault reported';
    default: return 'Operating state ' + code;
  }
}
