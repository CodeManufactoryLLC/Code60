import { useRef, useState } from "react";
import { errorMessage } from "./error-message.js";
import { pageAvailable, pageDefinitions } from "./navigation.js";
import { NavigationHomePage } from "./navigation-home-page.js";
import { pageIcon } from "./page-icons.js";

/**
 * Home, where Code60 starts before a database is connected (`startPage`): Relay, Custom
 * Assistants, Search, Open Project and Sessions.
 */
export function HomePage({
  database,
  relayAvailable,
  onOpenRelay,
  onOpenPage,
  onOpenProject,
}: {
  database: string | null;
  relayAvailable: boolean;
  onOpenRelay(): Promise<void>;
  onOpenPage(id: "custom-agents" | "search" | "sessions"): void;
  onOpenProject?: () => void;
}) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);
  const openRelay = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setPending(true);
    setError("");
    try {
      await onOpenRelay();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  };
  const pageCard = (id: "custom-agents" | "search" | "sessions") => {
    const def = pageDefinitions[id];
    return {
      id,
      label: def.label,
      icon: def.icon,
      carbonIcon: pageIcon(id),
      available: pageAvailable(id, database) && !pending,
      reason: !pageAvailable(id, database) ? "No database" : "Busy",
      action: () => onOpenPage(id),
    };
  };
  const cards = [
    {
      id: "relay",
      label: "Relay",
      icon: "app-steering-wheel" as const,
      carbonIcon: "chat" as const,
      available: relayAvailable && !pending,
      reason: pending ? "Busy" : "Unavailable",
      action: () => void openRelay(),
    },
    pageCard("custom-agents"),
    pageCard("search"),
    {
      id: "projects",
      label: "Open Project",
      icon: "app-folder" as const,
      carbonIcon: pageIcon("projects"),
      available: Boolean(database && onOpenProject) && !pending,
      reason: !database ? "No database" : "Busy",
      action: () => onOpenProject?.(),
    },
    pageCard("sessions"),
  ];
  return (
    <NavigationHomePage page="home" cards={cards} error={error} onOpen={(card) => card.action()} />
  );
}
