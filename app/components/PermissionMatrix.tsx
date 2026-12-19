"use client";

import { useEffect, useRef, useState } from "react";
import { PERMISSION_GROUPS, type PermissionGroup } from "@/lib/permissions";

const categoryLabels = {
  access: "access",
  visibility: "visibility",
  create: "create",
  action: "action",
} as const;

function PermissionSection({
  group,
  permissions,
  onChange,
  initiallyOpen,
}: {
  group: PermissionGroup;
  permissions: string[];
  onChange: (permission: string, checked: boolean) => void;
  initiallyOpen: boolean;
}) {
  const [open, setOpen] = useState(initiallyOpen);
  const selectableItems = group.items.filter((item) => !item.locked);
  const selectedCount = selectableItems.filter((item) => permissions.includes(item.key)).length;
  const selectAllRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (selectAllRef.current) {
      selectAllRef.current.indeterminate = selectedCount > 0 && selectedCount < selectableItems.length;
    }
  }, [group.items.length, selectedCount, selectableItems.length]);

  return (
    <section className="permission-group">
      <header className="permission-group-header">
        <button
          aria-expanded={open}
          className="permission-group-toggle"
          onClick={() => setOpen((value) => !value)}
          type="button"
        >
          <svg aria-hidden="true" className={open ? "is-open" : ""} viewBox="0 0 20 20" fill="none">
            <path d="m5 7.5 5 5 5-5" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          <strong>{group.label}</strong>
          <span>{selectedCount}/{selectableItems.length}</span>
        </button>
        <label className="permission-select-all" aria-label={`Select all ${group.label} permissions`}>
          <input
            checked={selectableItems.length > 0 && selectedCount === selectableItems.length}
            disabled={selectableItems.length === 0}
            onChange={(event) => selectableItems.forEach((item) => onChange(item.key, event.target.checked))}
            ref={selectAllRef}
            type="checkbox"
          />
        </label>
      </header>
      {open ? (
        <div className="permission-items">
          {group.notice ? <p className="permission-group-notice">{group.notice}</p> : null}
          {group.items.map((item) => (
            <label className={`permission-item${item.locked ? " is-locked" : ""}`} key={item.key}>
              <input
                checked={permissions.includes(item.key)}
                disabled={item.locked}
                onChange={(event) => onChange(item.key, event.target.checked)}
                type="checkbox"
              />
              <span className="permission-item-copy">
                <span className="permission-item-title">
                  <strong>{item.label}</strong>
                  <span className={`permission-category is-${item.category}`}>{categoryLabels[item.category]}</span>
                </span>
                <span className="permission-item-description">{item.description}</span>
              </span>
            </label>
          ))}
        </div>
      ) : null}
    </section>
  );
}

export default function PermissionMatrix({
  permissions,
  onChange,
}: {
  permissions: string[];
  onChange: (permissions: string[]) => void;
}) {
  function setPermission(permission: string, checked: boolean) {
    onChange(checked
      ? [...new Set([...permissions, permission])]
      : permissions.filter((item) => item !== permission));
  }

  return (
    <div className="permission-matrix" aria-label="Cashier permissions">
      {PERMISSION_GROUPS.map((group, index) => (
        <PermissionSection
          group={group}
          initiallyOpen={index < 2}
          key={group.key}
          onChange={setPermission}
          permissions={permissions}
        />
      ))}
    </div>
  );
}
