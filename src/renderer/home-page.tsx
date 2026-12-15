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
      task: {
        "custom-agents": "Configure an assistant or open its conversation",
        search: "Find messages, plans and files",
        sessions: "Inspect a worker run",
      }[id],
      icon: def.icon,
      carbonIcon: pageIcon(id),
      available: pageAvailable(id, database) && !pending,
      reason: !pageAvailable(id, database)
        ? "Connect to a database first"
        : "Wait for the current action to finish",
      action: () => onOpenPage(id),
    };
  };
  const cards = [
    {
      id: "relay",
      label: "Relay",
      task: "Direct work across projects",
      icon: "app-steering-wheel" as const,
      carbonIcon: "chat" as const,
      available: relayAvailable && !pending,
      reason: pending ? "Opening Relay" : "Relay is unavailable",
      action: () => void openRelay(),
    },
    pageCard("custom-agents"),
    pageCard("search"),
    {
      id: "projects",
      label: "Open Project",
      task: "Add or switch a project folder",
      icon: "app-folder" as const,
      carbonIcon: pageIcon("projects"),
      available: Boolean(database && onOpenProject) && !pending,
      reason: !database ? "Connect to a database first" : "Wait for the current action to finish",
      action: () => onOpenProject?.(),
    },
    pageCard("sessions"),
  ];
  return (
    <NavigationHomePage page="home" cards={cards} error={error} onOpen={(card) => card.action()} />
  );
}
