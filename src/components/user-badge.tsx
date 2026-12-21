"use client";

import { useSession } from "next-auth/react";

export function UserBadge() {
  const { data } = useSession();
  if (!data?.user) return null;
  const name = data.user.name || data.user.email || "User";
  const role = (data.user as unknown as { role?: string }).role || "";
  return (
    <div className="flex items-center gap-2 text-sm">
      <span className="hidden font-medium sm:inline">{name}</span>
      {role ? (
        <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600">
          {role}
        </span>
      ) : null}
    </div>
  );
}
