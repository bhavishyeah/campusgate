"use client";
import { useMyGuardians } from "@/features/guardians/hooks";
import { BASIS_TEXT, RELATIONSHIP_LABEL } from "@/features/guardians/labels";

/** Read-only "Your guardians" card. Hidden while loading and on any error (module off, no profile, no permission). */
export function MyGuardiansCard() {
  const q = useMyGuardians();
  if (!q.data) return null;
  const d = q.data;
  return (
    <div className="card space-y-3">
      <h3 className="text-lg font-semibold text-gray-900">Your guardians</h3>
      <p className="text-sm text-gray-600">{BASIS_TEXT[d.basis]}</p>
      {d.guardians.length === 0 ? (
        <p className="py-2 text-sm text-gray-500">No guardians are linked to you.</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {d.guardians.map((g, i) => (
            <li key={`${g.maskedEmail}-${i}`} className="py-2 text-sm">
              <p className="font-medium text-gray-900 break-words">
                {g.name} · {RELATIONSHIP_LABEL[g.relationship] ?? g.relationship}
              </p>
              <p className="text-xs text-gray-500">
                {g.maskedEmail} · {g.activated ? "Account activated" : "Not yet activated"}
              </p>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
