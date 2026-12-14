"use client";
import { useCallback, useEffect, useState } from "react";
import {
  isInstallDismissed,
  isIosDevice,
  isStandaloneDisplay,
  rememberInstallDismissal,
} from "@/lib/install";

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>;
}

export type InstallMode = "none" | "prompt" | "ios";

export function useInstallPrompt() {
  const [event, setEvent] = useState<BeforeInstallPromptEvent | null>(null);
  const [hidden, setHidden] = useState(true);
  const [ios, setIos] = useState(false);

  useEffect(() => {
    if (isStandaloneDisplay() || isInstallDismissed()) return;
    setHidden(false);
    setIos(isIosDevice());
    const onBefore = (e: Event) => {
      e.preventDefault();
      setEvent(e as BeforeInstallPromptEvent);
    };
    const onInstalled = () => {
      setEvent(null);
      setHidden(true);
    };
    window.addEventListener("beforeinstallprompt", onBefore);
    window.addEventListener("appinstalled", onInstalled);
    return () => {
      window.removeEventListener("beforeinstallprompt", onBefore);
      window.removeEventListener("appinstalled", onInstalled);
    };
  }, []);

  const dismiss = useCallback(() => {
    rememberInstallDismissal();
    setHidden(true);
  }, []);

  const install = useCallback(async () => {
    if (!event) return;
    await event.prompt();
    const choice = await event.userChoice;
    setEvent(null);
    if (choice.outcome === "dismissed") rememberInstallDismissal();
    setHidden(true);
  }, [event]);

  const mode: InstallMode = hidden ? "none" : event ? "prompt" : ios ? "ios" : "none";
  return { mode, install, dismiss };
}
