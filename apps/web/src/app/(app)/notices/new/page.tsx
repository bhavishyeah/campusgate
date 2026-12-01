"use client";

import Link from "next/link";
import { NoAccess } from "@/components/ui-ext/NoAccess";
import { ComposeForm } from "@/components/notices/ComposeForm";
import { useCanPost } from "@/features/notices/hooks";

export default function NewNoticePage() {
  const canPost = useCanPost();
  if (!canPost) return <NoAccess what="the notice composer" />;
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <div>
        <Link href="/notices" className="text-sm text-primary-600 underline">
          Back to notices
        </Link>
        <h1 className="text-2xl font-semibold text-gray-900">Post a notice</h1>
      </div>
      <ComposeForm />
    </div>
  );
}
