"use client";

import { useId, useState, useSyncExternalStore, type KeyboardEvent, type ReactNode } from "react";
import styles from "./workspace-sections.module.css";

type WorkspaceSection = { id: string; title: string; content: ReactNode };

function subscribeHash(change: () => void) {
  window.addEventListener("hashchange", change);
  return () => window.removeEventListener("hashchange", change);
}

export function useWorkspaceHash() {
  return useSyncExternalStore(subscribeHash, () => window.location.hash, () => "");
}

export function WorkspaceSections({ label, sections, initialSection }: {
  label: string;
  initialSection?: string;
  sections: readonly [WorkspaceSection, ...WorkspaceSection[]];
}) {
  const prefix = useId();
  const [selected, setSelected] = useState(sections.find(({ id }) => id === initialSection)?.id ?? sections[0].id);

  function navigate(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    let next: number;
    switch (event.key) {
      case "ArrowLeft": next = (index + sections.length - 1) % sections.length; break;
      case "ArrowRight": next = (index + 1) % sections.length; break;
      case "Home": next = 0; break;
      case "End": next = sections.length - 1; break;
      default: return;
    }
    event.preventDefault();
    const section = sections[next];
    setSelected(section.id);
    document.getElementById(`${prefix}-tab-${section.id}`)?.focus();
  }

  return <div className={styles.workspace}>
    <div className={styles.tabs} role="tablist" aria-label={label}>
      {sections.map(({ id, title }, index) => <button
        key={id}
        type="button"
        role="tab"
        id={`${prefix}-tab-${id}`}
        aria-controls={`${prefix}-panel-${id}`}
        aria-selected={selected === id}
        tabIndex={selected === id ? 0 : -1}
        onClick={() => setSelected(id)}
        onKeyDown={(event) => navigate(event, index)}
      >{title}</button>)}
    </div>
    {sections.map(({ id, content }) => <div
      key={id}
      className={styles.panel}
      role="tabpanel"
      id={`${prefix}-panel-${id}`}
      aria-labelledby={`${prefix}-tab-${id}`}
      tabIndex={0}
      hidden={selected !== id}
    >{content}</div>)}
  </div>;
}
