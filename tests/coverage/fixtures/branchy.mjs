// Coverage-gate fixture: every line runs, but one side of the conditional never does.
export const pick = (x) => (x ? 'yes' : 'no');
