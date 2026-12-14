"use client";

export default function OfflinePage() {
  return (
    <main className="flex min-h-screen flex-col items-center justify-center gap-4 bg-gray-50 p-6 text-center">
      <h1 className="text-2xl font-bold text-primary-800">You&apos;re offline</h1>
      <p className="max-w-sm text-sm text-gray-600">
        CampusGate needs a connection to show your gate passes and campus data. Check your network and try again.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-md bg-primary-600 px-4 py-2 text-sm font-medium text-white hover:bg-primary-700 focus:outline-none focus-visible:ring-2 focus-visible:ring-primary-500"
      >
        Retry
      </button>
    </main>
  );
}
