"use client";

import { useState } from "react";
import { Landmark } from "lucide-react";
import { PROVIDER_LABEL, useSelectedAccount } from "@/lib/use-account";
import { Button } from "@/components/ui/button";
import { useRouter } from "next/navigation";

export function AccountSelect() {
  const { accountId, setAccountId, accounts } = useSelectedAccount();
  const [selected, setSelected] = useState(accountId || "");
  const router = useRouter();

  if (accounts.length === 0) {
    return (
      <div className="hidden items-center gap-2 rounded-md border px-2.5 py-1.5 text-xs text-muted-foreground sm:flex">
        <Landmark className="h-3.5 w-3.5" /> No accounts
      </div>
    );
  }

  function handleGo() {
    setAccountId(selected);
    router.refresh();
  }

  return (
    <div className="flex items-center gap-2 rounded-md border bg-background px-2.5 py-1.5 shadow-sm">
      <Landmark className="h-3.5 w-3.5 text-muted-foreground" />
      <select
        aria-label="Account"
        value={selected}
        onChange={(e) => setSelected(e.target.value)}
        className="max-w-[150px] cursor-pointer bg-transparent text-sm font-medium outline-none"
      >
        <option value="">All accounts</option>
        {accounts.map((a) => (
          <option key={a.id} value={a.id}>
            {a.name} ({PROVIDER_LABEL[a.provider] || a.provider})
          </option>
        ))}
      </select>
      <Button size="sm" variant="default" onClick={handleGo} className="h-7 px-2.5 text-xs font-semibold cursor-pointer">
        GO
      </Button>
    </div>
  );
}
