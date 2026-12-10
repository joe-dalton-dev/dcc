// Coverage-gate fixture: every line and branch is run by full.fixture.mjs.
export function sign(n) {
  if (n < 0) {
    return -1;
  }
  return 1;
}
