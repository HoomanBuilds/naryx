"use client";

import type { WorkspaceFeed, WorkspaceLogo } from "@naryx/sdk";
import { useMemo, type ReactNode } from "react";
import { LogoDirectoryProvider } from "@/features/brand/instrument-logo";
import { useMarketWorkspace } from "./pages/use-market-workspace";
import { useTerminal } from "./shell/terminal-context";

export function TerminalLogoDirectory({ children }: { children: ReactNode }) {
  const { publicApiBaseUrl } = useTerminal();
  const { data } = useMarketWorkspace<WorkspaceFeed<WorkspaceLogo>>(publicApiBaseUrl, "/v1/workspace/logos", 30 * 60_000);
  const logos = useMemo(() => new Map((data?.entries ?? []).map((entry) => [entry.symbol, entry.url])), [data]);
  return <LogoDirectoryProvider logos={logos}>{children}</LogoDirectoryProvider>;
}
