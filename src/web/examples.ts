/**
 * Curated example cases (real data, not synthetic).
 *
 * Taken from DEMO-CANDIDATES.md. Each example is replayed against the
 * data source on request (/api/examples), so the numbers in a description are
 * observations from 7 Dec 2026 and may differ when replayed later.
 */
export interface ExampleCase {
  key: string;
  name: string;
  description: string;
  mint: string;
  /** Window start in ISO UTC. */
  start: string;
  /** Example threshold that makes sense for real data. */
  thresholdUsd: string;
  /** Network + mint-program label shown to the user. */
  note: string;
}

export const EXAMPLES: ExampleCase[] = [
  {
    key: "single_spike",
    name: "Isolated pool spike",
    description:
      "Pumpswap candle crossed $0.0008 while the newer pump-fun pool returned no candles inside the hour, so the sample is thin.",
    mint: "6sqbUWRHPWTDcNoyd21iL3YQLUt8o2dNprhRx1Sdpump",
    start: "2026-12-07T08:00:00Z",
    thresholdUsd: "0.0008",
    note: "Token-2022 memecoin · observed 7 Dec 2026",
  },
  {
    key: "sol_reference",
    name: "Threshold not observed",
    description:
      "Three top SOL pools stayed around $55 during the hour; a claimed $56 high was not recorded in the sample.",
    mint: "So11111111111111111111111111111111111111112",
    start: "2026-12-05T13:00:00Z",
    thresholdUsd: "56",
    note: "Wrapped SOL · observed 7 Dec 2026",
  },
  {
    key: "pumpfrog",
    name: "Pumpswap volatility",
    description:
      "Pumpswap five-minute candles swung about 29% inside this hour for the PumpFrog mint; useful to compare pool coverage.",
    mint: "ATSgEAfycVBsUFTZ4ncryqnpphh6WckJnywc8fEKpump",
    start: "2026-12-07T09:00:00Z",
    thresholdUsd: "0.0022",
    note: "Token-2022 memecoin · observed 7 Dec 2026",
  },
];

export function findExample(key: string): ExampleCase | undefined {
  return EXAMPLES.find((e) => e.key === key);
}

export interface ExampleState {
  key: string;
  name: string;
  description: string;
  mint: string;
  start: string;
  thresholdUsd: string;
  note: string;
  /** Latest analysis result, or null on failure. */
  result: unknown | null;
  error: { status: number; code: string; message: string } | null;
}
