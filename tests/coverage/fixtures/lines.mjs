// Coverage-gate fixture: half of this module's lines never run.
export function used() {
  return 1;
}

export function unused(a) {
  const b = a + 1;
  const c = b * 2;
  const d = c - 3;
  const e = d / 4;
  const f = e + 5;
  const g = f * 6;
  const h = g - 7;
  return h;
}
