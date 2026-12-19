"use client";

import { FormEvent, Fragment, useEffect, useRef, useState } from "react";
import PermissionMatrix from "./PermissionMatrix";
import {
  DEFAULT_CASHIER_PERMISSIONS,
  DEFAULT_STAFF_PERMISSIONS,
} from "@/lib/permissions";

type Store = { id: string; name: string; type: string };
type RoleOption = { key: string; name: string; isSystem: boolean };
type UserAccount = {
  id: string;
  username: string;
  full_name: string;
  role: string;
  permissions: string[];
  enabled: boolean;
  created_at: string;
  last_access_at: string | null;
  stores: Store[];
};
type UserResponse = { users?: UserAccount[]; stores?: Store[]; roles?: RoleOption[]; error?: string };
type StatusFilter = "all" | "activated" | "deactivated";
type DatePeriod = "this-month" | "last-month" | "all-time";

function splitName(fullName: string) {
  const [firstName = "", ...lastNames] = fullName.trim().split(/\s+/);
  return { firstName, lastName: lastNames.join(" ") || "—" };
}

function formatLastAccess(value: string | null) {
  if (!value) return "Never";

  const timestamp = Date.parse(value);
  if (!Number.isFinite(timestamp)) return "—";

  const elapsed = Date.now() - timestamp;
  if (elapsed < 5 * 60 * 1000) return "Active now";
  if (elapsed < 60 * 60 * 1000) {
    const minutes = Math.floor(elapsed / (60 * 1000));
    return `${minutes} minute${minutes === 1 ? "" : "s"} ago`;
  }
  if (elapsed < 24 * 60 * 60 * 1000) {
    const hours = Math.floor(elapsed / (60 * 60 * 1000));
    return `${hours} hour${hours === 1 ? "" : "s"} ago`;
  }

  const days = Math.floor(elapsed / (24 * 60 * 60 * 1000));
  if (days < 30) return `${days} day${days === 1 ? "" : "s"} ago`;
  if (days < 365) {
    const months = Math.floor(days / 30);
    return `${months} month${months === 1 ? "" : "s"} ago`;
  }

  const years = Math.floor(days / 365);
  return `${years} year${years === 1 ? "" : "s"} ago`;
}

export default function UserAccessPanel({
  canCreateAdmin,
  currentUserId,
}: {
  canCreateAdmin: boolean;
  currentUserId: string;
}) {
  const [users, setUsers] = useState<UserAccount[]>([]);
  const [stores, setStores] = useState<Store[]>([]);
  const [fullName, setFullName] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState("manager");
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [newRoleName, setNewRoleName] = useState("");
  const [creatingRole, setCreatingRole] = useState(false);
  const [storeIds, setStoreIds] = useState<string[]>([]);
  const [permissions, setPermissions] = useState<string[]>([...DEFAULT_STAFF_PERMISSIONS]);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [pending, setPending] = useState(false);
  const [editingUserId, setEditingUserId] = useState("");
  const createUserDialogRef = useRef<HTMLDialogElement>(null);
  const [editRole, setEditRole] = useState("manager");
  const [editStoreIds, setEditStoreIds] = useState<string[]>([]);
  const [editEnabled, setEditEnabled] = useState(true);
  const [editPermissions, setEditPermissions] = useState<string[]>([]);
  const [savingUserId, setSavingUserId] = useState("");
  const [deletingUserId, setDeletingUserId] = useState("");
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [searchText, setSearchText] = useState("");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [datePeriod, setDatePeriod] = useState<DatePeriod>("this-month");

  async function loadUsers() {
    const response = await fetch("/api/users", { cache: "no-store" });
    const result: UserResponse = await response.json();
    if (!response.ok) throw new Error(result.error || "User accounts could not be loaded.");
    setUsers(result.users ?? []);
    setStores(result.stores ?? []);
    setRoles(result.roles ?? []);
  }

  useEffect(() => {
    loadUsers().catch((loadError: unknown) => {
      setError(loadError instanceof Error ? loadError.message : "User accounts could not be loaded.");
    });
  }, []);

  useEffect(() => {
    const dialog = createUserDialogRef.current;
    if (showCreateForm && dialog && !dialog.open) dialog.showModal();
    if (!showCreateForm && dialog?.open) dialog.close();
  }, [showCreateForm]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setMessage("");
    setPending(true);
    try {
      const response = await fetch("/api/users", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          fullName,
          username,
          password,
          role,
          permissions: role !== "admin" && role !== "owner" ? permissions : [],
          storeIds: role === "admin" || role === "owner" ? [] : storeIds,
        }),
      });
      const result: { error?: string } = await response.json();
      if (!response.ok) {
        setError(result.error || "The account could not be created.");
        return;
      }
      setPassword("");
      setUsername("");
      setFullName("");
      setStoreIds([]);
      setPermissions([...DEFAULT_STAFF_PERMISSIONS]);
      setShowCreateForm(false);
      setMessage("Account created. Share the initial password securely with the new user.");
      await loadUsers();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : "The account could not be created.");
    } finally {
      setPending(false);
    }
  }

  function toggleStore(storeId: string) {
    setStoreIds([storeId]);
  }

  function getDefaultPermissions(nextRole: string) {
    if (nextRole === "manager" || nextRole === "retail_staff") {
      return [...DEFAULT_STAFF_PERMISSIONS];
    }
    if (nextRole === "owner" || nextRole === "admin") return [];
    return [...DEFAULT_CASHIER_PERMISSIONS];
  }

  function getRoleName(roleKey: string) {
    if (roleKey === "owner") return "Owner";
    if (roleKey === "admin") return "Admin";
    return roles.find((item) => item.key === roleKey)?.name ?? roleKey.replace(/_/g, " ");
  }

  function changeRole(nextRole: string) {
    setRole(nextRole);
    setPermissions(getDefaultPermissions(nextRole));
  }

  function changeEditRole(nextRole: string) {
    setEditRole(nextRole);
    setEditPermissions(getDefaultPermissions(nextRole));
  }

  function startEditing(user: UserAccount) {
    setError("");
    setMessage("");
    setEditingUserId(user.id);
    setEditRole(user.role === "owner" ? "manager" : user.role);
    setEditStoreIds(user.stores.map((store) => store.id));
    setEditEnabled(user.enabled);
    setEditPermissions(user.permissions ?? getDefaultPermissions(user.role));
  }

  function toggleEditStore(storeId: string) {
    setEditStoreIds([storeId]);
  }

  async function saveAccess(userId: string) {
    setError("");
    setMessage("");
    setSavingUserId(userId);
    try {
      const response = await fetch(`/api/users/${encodeURIComponent(userId)}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          role: editRole,
          storeIds: editRole === "admin" || editRole === "owner" ? [] : editStoreIds,
          enabled: editEnabled,
          permissions: editRole !== "admin" && editRole !== "owner" ? editPermissions : [],
        }),
      });
      const result: { error?: string } = await response.json();
      if (!response.ok) {
        setError(result.error || "Access changes could not be saved.");
        return;
      }

      setEditingUserId("");
      setMessage("User access updated.");
      await loadUsers();
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : "Access changes could not be saved.");
    } finally {
      setSavingUserId("");
    }
  }

  async function createRole() {
    setError("");
    setMessage("");
    setCreatingRole(true);
    try {
      const response = await fetch("/api/roles", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: newRoleName }),
      });
      const result: { role?: RoleOption; error?: string } = await response.json();
      if (!response.ok || !result.role) {
        setError(result.error || "The role could not be created.");
        return;
      }
      const createdRole = result.role;
      setRoles((current) => [...current, createdRole]);
      setNewRoleName("");
      changeRole(createdRole.key);
      setMessage(`Role "${createdRole.name}" created. Configure its permissions for each account.`);
    } catch (createError) {
      setError(createError instanceof Error ? createError.message : "The role could not be created.");
    } finally {
      setCreatingRole(false);
    }
  }

  async function deleteUser(user: UserAccount) {
    if (!window.confirm(`Permanently delete the account for ${user.username}? This cannot be undone.`)) return;

    setError("");
    setMessage("");
    setDeletingUserId(user.id);
    try {
      const response = await fetch(`/api/users/${encodeURIComponent(user.id)}`, {
        method: "DELETE",
      });
      const result: { error?: string } = await response.json();
      if (!response.ok) {
        setError(result.error || "The user account could not be deleted.");
        return;
      }
      if (editingUserId === user.id) setEditingUserId("");
      setMessage("User account deleted.");
      await loadUsers();
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : "The user account could not be deleted.");
    } finally {
      setDeletingUserId("");
    }
  }

  const dateWindow = (() => {
    if (datePeriod === "all-time") return null;
    const now = new Date();
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
    return datePeriod === "this-month"
      ? { start: monthStart.getTime(), end: new Date(now.getFullYear(), now.getMonth() + 1, 1).getTime() }
      : { start: new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), end: monthStart.getTime() };
  })();
  const normalizedSearch = searchText.trim().toLocaleLowerCase();
  const visibleUsers = users.filter((user) => {
    const { firstName, lastName } = splitName(user.full_name);
    const matchesSearch = !normalizedSearch ||
      `${firstName} ${lastName} ${user.username}`.toLocaleLowerCase().includes(normalizedSearch);
    const matchesStatus = statusFilter === "all" ||
      (statusFilter === "activated" ? user.enabled : !user.enabled);
    const createdAt = Date.parse(user.created_at);
    const matchesDatePeriod = !dateWindow ||
      (Number.isFinite(createdAt) && createdAt >= dateWindow.start && createdAt < dateWindow.end);
    return matchesSearch && matchesStatus && matchesDatePeriod;
  });

  return (
    <div className="admin-workspace">
      <header className="section-heading user-admin-heading">
        <div>
          <p className="eyebrow">Access management</p>
          <h1>User Admin</h1>
          <p className="muted-copy">Manage accounts, access status, and store assignments.</p>
        </div>
        <div className="user-admin-heading-actions">
          <label className="user-admin-period">
            <span className="user-admin-sr-only">Account creation period</span>
            <select value={datePeriod} onChange={(event) => setDatePeriod(event.target.value as DatePeriod)}>
              <option value="this-month">This Month</option>
              <option value="last-month">Last Month</option>
              <option value="all-time">All Time</option>
            </select>
          </label>
          <button
            aria-controls="createUserDialog"
            aria-expanded={showCreateForm}
            className="button button-primary user-add-button"
            onClick={() => {
              setShowCreateForm(true);
              setError("");
              setMessage("");
            }}
            type="button"
          >
            Create user
          </button>
        </div>
      </header>
      {error && !showCreateForm ? <div className="notice notice-error" role="alert">{error}</div> : null}
      {message && !showCreateForm ? <div className="notice notice-success" role="status">{message}</div> : null}

      <dialog
        aria-labelledby="createUserTitle"
        className="user-create-dialog"
        id="createUserDialog"
        onCancel={() => setShowCreateForm(false)}
        onClick={(event) => {
          if (event.target === event.currentTarget) event.currentTarget.close();
        }}
        onClose={() => setShowCreateForm(false)}
        ref={createUserDialogRef}
      >
        <div className="user-create-dialog-content">
          <header className="user-create-dialog-header">
            <div>
              <p className="eyebrow">Access management</p>
              <h2 id="createUserTitle">Create a user</h2>
              <p className="muted-copy">Set up an account, choose its role, and assign access.</p>
            </div>
            <button
              aria-label="Close create user dialog"
              className="profit-invoice-close"
              onClick={() => setShowCreateForm(false)}
              type="button"
            >
              ×
            </button>
          </header>
          {error ? <div className="notice notice-error" role="alert">{error}</div> : null}
          {message ? <div className="notice notice-success" role="status">{message}</div> : null}
          <form className="admin-form user-create-form" id="createUserForm" onSubmit={submit}>
          <label>
            Full name
            <input required minLength={2} maxLength={120} value={fullName} onChange={(event) => setFullName(event.target.value)} />
          </label>
          <label>
            Username
            <input required type="text" minLength={3} maxLength={32} pattern="[A-Za-z0-9._-]{3,32}" autoComplete="username" value={username} onChange={(event) => setUsername(event.target.value)} />
            <small>Use 3–32 letters, numbers, dots, underscores, or hyphens.</small>
          </label>
          <label>
            Initial password
            <input required type="password" minLength={5} maxLength={200} autoComplete="new-password" value={password} onChange={(event) => setPassword(event.target.value)} />
            <small>Use at least 5 characters. Do not send passwords in plain text.</small>
          </label>
          <label>
            Role
            <select value={role} onChange={(event) => changeRole(event.target.value)}>
              {canCreateAdmin ? (
                <>
                  <option value="owner">Owner — all stores</option>
                  <option value="admin">Admin — all stores</option>
                </>
              ) : null}
              {roles.map((item) => (
                <option key={item.key} value={item.key}>{item.name} — one assigned store</option>
              ))}
            </select>
          </label>
          <div className="user-role-create">
            <label>
              Create a custom role
              <input
                maxLength={48}
                onChange={(event) => setNewRoleName(event.target.value)}
                pattern="[A-Za-z0-9][A-Za-z0-9 _-]{1,47}"
                placeholder="e.g. Stock Supervisor"
                title="Use 2–48 letters, numbers, spaces, hyphens, or underscores."
                value={newRoleName}
              />
            </label>
            <button
              className="button button-quiet"
              disabled={creatingRole || !newRoleName.trim()}
              onClick={() => void createRole()}
              type="button"
            >
              {creatingRole ? "Creating role..." : "Create role"}
            </button>
          </div>
          {role !== "admin" && role !== "owner" ? (
            <div className="permission-editor">
              <div>
                <h3>{getRoleName(role)} permissions</h3>
                <p>Choose which pages and actions this account can use. Permissions are saved per user.</p>
              </div>
              <PermissionMatrix permissions={permissions} onChange={setPermissions} />
            </div>
          ) : null}
          {role !== "admin" && role !== "owner" ? (
            <fieldset className="store-assignment-fieldset">
              <legend>Assigned stores</legend>
              {stores.map((store) => (
                <label className="checkbox-option" key={store.id}>
                  <input
                    checked={storeIds.includes(store.id)}
                    name="new-store-assignment"
                    onChange={() => toggleStore(store.id)}
                    type="radio"
                  />
                  <span>{store.name}</span>
                </label>
              ))}
              {!stores.length ? <small>Import the existing store list before assigning staff.</small> : null}
            </fieldset>
          ) : null}
          <div className="user-editor-actions">
            <button className="button button-primary" disabled={pending || (role !== "admin" && role !== "owner" && !stores.length)}>
              {pending ? "Creating account..." : "Create account"}
            </button>
            <button className="button button-quiet" onClick={() => setShowCreateForm(false)} type="button">Cancel</button>
          </div>
          </form>
        </div>
      </dialog>

      <section className="user-admin-card" aria-label="User accounts">
        <div className="user-admin-toolbar">
          <label className="user-admin-search">
            <svg viewBox="0 0 20 20" fill="none" aria-hidden="true"><circle cx="8.8" cy="8.8" r="5.8" stroke="currentColor" strokeWidth="1.5" /><path d="m13.2 13.2 4 4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></svg>
            <input
              aria-label="Search users"
              onChange={(event) => setSearchText(event.target.value)}
              placeholder="Search users..."
              type="search"
              value={searchText}
            />
          </label>
          <label className="user-admin-filter">
            <span className="user-admin-sr-only">Filter by user status</span>
            <select value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as StatusFilter)}>
              <option value="all">All Users</option>
              <option value="activated">Activated Users</option>
              <option value="deactivated">Deactivated Users</option>
            </select>
          </label>
        </div>

        <div className="user-admin-table-wrap">
          <table className="user-admin-table">
            <thead>
              <tr>
                <th scope="col">First Name</th>
                <th scope="col">Last Name</th>
                <th scope="col">Username</th>
                <th scope="col">Status</th>
                <th scope="col">Last Access</th>
                <th scope="col"><span className="user-admin-sr-only">Actions</span></th>
              </tr>
            </thead>
            <tbody>
              {visibleUsers.map((user) => {
                const { firstName, lastName } = splitName(user.full_name);
                const canEdit = user.role !== "owner" &&
                  user.id !== currentUserId &&
                  (user.role !== "admin" || canCreateAdmin);
                return (
                  <Fragment key={user.id}>
                    <tr>
                      <td>{firstName}</td>
                      <td>{lastName}</td>
                      <td>
                        <span className="user-admin-username">{user.username}</span>
                        <small className="user-admin-role">
                          {user.role === "owner" || user.role === "admin"
                            ? getRoleName(user.role)
                            : `${getRoleName(user.role)} · ${user.permissions?.length ?? 0} permissions · credit ${user.permissions?.includes("pos.credit_payment") ? "permitted" : "restricted"}`}
                          {user.role === "owner" || user.role === "admin"
                            ? " · All locations"
                            : ` · ${user.stores.map((store) => store.name).join(", ") || "No store assigned"}`}
                        </small>
                      </td>
                      <td>
                        <span className={`user-admin-status${user.enabled ? " is-active" : " is-disabled"}`}>
                          {user.enabled ? "Activated" : "Deactivated"}
                        </span>
                      </td>
                      <td className="user-admin-last-access">{formatLastAccess(user.last_access_at)}</td>
                      <td>
                        {canEdit ? (
                          <div className="user-admin-row-actions">
                            <button
                              aria-controls={`user-editor-${user.id}`}
                              aria-expanded={editingUserId === user.id}
                              aria-label={`Edit access for ${user.full_name}`}
                              className="user-admin-action"
                              onClick={() => {
                                if (editingUserId === user.id) setEditingUserId("");
                                else startEditing(user);
                              }}
                              title="Edit user access"
                              type="button"
                            >
                              <svg viewBox="0 0 20 20" fill="currentColor" aria-hidden="true"><circle cx="4" cy="10" r="1.5" /><circle cx="10" cy="10" r="1.5" /><circle cx="16" cy="10" r="1.5" /></svg>
                            </button>
                            <button
                              aria-label={`Delete account for ${user.username}`}
                              className="user-admin-delete"
                              disabled={deletingUserId === user.id}
                              onClick={() => void deleteUser(user)}
                              title="Delete user account"
                              type="button"
                            >
                              {deletingUserId === user.id ? "Deleting..." : "Delete"}
                            </button>
                          </div>
                        ) : null}
                      </td>
                    </tr>
                    {editingUserId === user.id ? (
                      <tr className="user-admin-editor-row">
                        <td colSpan={6}>
                          <div className="user-access-editor user-admin-editor" id={`user-editor-${user.id}`}>
                            <label className="admin-form-label">
                              Role
                              <select value={editRole} onChange={(event) => changeEditRole(event.target.value)}>
                                {canCreateAdmin ? <option value="admin">Admin — all stores</option> : null}
                                {roles.map((item) => (
                                  <option key={item.key} value={item.key}>{item.name} — one assigned store</option>
                                ))}
                              </select>
                            </label>
                            {editRole !== "admin" && editRole !== "owner" ? (
                              <div className="permission-editor">
                                <div>
                                  <h3>{getRoleName(editRole)} permissions</h3>
                                  <p>Choose which pages and actions this account can use. Permissions are saved per user.</p>
                                </div>
                                <PermissionMatrix permissions={editPermissions} onChange={setEditPermissions} />
                              </div>
                            ) : null}
                            {editRole !== "admin" && editRole !== "owner" ? (
                              <fieldset className="store-assignment-fieldset">
                                <legend>Assigned stores</legend>
                                {stores.map((store) => (
                                  <label className="checkbox-option" key={store.id}>
                                    <input
                                      checked={editStoreIds.includes(store.id)}
                                      name={`edit-store-assignment-${user.id}`}
                                      onChange={() => toggleEditStore(store.id)}
                                      type="radio"
                                    />
                                    <span>{store.name}</span>
                                  </label>
                                ))}
                              </fieldset>
                            ) : null}
                            <label className="checkbox-option">
                              <input checked={editEnabled} onChange={(event) => setEditEnabled(event.target.checked)} type="checkbox" />
                              <span>Account active</span>
                            </label>
                            <div className="user-editor-actions">
                              <button
                                className="button button-primary"
                                disabled={savingUserId === user.id}
                                onClick={() => void saveAccess(user.id)}
                                type="button"
                              >
                                {savingUserId === user.id ? "Saving..." : "Save access"}
                              </button>
                              <button className="button button-quiet" onClick={() => setEditingUserId("")} type="button">
                                Cancel
                              </button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    ) : null}
                  </Fragment>
                );
              })}
              {!visibleUsers.length ? (
                <tr>
                  <td className="user-admin-empty" colSpan={6}>
                    {users.length ? "No users match these filters." : "No user accounts found."}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
