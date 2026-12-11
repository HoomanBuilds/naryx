"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import { AssetIcon } from "./chain-icons";

const LogoDirectory = createContext<ReadonlyMap<string, string>>(new Map());

export function LogoDirectoryProvider({ logos, children }: { logos: ReadonlyMap<string, string>; children: ReactNode }) {
  return <LogoDirectory.Provider value={logos}>{children}</LogoDirectory.Provider>;
}

export function instrumentLogoKey(symbol: string): string {
  return symbol.trim().toUpperCase().replace(/-PERP$/, "");
}

/** The issuer or venue logo for an instrument, falling back to the token icon set or a lettered disc. */
export function InstrumentLogo({ symbol, url, size = 20, className }: { symbol: string; url?: string | null; size?: number; className?: string }) {
  const directory = useContext(LogoDirectory);
  const key = instrumentLogoKey(symbol);
  const src = url ?? directory.get(key) ?? null;
  const [failed, setFailed] = useState<string | null>(null);
  if (src === null || failed === src) return <AssetIcon symbol={key} size={size} {...(className ? { className } : {})} />;
  return (
    // Issuer logos come from several allowlisted CDNs; the app serves images unoptimized.
    // eslint-disable-next-line @next/next/no-img-element
    <img src={src} alt="" title={symbol} width={size} height={size} loading="lazy" className={className} onError={() => setFailed(src)}
      style={{ width: size, height: size, flex: "none", borderRadius: "50%", objectFit: "cover", background: "rgba(255,255,255,0.08)" }} />
  );
}
