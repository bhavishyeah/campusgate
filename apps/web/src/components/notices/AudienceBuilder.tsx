"use client";

import { Plus, Trash2 } from "lucide-react";
import type { NoticeAudienceClause } from "@campusgate/shared";
import { Button } from "@/components/ui/button";
import { allowedClauseTypes, emptyClause, type ClauseType } from "@/features/notices/audience";
import { CLAUSE_LABEL } from "@/features/notices/labels";
import type { AudienceOptions } from "@/features/notices/types";

const SELECT = "h-11 w-full rounded-md border border-input bg-background px-3 text-sm";

function Pick({
  label,
  value,
  onChange,
  options,
  anyLabel,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  options: { id: string; name: string }[];
  /** When set, an empty first option is offered (optional narrowing). */
  anyLabel?: string;
}) {
  return (
    <label className="block space-y-1 text-xs font-medium text-gray-600">
      {label}
      <select className={SELECT} value={value} onChange={(e) => onChange(e.target.value)}>
        {anyLabel ? <option value="">{anyLabel}</option> : null}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.name}
          </option>
        ))}
      </select>
    </label>
  );
}

function ClauseEditor({
  clause,
  options,
  canIncludeFaculty,
  onChange,
}: {
  clause: NoticeAudienceClause;
  options: AudienceOptions;
  canIncludeFaculty: boolean;
  onChange: (c: NoticeAudienceClause) => void;
}) {
  switch (clause.type) {
    case "INSTITUTION": {
      const roles = clause.roles ?? [];
      return (
        <div className="space-y-2">
          <Pick
            label="Who"
            value={roles.length === 0 ? "" : roles.length === 1 && roles[0] === "STUDENT" ? "STUDENT" : "STAFF"}
            onChange={(v) => {
              if (v === "") onChange({ type: "INSTITUTION" });
              else if (v === "STUDENT") onChange({ type: "INSTITUTION", roles: ["STUDENT"] });
              else onChange({ type: "INSTITUTION", roles: options.roles.filter((r) => r !== "STUDENT") });
            }}
            options={[
              { id: "STUDENT", name: "Students only" },
              { id: "STAFF", name: "Staff only" },
            ]}
            anyLabel="Everyone"
          />
        </div>
      );
    }
    case "DEPARTMENT":
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <Pick
            label="Department"
            value={clause.departmentId}
            onChange={(v) => onChange({ ...clause, departmentId: v })}
            options={options.departments}
          />
          <Pick
            label="Limit to"
            value={clause.roles?.length === 1 ? clause.roles[0]! : ""}
            onChange={(v) => {
              const { roles: _drop, ...rest } = clause;
              onChange(v ? { ...rest, roles: [v as "STUDENT" | "FACULTY" | "HOD"] } : rest);
            }}
            options={[
              { id: "STUDENT", name: "Students" },
              { id: "FACULTY", name: "Faculty" },
              { id: "HOD", name: "HODs" },
            ]}
            anyLabel="Everyone in the department"
          />
        </div>
      );
    case "PROGRAM":
      return (
        <div className="grid gap-2 sm:grid-cols-2">
          <Pick
            label="Program"
            value={clause.programId}
            onChange={(v) => onChange({ ...clause, programId: v })}
            options={options.programs}
          />
          <label className="block space-y-1 text-xs font-medium text-gray-600">
            Semester (optional)
            <select
              className={SELECT}
              value={clause.semester ?? ""}
              onChange={(e) => {
                const { semester: _drop, ...rest } = clause;
                onChange(e.target.value ? { ...rest, semester: Number(e.target.value) } : rest);
              }}
            >
              <option value="">All semesters</option>
              {Array.from({ length: 12 }, (_, i) => i + 1).map((n) => (
                <option key={n} value={n}>
                  Semester {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      );
    case "SECTION":
      return (
        <div className="space-y-2">
          <Pick
            label="Class section"
            value={clause.sectionId}
            onChange={(v) => onChange({ ...clause, sectionId: v })}
            options={options.sections.map((s) => ({
              id: s.id,
              name: `${s.programName}${s.label ? ` - ${s.label}` : ""}`,
            }))}
          />
          {canIncludeFaculty ? (
            <label className="flex min-h-[44px] items-center gap-2 text-sm text-gray-700">
              <input
                type="checkbox"
                className="h-5 w-5"
                checked={clause.includeFaculty === true}
                onChange={(e) => onChange({ ...clause, includeFaculty: e.target.checked })}
              />
              Also notify the faculty assigned to this section
            </label>
          ) : null}
        </div>
      );
    case "HOSTEL":
      return (
        <Pick
          label="Building"
          value={clause.buildingId ?? ""}
          onChange={(v) => onChange(v ? { type: "HOSTEL", buildingId: v } : { type: "HOSTEL" })}
          options={options.hostelBuildings}
          anyLabel="All buildings"
        />
      );
    case "TRANSPORT":
      return (
        <Pick
          label="Route"
          value={clause.routeId ?? ""}
          onChange={(v) => onChange(v ? { type: "TRANSPORT", routeId: v } : { type: "TRANSPORT" })}
          options={options.transportRoutes}
          anyLabel="All routes"
        />
      );
  }
}

/** Offers only the clause types and options the server says this poster may target. */
export function AudienceBuilder({
  clauses,
  options,
  permissions,
  onChange,
}: {
  clauses: NoticeAudienceClause[];
  options: AudienceOptions;
  permissions: readonly string[];
  onChange: (clauses: NoticeAudienceClause[]) => void;
}) {
  const types = allowedClauseTypes(options, permissions);
  const canIncludeFaculty = permissions.includes("notices.post.institution");

  if (types.length === 0) {
    return <p className="text-sm text-gray-600">You have no classes or departments you can send notices to yet.</p>;
  }

  return (
    <div className="space-y-3">
      {clauses.map((c, i) => (
        <div key={i} className="space-y-2 rounded-lg border border-gray-200 bg-white p-3">
          <div className="flex items-end gap-2">
            <label className="block flex-1 space-y-1 text-xs font-medium text-gray-600">
              Send to
              <select
                className={SELECT}
                value={c.type}
                onChange={(e) => onChange(clauses.map((x, j) => (j === i ? emptyClause(e.target.value as ClauseType, options) : x)))}
              >
                {types.map((t) => (
                  <option key={t} value={t}>
                    {CLAUSE_LABEL[t]}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg text-gray-500 hover:bg-gray-100"
              aria-label="Remove this audience"
              onClick={() => onChange(clauses.filter((_, j) => j !== i))}
            >
              <Trash2 className="h-4 w-4" />
            </button>
          </div>
          <ClauseEditor
            clause={c}
            options={options}
            canIncludeFaculty={canIncludeFaculty}
            onChange={(next) => onChange(clauses.map((x, j) => (j === i ? next : x)))}
          />
        </div>
      ))}
      <Button
        type="button"
        variant="outline"
        className="min-h-[44px]"
        onClick={() => onChange([...clauses, emptyClause(types[0]!, options)])}
      >
        <Plus /> Add audience
      </Button>
    </div>
  );
}
