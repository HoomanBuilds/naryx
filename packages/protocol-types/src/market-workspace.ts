export interface WorkspaceOutcomeMarket {
  readonly id: string;
  readonly title: string;
  readonly provider: string;
  readonly status: string;
  readonly result: string | null;
  readonly closeAtMs: number | null;
  readonly resolvedAtMs: number | null;
  readonly rules: string | null;
  readonly buyYesMicros: number | null;
  readonly sellYesMicros: number | null;
  readonly buyNoMicros: number | null;
  readonly sellNoMicros: number | null;
}

export interface WorkspaceEvent {
  readonly id: string;
  readonly title: string;
  readonly category: string;
  readonly source: string;
  readonly sourceUrl: string;
  readonly releaseAtMs: number | null;
  readonly closeAtMs: number | null;
  readonly tags: readonly string[];
  readonly markets: readonly WorkspaceOutcomeMarket[];
}

export interface WorkspaceFeed<T> {
  readonly source: string;
  readonly observedAtMs: number;
  readonly entries: readonly T[];
}

export interface WorkspaceEventList {
  readonly predictions: WorkspaceFeed<WorkspaceEvent> | null;
  readonly calendar: WorkspaceFeed<WorkspaceEvent> | null;
}

export interface WorkspaceOutcomeDepth {
  readonly observedAtMs: number;
  readonly yes: readonly WorkspaceDepthLevel[];
  readonly no: readonly WorkspaceDepthLevel[];
}

export interface WorkspaceDepthLevel {
  readonly priceMicros: number;
  readonly contracts: string;
}

export interface WorkspaceOutcomeObservation {
  readonly atMs: number;
  readonly yesPriceMicros: number;
}

export interface WorkspaceEquity {
  readonly symbol: string;
  readonly name: string;
  readonly underlyingSymbol: string;
  readonly issuerHalted: boolean;
  readonly issuerSession: string | null;
  readonly deployments: readonly { readonly network: string; readonly address: string }[];
}

export interface WorkspaceHeadline {
  readonly title: string;
  readonly url: string;
  readonly publishedAtMs: number | null;
  readonly source: string;
}
