// Coverage-gate fixture: imported twice (plain and ?second) by dup.fixture.mjs; only partA is ever called.
export function partA() {
  return 1;
}
export function partB() {
  const a = 1;
  const b = 2;
  const c = 3;
  return a + b + c;
}
