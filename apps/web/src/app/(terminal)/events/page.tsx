import type { Metadata } from "next";
import { Suspense } from "react";
import { EventsView } from "@/features/terminal/pages/events-view";

export const metadata: Metadata = { title: "Events" };

export default function EventsPage() {
  return <Suspense fallback={<main aria-busy="true">Loading events</main>}><EventsView /></Suspense>;
}
