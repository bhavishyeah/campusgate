"use client";
import { Download, X } from "lucide-react";
import { IOS_INSTALL_STEPS } from "@/lib/install";
import { useInstallPrompt } from "@/lib/useInstallPrompt";

export function InstallPrompt() {
  const { mode, install, dismiss } = useInstallPrompt();
  if (mode === "none") return null;
  return (
    <div
      role="region"
      aria-label="Install app"
      className="mx-4 mt-3 md:mx-8 flex items-start gap-3 rounded-lg border border-primary-200 bg-primary-50 px-4 py-3 text-sm text-gray-800"
    >
      <Download className="w-4 h-4 mt-0.5 shrink-0 text-primary-600" aria-hidden="true" />
      <div className="min-w-0 flex-1">
        {mode === "ios" ? (
          <p>{IOS_INSTALL_STEPS}</p>
        ) : (
          <>
            <p>Install CampusGate for quick access from your home screen or desktop.</p>
            <button
              type="button"
              onClick={() => void install()}
              className="mt-2 rounded-md bg-primary-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-primary-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
            >
              Install app
            </button>
          </>
        )}
      </div>
      <button
        type="button"
        onClick={dismiss}
        aria-label="Dismiss install prompt"
        className="p-1 text-gray-500 hover:text-gray-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
      >
        <X className="w-4 h-4" />
      </button>
    </div>
  );
}
